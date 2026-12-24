// One lock for heavy browser work on kothar-ci, so the timed perf check measures the code and not the machine.
//
// - The timed perf run (bench/perf/run.ts) takes it **alone** ('perf'): it waits for browser work already running to
//   finish, and while it waits or runs, new browser work waits. Only one perf run holds it at a time.
// - Headless browser work (scripts/check-*.mjs, website/social/render.mjs, or any audit or screenshot run wrapped with
//   `node scripts/ci-lock.mjs browser -- <command>`) takes it **shared** ('browser'): any number at once, but none
//   beside a perf run.
//
// It's two flock(1) locks in KOTHAR_CI_LOCK_DIR (default /run/lock/kothar-ci, a folder both kothar and the perf
// runner's user gha-perf can reach; their homes can't see each other): `gate`, which a perf run holds while it waits so
// browser work can't keep slipping in ahead of it, and `run`, held for the work itself. A lock is held by a small
// `flock … cat` child that reads our stdin, so it's let go when we release it or when this process ends in any way,
// even killed: a crashed run can't leave it held.
//
// Waiting is bounded. A perf run that can't get the lock in PERF_LOCK_WAIT minutes (default 20) throws
// PERF_MACHINE_BUSY, which check.ts reports as "not measured" (never a pass and never a slowdown). Browser work waits up
// to KOTHAR_CI_LOCK_WAIT minutes (default 40, longer than a perf run takes), then goes ahead with a warning: its results
// don't depend on timing, and a perf run held that long is stuck anyway.
//
// Where `flock` isn't installed (macOS) or KOTHAR_CI_LOCK=off, taking the lock does nothing.
//
//   node scripts/ci-lock.mjs browser -- npx playwright test …     run a command holding the shared lock
//   node scripts/ci-lock.mjs perf -- <command>                     run a command holding it alone
import { spawn as nodeSpawn, spawnSync } from 'node:child_process'
import { chmodSync, closeSync, mkdirSync, openSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const BUSY_CODE = 'PERF_MACHINE_BUSY'
const minutes = (value, fallback) => (Number.isFinite(Number(value)) && value !== '' && value !== undefined ? Number(value) : fallback) * 60_000

/** Whether flock(1) can be used here: installed, and not turned off. */
export function lockAvailable(env = process.env) {
  if (env.KOTHAR_CI_LOCK === 'off') return false
  return spawnSync('flock', ['--version'], { stdio: 'ignore' }).status === 0
}

/** The lock folder, made reachable by every user on the machine (it's a plain folder, not sticky, so either may open
 *  the other's lock files). Returns the paths of the two lock files. */
export function lockFiles(dir) {
  mkdirSync(dir, { recursive: true })
  try {
    chmodSync(dir, 0o777)
  } catch {
    // Made by the other user: they set its mode.
  }
  const files = { gate: join(dir, 'gate'), run: join(dir, 'run') }
  for (const file of Object.values(files)) {
    closeSync(openSync(file, 'a'))
    try {
      chmodSync(file, 0o666)
    } catch {
      // Made by the other user: they set its mode.
    }
  }
  return files
}

/**
 * Hold one flock: a child `flock <mode> <file> sh -c 'echo locked; exec cat'` prints "locked" once it has the lock and
 * then holds it until its stdin closes. Resolves with a release function, or null if `deadline` (ms, Date.now() clock)
 * passed first; then the child, which only ever waited, is stopped.
 */
export function holdFlock(file, mode, deadline, { spawn = nodeSpawn, now = Date.now } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('flock', [mode === 'shared' ? '-s' : '-x', file, 'sh', '-c', 'echo locked; exec cat >/dev/null'], { stdio: ['pipe', 'pipe', 'inherit'] })
    let settled = false
    const release = () =>
      new Promise((done) => {
        if (child.exitCode !== null || child.signalCode !== null) return done()
        child.once('exit', () => done())
        child.stdin.end()
      })
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.stdin.end()
      child.kill()
      resolve(null)
    }, Math.max(0, deadline - now()))
    child.stdout.on('data', (chunk) => {
      if (settled || !String(chunk).includes('locked')) return
      settled = true
      clearTimeout(timer)
      resolve(release)
    })
    child.once('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    })
    child.once('exit', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error(`flock exited ${code} before taking ${file}`))
    })
  })
}

/**
 * Take the lock as 'perf' (alone) or 'browser' (shared). Resolves with `{ release, held }`: `held` is false when the
 * lock is off here, or when browser work gave up waiting and goes ahead anyway. A perf run that can't get it in time
 * rejects with code PERF_MACHINE_BUSY.
 */
export async function takeLock(kind, options = {}) {
  const env = options.env ?? process.env
  const now = options.now ?? Date.now
  const log = options.log ?? ((line) => console.error(line))
  const available = options.available ?? lockAvailable(env)
  const none = { release: async () => {}, held: false }
  if (!available) return none
  const files = (options.lockFiles ?? lockFiles)(env.KOTHAR_CI_LOCK_DIR || '/run/lock/kothar-ci')
  const hold = (file, mode, deadline) => holdFlock(file, mode, deadline, { spawn: options.spawn, now })
  const perf = kind === 'perf'
  const waitMs = perf ? minutes(env.PERF_LOCK_WAIT, 20) : minutes(env.KOTHAR_CI_LOCK_WAIT, 40)
  const deadline = now() + waitMs
  const waiting = setTimeout(() => log(perf ? 'waiting for browser work on this machine to finish (ci-lock)…' : 'waiting: a timed perf run has the machine (ci-lock)…'), 1000)
  try {
    const gate = await hold(files.gate, perf ? 'exclusive' : 'shared', deadline)
    if (!gate) return gaveUp()
    const run = await hold(files.run, perf ? 'exclusive' : 'shared', deadline)
    // Browser work only passes through the gate; a perf run keeps it until it's done.
    if (!perf) await gate()
    if (!run) {
      if (perf) await gate()
      return gaveUp()
    }
    return {
      held: true,
      release: async () => {
        await run()
        if (perf) await gate()
      },
    }
  } finally {
    clearTimeout(waiting)
  }

  function gaveUp() {
    const mins = Math.round(waitMs / 60_000)
    if (perf) throw Object.assign(new Error(`another run held the machine's browser lock for ${mins} min (scripts/ci-lock.mjs). Timings now wouldn't compare with the baseline; try again when it's free.`), { code: BUSY_CODE })
    log(`ci-lock: still held after ${mins} min (a stuck perf run?); going ahead without it.`)
    return none
  }
}

/** Take the shared browser lock for the rest of this process: it's let go when the process exits. */
export const browserLock = () => takeLock('browser')

// Run as a command (through a symlinked path too: import.meta.url is the real path).
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [kind, dashes, cmd, ...rest] = process.argv.slice(2)
  if ((kind !== 'perf' && kind !== 'browser') || dashes !== '--' || !cmd) {
    console.error('usage: node scripts/ci-lock.mjs perf|browser -- <command> [args…]')
    process.exit(2)
  }
  let lock
  try {
    lock = await takeLock(kind)
  } catch (error) {
    if (error.code !== BUSY_CODE) throw error
    console.error(`Not measured: ${error.message}`)
    process.exit(75)
  }
  const child = nodeSpawn(cmd, rest, { stdio: 'inherit' })
  const code = await new Promise((resolve) => {
    child.once('error', (error) => {
      console.error(String(error))
      resolve(127)
    })
    child.once('exit', (c, signal) => resolve(c ?? (signal ? 1 : 0)))
  })
  await lock.release()
  process.exit(code)
}
