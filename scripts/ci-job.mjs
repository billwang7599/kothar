// One folder per job on kothar-ci, cleared when the job ends, so old copies, temp files and stray browsers don't pile
// up on the test server (they once filled its disk to 86%: ~20 GB of copies, 4,000 temp folders, 30 orphaned
// processes, some running for 12 days).
//
// - A job's files live in KOTHAR_CI_JOBS/<job> (default ~/jobs/<job>). Copy the code into `<job folder>/repo`.
// - `run` starts a command in a process group of its own with TMPDIR inside the job folder, so every mkdtemp and
//   every headless browser profile lands there. When the command ends, whatever it left running in its group (a
//   Chrome, a vitest worker, a fake engine) is stopped.
// - `end` stops the job's leftover groups and deletes its folder. Call it when the job is done.
// - `sweep` is for jobs that never called `end` (the agent hit a limit, the Mac slept): it ends jobs idle for
//   KOTHAR_CI_JOB_HOURS (default 24), and clears this user's own entries in /tmp idle for KOTHAR_CI_TMP_HOURS
//   (default 48). It keeps a job (or temp folder) that holds a KEEP file or a git checkout with uncommitted changes
//   or commits on no remote, and anything a live process has open or works in, and prints what it kept and why. kothar-ci runs it
//   daily from a systemd user timer (kothar-ci-sweep.timer).
//
// Deletes only ever touch a direct child of the jobs folder or of the temp folder, checked after resolving the path:
// an empty or odd job name throws instead of widening the delete (an empty shell variable once turned a scoped rm into
// one that wiped the server's home folder).
//
//   node scripts/ci-job.mjs path <job>            make the job's folder and print it
//   node scripts/ci-job.mjs run <job> -- <cmd…>   run a command as part of the job
//   node scripts/ci-job.mjs end <job>             stop its leftovers and delete its folder
//   node scripts/ci-job.mjs sweep [--dry-run]     end abandoned jobs, clear old temp entries
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync } from 'node:fs'
import { constants, homedir, tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const HOUR = 3_600_000
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export function jobsRoot(env = process.env) {
  const root = resolve(env.KOTHAR_CI_JOBS || join(homedir(), 'jobs'))
  if (root === '/' || root === resolve(homedir())) throw new Error(`ci-job: jobs folder can't be ${root}`)
  return root
}

/** `child` resolved, if it is a direct child of `root`; throws otherwise. */
export function directChild(root, child) {
  const path = resolve(root, child)
  const rel = relative(root, path)
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || rel.includes(sep)) throw new Error(`ci-job: ${path} is not inside ${root}`)
  return path
}

export function jobDir(name, env = process.env) {
  if (typeof name !== 'string' || !NAME.test(name)) throw new Error(`ci-job: bad job name ${JSON.stringify(name)} (letters, digits, . _ -)`)
  return directChild(jobsRoot(env), name)
}

const stateDir = (dir) => join(dir, '.ci-job')
const groupsFile = (dir) => join(stateDir(dir), 'groups')

/** Make the job's folder, its temp folder and its state; returns the folder. */
export function openJob(name, env = process.env) {
  const dir = jobDir(name, env)
  mkdirSync(join(stateDir(dir), 'tmp'), { recursive: true })
  return dir
}

const groupAlive = (pgid) => {
  try {
    process.kill(-pgid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms))

/** Stop a process group: TERM, then KILL whatever is still there after `graceMs`. */
export async function stopGroup(pgid, graceMs = 5000) {
  if (!Number.isInteger(pgid) || pgid <= 1 || !groupAlive(pgid)) return false
  try {
    process.kill(-pgid, 'SIGTERM')
  } catch {}
  const deadline = Date.now() + graceMs
  while (groupAlive(pgid) && Date.now() < deadline) await pause(50)
  if (groupAlive(pgid)) {
    try {
      process.kill(-pgid, 'SIGKILL')
    } catch {}
  }
  return true
}

const recordedGroups = (dir) => {
  try {
    return [...new Set(readFileSync(groupsFile(dir), 'utf8').split('\n').map(Number).filter((n) => Number.isInteger(n) && n > 1))]
  } catch {
    return []
  }
}

/** Run a command as part of the job; resolves with its exit code once it and its leftovers are gone. */
export function runJob(name, command, { env = process.env, stdio = 'inherit', graceMs } = {}) {
  if (!command.length) throw new Error('ci-job: run needs a command after --')
  const dir = openJob(name, env)
  const tmp = join(stateDir(dir), 'tmp')
  const child = spawn(command[0], command.slice(1), {
    stdio,
    detached: true,
    env: { ...env, TMPDIR: tmp, TMP: tmp, TEMP: tmp, KOTHAR_CI_JOB: name },
  })
  return new Promise((done, fail) => {
    child.on('error', fail)
    if (child.pid) appendFileSync(groupsFile(dir), `${child.pid}\n`)
    const forward = (signal) => () => {
      try {
        process.kill(-child.pid, signal)
      } catch {}
    }
    const onInt = forward('SIGINT')
    const onTerm = forward('SIGTERM')
    process.on('SIGINT', onInt)
    process.on('SIGTERM', onTerm)
    child.on('exit', async (code, signal) => {
      process.off('SIGINT', onInt)
      process.off('SIGTERM', onTerm)
      await stopGroup(child.pid, graceMs)
      done(code ?? 128 + (constants.signals[signal] ?? 0))
    })
  })
}

/** Folders some live process works in or has a file open in (Linux only; elsewhere, none known). */
export function pathsInUse() {
  const used = new Set()
  if (process.platform !== 'linux') return used
  for (const pid of readdirSync('/proc')) {
    if (!/^\d+$/.test(pid)) continue
    const add = (link) => {
      try {
        used.add(readlinkSync(link).replace(/ \(deleted\)$/, ''))
      } catch {}
    }
    add(`/proc/${pid}/cwd`)
    try {
      for (const fd of readdirSync(`/proc/${pid}/fd`)) add(`/proc/${pid}/fd/${fd}`)
    } catch {}
  }
  return used
}

const inUse = (dir, used) => [...used].some((p) => p === dir || p.startsWith(dir + sep))

/** Stop the job's leftover processes and delete its folder. */
export async function endJob(name, { env = process.env, graceMs } = {}) {
  const dir = jobDir(name, env)
  if (!existsSync(dir)) return false
  for (const pgid of recordedGroups(dir)) await stopGroup(pgid, graceMs)
  rmSync(directChild(jobsRoot(env), name), { recursive: true, force: true })
  return true
}

/** Newest modification time in a tree, not following links, not descending into node_modules or .git. */
export function newestChange(path) {
  let newest = 0
  const walk = (p) => {
    let st
    try {
      st = lstatSync(p)
    } catch {
      return
    }
    newest = Math.max(newest, st.mtimeMs)
    if (!st.isDirectory()) return
    let names = []
    try {
      names = readdirSync(p)
    } catch {}
    for (const n of names) if (n !== 'node_modules' && n !== '.git') walk(join(p, n))
  }
  walk(path)
  return newest
}

/** Git checkouts in a job (up to 3 folders down) holding work that isn't saved anywhere else. */
export function unsavedWork(dir) {
  const found = []
  const visit = (p, depth) => {
    if (existsSync(join(p, '.git'))) {
      const git = (...args) => spawnSync('git', ['-C', p, ...args], { encoding: 'utf8' })
      const status = git('status', '--porcelain')
      const local = git('rev-list', '--count', '--branches', '--not', '--remotes')
      if (status.status !== 0) found.push(`${p}: git status failed`)
      else if (status.stdout.trim()) found.push(`${p}: uncommitted changes`)
      else if (local.status === 0 && Number(local.stdout.trim()) > 0) found.push(`${p}: ${local.stdout.trim()} commit(s) on no remote`)
    }
    if (depth >= 3) return
    let names = []
    try {
      names = readdirSync(p, { withFileTypes: true })
    } catch {}
    for (const e of names) if (e.isDirectory() && e.name !== 'node_modules' && e.name !== '.git') visit(join(p, e.name), depth + 1)
  }
  visit(dir, 0)
  return found
}

/**
 * End jobs idle longer than KOTHAR_CI_JOB_HOURS and delete this user's temp entries idle longer than
 * KOTHAR_CI_TMP_HOURS. Returns what it removed and what it kept, with reasons.
 */
export async function sweep({ env = process.env, dryRun = false, now = Date.now(), tmpRoot = env.KOTHAR_CI_TMP_ROOT || tmpdir(), used = pathsInUse(), log = () => {} } = {}) {
  const jobHours = Number(env.KOTHAR_CI_JOB_HOURS) > 0 ? Number(env.KOTHAR_CI_JOB_HOURS) : 24
  const tmpHours = Number(env.KOTHAR_CI_TMP_HOURS) > 0 ? Number(env.KOTHAR_CI_TMP_HOURS) : 48
  const removed = []
  const kept = []
  const root = jobsRoot(env)
  if (existsSync(root)) {
    for (const name of readdirSync(root)) {
      if (!NAME.test(name)) continue
      const dir = jobDir(name, env)
      if (!statSync(dir).isDirectory()) continue
      const idle = (now - newestChange(dir)) / HOUR
      if (idle < jobHours) continue
      const why = existsSync(join(dir, 'KEEP')) ? ['KEEP file'] : inUse(dir, used) ? ['a live process uses it'] : unsavedWork(dir)
      if (why.length) {
        kept.push({ path: dir, why })
        continue
      }
      removed.push(dir)
      if (!dryRun) await endJob(name, { env })
    }
  }
  const tmp = resolve(tmpRoot)
  const uid = process.getuid?.()
  if (tmp !== '/' && existsSync(tmp) && uid !== undefined) {
    for (const name of readdirSync(tmp)) {
      const path = directChild(tmp, name)
      let st
      try {
        st = lstatSync(path)
      } catch {
        continue
      }
      if (st.uid !== uid) continue
      if (path === root || root.startsWith(path + sep)) continue
      if ((now - newestChange(path)) / HOUR < tmpHours) continue
      // Some jobs keep their copy in /tmp: the same rules as for a job folder.
      const why = inUse(path, used)
        ? ['a live process uses it']
        : !st.isDirectory()
          ? []
          : existsSync(join(path, 'KEEP'))
            ? ['KEEP file']
            : unsavedWork(path)
      if (why.length) {
        kept.push({ path, why })
        continue
      }
      removed.push(path)
      if (!dryRun) rmSync(directChild(tmp, name), { recursive: true, force: true })
    }
  }
  for (const p of removed) log(`${dryRun ? 'would remove' : 'removed'} ${p}`)
  for (const k of kept) log(`kept ${k.path}: ${k.why.join('; ')}`)
  return { removed, kept }
}

async function main(argv) {
  const [cmd, name, ...rest] = argv
  if (cmd === 'path') return void console.log(openJob(name))
  if (cmd === 'end') return void (await endJob(name))
  if (cmd === 'sweep') {
    const { removed, kept } = await sweep({ dryRun: argv.includes('--dry-run'), log: (line) => console.log(line) })
    return void console.log(`ci-job sweep: ${removed.length} removed, ${kept.length} kept`)
  }
  if (cmd === 'run') {
    const at = rest.indexOf('--')
    process.exitCode = await runJob(name, at === -1 ? rest : rest.slice(at + 1))
    return
  }
  console.error('usage: ci-job.mjs path|run|end <job> [-- command…] | sweep [--dry-run]')
  process.exitCode = 2
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
