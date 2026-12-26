import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createLocalMachine,
  NO_DIALOG_RULES,
  NO_DIALOG_SERVICES,
  realPath,
  RUN_TIMEOUT_MS,
  sandboxed,
  sandboxedFailure,
  SLEEP_GAP_MS,
  type SleepClock,
  STDERR_TAIL_CHARS,
  STRIPPED_ENV_KEYS,
  watchedCall,
  watchSleep,
} from './machine.ts'
import { keepFromSandbox, keepListFromSandbox } from './kept-paths.ts'
import { cantPs, cantSandbox, needs } from './test-env.ts'
import { onStreamError } from './stream-errors.ts'
import { until } from './test-wait.ts'

const cwd = process.cwd()
const node = process.execPath
const TEST_KILL_GRACE_MS = 100

// Keeps a fixture process running, but only while this test file's process is there. The machine starts each one in
// its own process group and many ignore SIGTERM, so a test worker that's killed (a run cut short, a hung test) used to
// leave them running for good. Only a gone process counts: a sandboxed one may not be allowed to signal it (EPERM).
const STAY = `setInterval(() => { try { process.kill(${process.pid}, 0) } catch (e) { if (e.code === 'ESRCH') process.exit() } }, 500)`

// Every process group a machine here started, force-killed after the file in case a failed test left one running.
const groups = new Set<number>()
const localMachine = (options: Parameters<typeof createLocalMachine>[0]) => {
  const machine = createLocalMachine(options)
  const spawn = machine.spawn
  machine.spawn = (...args) => {
    const proc = spawn(...args)
    if (proc.pid !== undefined) groups.add(proc.pid)
    return proc
  }
  return machine
}
afterAll(() => {
  for (const pgid of groups) {
    try {
      process.kill(-pgid, 'SIGKILL')
    } catch {
      // Already gone.
    }
  }
})

// A run's timer starts at spawn, and under load node can take longer than a short timeout just to start, so runs that
// aren't about timing out get plenty of time; tests of the timeout pass a short one.
const fast = localMachine({ killGraceMs: TEST_KILL_GRACE_MS, runTimeoutMs: 10_000 })

// kill(pid, 0) still succeeds on a process that has exited (Z) or is exiting (E) until its new parent reaps it.
const alive = (pid: number) => {
  const state = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim()
  return state !== '' && !/^[ZE]/.test(state)
}

// Returns as soon as the check passes; the limit is only for a check that never will, and a busy computer can take
// seconds to start node, deliver a signal or reap a process.
const waitFor = (check: () => boolean, timeoutMs = 20_000) => until(check, { timeoutMs, everyMs: 20 })

const spawnGrandchild = (code: string, options = '{}') =>
  `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(code)}], ${options})`

// The machine's own timers (run timeouts, kill graces) on a fake clock, so a test moves time past them itself and a slow
// start or exit under load can't land on the wrong side of one. Processes, their output and group polls stay real.
const fakeTimeouts = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
// Resolves once a process's output holds `text`.
const outputHas = (onStdout: (listener: (chunk: string) => void) => void, text: string) =>
  new Promise<void>((resolve) => {
    let output = ''
    onStdout((chunk) => {
      output += chunk
      if (output.includes(text)) resolve()
    })
  })

const leftovers: number[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const pid of leftovers.splice(0)) if (alive(pid)) process.kill(pid, 'SIGKILL')
})

describe('localMachine', () => {
  it('keeps login-overriding keys out of the engine env, but lets options.env set them', async () => {
    for (const key of STRIPPED_ENV_KEYS) process.env[key] = 'leaked'
    process.env.KOTHAR_TEST_KEPT = 'kept'
    try {
      const print = `console.log(JSON.stringify(process.env))`
      const { stdout } = await fast.run(node, ['-e', print], { cwd })
      const env = JSON.parse(stdout)
      for (const key of STRIPPED_ENV_KEYS) expect(env[key]).toBeUndefined()
      expect(env.KOTHAR_TEST_KEPT).toBe('kept')

      const key = STRIPPED_ENV_KEYS[0]
      const explicit = await fast.run(node, ['-e', print], { cwd, env: { [key]: 'chosen' } })
      expect(JSON.parse(explicit.stdout)[key]).toBe('chosen')
    } finally {
      for (const key of STRIPPED_ENV_KEYS) delete process.env[key]
      delete process.env.KOTHAR_TEST_KEPT
    }
  })

  it("keeps the core's UI token from engines, so an agent can't approve its own tool calls", () => {
    expect(STRIPPED_ENV_KEYS).toContain('KOTHAR_TOKEN')
  })

  it("keeps a listener's throw from escaping, reports it, and still runs the other listeners", async () => {
    const reports: string[] = []
    const stop = onStreamError((message) => reports.push(message))
    try {
      const proc = fast.spawn(node, ['-e', `process.stdout.write('one line\\n')`], { cwd })
      let output = ''
      proc.onStdout(() => {
        throw new TypeError('a bad line')
      })
      proc.onStdout((chunk) => void (output += chunk))
      proc.onExit(() => {
        throw new TypeError('a bad exit')
      })
      const code = await new Promise<number | null>((resolve) => proc.onExit((code) => resolve(code)))
      expect(code).toBe(0)
      expect(output).toBe('one line\n')
      expect(reports).toHaveLength(2)
      expect(reports[0]).toMatch(/^Reading an engine's output: TypeError \(machine\.test\.ts:\d+\)$/)
      expect(reports[1]).toMatch(/^Handling an engine that stopped: TypeError \(machine\.test\.ts:\d+\)$/)
    } finally {
      stop()
    }
  })

  it('hands only the tail of stderr to exit listeners', async () => {
    const write = `process.stderr.write('a'.repeat(${STDERR_TAIL_CHARS}) + 'b'.repeat(${STDERR_TAIL_CHARS}))`
    const proc = fast.spawn(node, ['-e', write], { cwd })
    const [code, stderrTail] = await new Promise<[number | null, string]>((resolve) =>
      proc.onExit((code, stderrTail) => resolve([code, stderrTail])),
    )
    expect(code).toBe(0)
    expect(stderrTail).toBe('b'.repeat(STDERR_TAIL_CHARS))
  })

  it('waits the kill grace for a process that ignores SIGTERM, then sends SIGKILL', async () => {
    const proc = fast.spawn(
      node,
      ['-e', `process.on('SIGTERM', () => console.log('term')); console.log('ready'); ${STAY}`],
      { cwd },
    )
    const lines: string[] = []
    await new Promise<void>((resolve) =>
      proc.onStdout((chunk) => {
        lines.push(...chunk.trim().split('\n'))
        resolve()
      }),
    )
    const exited = new Promise<number | null>((resolve) => proc.onExit(resolve))
    const start = performance.now()
    proc.kill()
    expect(await exited).toBeNull()
    expect(lines).toEqual(['ready', 'term'])
    expect(performance.now() - start).toBeGreaterThanOrEqual(TEST_KILL_GRACE_MS - 10)
  })

  it('keeps the first kill grace when killed again', async () => {
    fakeTimeouts()
    const machine = localMachine({ killGraceMs: 300 })
    const stubborn = `process.on('SIGTERM', () => {}); console.log('ready'); ${STAY}`
    const proc = machine.spawn(node, ['-e', stubborn], { cwd })
    await outputHas(proc.onStdout, 'ready')
    const exited = new Promise<number | null>((resolve) => proc.onExit(resolve))
    proc.kill()
    vi.advanceTimersByTime(200)
    proc.kill()
    // Still the one SIGKILL timer, due 100 ms on: a second grace would put it 300 ms on.
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(100)
    expect(await exited).toBeNull()
  })

  it('kills the processes an engine started', async (context) => {
    needs(context, cantPs)
    const grandchild = spawnGrandchild(STAY)
    const parent = `const c = ${grandchild}; console.log(c.pid); ${STAY}`
    const proc = fast.spawn(node, ['-e', parent], { cwd })
    const pid = await new Promise<number>((resolve) => proc.onStdout((chunk) => resolve(Number(chunk.trim()))))
    leftovers.push(pid)
    expect(alive(pid)).toBe(true)
    proc.kill()
    await waitFor(() => !alive(pid))
  })

  it('force-kills a started process that ignores SIGTERM after the engine has exited', async (context) => {
    needs(context, cantPs)
    // A grace long enough that the engine's exit is seen before the SIGKILL lands, however slow the machine is.
    const machine = localMachine({ killGraceMs: 1000 })
    // The grandchild says when its SIGTERM handler is set; killed before then, it would die of the SIGTERM.
    const stubborn = `process.on('SIGTERM', () => {}); console.log('ready'); ${STAY}`
    const grandchild = spawnGrandchild(stubborn, `{ stdio: ['ignore', 'pipe', 'ignore'] }`)
    const parent = `const c = ${grandchild}; c.stdout.once('data', () => console.log(c.pid)); ${STAY}`
    const proc = machine.spawn(node, ['-e', parent], { cwd })
    const pid = await new Promise<number>((resolve) => proc.onStdout((chunk) => resolve(Number(chunk.trim()))))
    leftovers.push(pid)
    const exited = new Promise<number | null>((resolve) => proc.onExit(resolve))
    proc.kill()
    await exited
    expect(alive(pid)).toBe(true)
    await waitFor(() => !alive(pid))
  })

  it('sends SIGTERM to a run that times out and SIGKILL only after the kill grace', async () => {
    // Time moves only once the child says its handler is set: a SIGTERM before then would kill it outright.
    fakeTimeouts()
    const machine = localMachine({ killGraceMs: 200, runTimeoutMs: 1000 })
    const hang = `process.on('SIGTERM', () => console.log('term')); console.log('ready'); ${STAY}`
    let output = ''
    const outputs: (() => void)[] = []
    const onStdout = (chunk: string) => ((output += chunk), outputs.splice(0).forEach((wake) => wake()))
    const printed = async (text: string) => {
      while (!output.includes(text)) await new Promise<void>((wake) => outputs.push(wake))
    }
    const running = machine.run(node, ['-e', hang], { cwd, onStdout })
    await printed('ready')
    vi.advanceTimersByTime(1000)
    await printed('term')
    // SIGTERM'd and ignoring it: the grace's SIGKILL is still waiting until the grace is over.
    vi.advanceTimersByTime(199)
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(1)
    expect(vi.getTimerCount()).toBe(0)
    const result = await running
    expect(result.code).toBeNull()
    expect(result.stdout).toBe('ready\nterm\n')
  })

  it('lets one run take longer than the default timeout', async () => {
    // The run's clock is fake and already past the default when the child finishes, however slowly it starts.
    fakeTimeouts()
    const short = localMachine({ runTimeoutMs: 300 })
    const running = short.run(node, ['-e', 'setTimeout(() => console.log("done"), 500)'], { cwd, timeoutMs: 2000 })
    vi.advanceTimersByTime(1999)
    const result = await running
    expect(result).toMatchObject({ code: 0, stdout: 'done\n' })
  })

  it('gives up on a run that takes too long', async (context) => {
    needs(context, cantPs)
    const start = performance.now()
    const hang = `process.on('SIGTERM', () => {}); console.log(process.pid); ${STAY}`
    const result = await fast.run(node, ['-e', hang], { cwd, timeoutMs: 300 })
    expect(result.code).toBeNull()
    expect(result.stderr).toMatch(/timed out after 300ms/)
    expect(performance.now() - start).toBeLessThan(RUN_TIMEOUT_MS)
    const pid = Number(result.stdout.trim())
    leftovers.push(pid)
    await waitFor(() => !alive(pid))
  })

  it('writes the input to a run, then closes its stdin', async () => {
    const echo = `process.stdin.pipe(process.stdout)`
    expect((await fast.run(node, ['-e', echo], { cwd, input: 'one\ntwo\n' })).stdout).toBe('one\ntwo\n')
    expect((await fast.run(node, ['-e', echo], { cwd })).stdout).toBe('')
  })

  it('hands a run its output as it comes, and stops it when its signal aborts', async () => {
    const chunks: string[] = []
    const controller = new AbortController()
    const tick = `console.log('one'); setTimeout(() => console.log('two'), 50); ${STAY}`
    const running = fast.run(node, ['-e', tick], {
      cwd,
      timeoutMs: 5000,
      signal: controller.signal,
      onStdout: (chunk) => chunks.push(chunk),
    })
    await waitFor(() => chunks.join('').includes('two'))
    controller.abort()
    expect(await running).toMatchObject({ code: null, stdout: 'one\ntwo\n' })
    expect(chunks.join('')).toBe('one\ntwo\n')
  })

  it('reports a missing command without rejecting, in plain words', async () => {
    const result = await fast.run('kothar-no-such-command', [], { cwd })
    expect(result.code).toBeNull()
    expect(result.stderr).toBe("Kothar couldn't find kothar-no-such-command. It may have been uninstalled or moved: install it again, then try once more.")
  })

  it("puts sandbox-exec's missing-command line in the same plain words", () => {
    expect(sandboxedFailure("sandbox-exec: execvp() of 'claude' failed: No such file or directory\n")).toBe(
      "Kothar couldn't find claude. It may have been uninstalled or moved: install it again, then try once more.\n",
    )
    expect(sandboxedFailure('Error: something else')).toBe('Error: something else')
  })

  it('says a run that timed out while the computer slept slept, and one that timed out awake not', async () => {
    let jump = 0
    const sleepClock: SleepClock = { wall: () => performance.now() + jump, awake: () => performance.now(), every: () => () => {} }
    const machine = localMachine({ runTimeoutMs: 100, sleepClock })
    const hang = STAY
    const awake = await machine.run(node, ['-e', hang], { cwd })
    expect(awake.slept).toBeUndefined()
    expect(awake.stderr).toMatch(/timed out after 100ms$/)
    const running = machine.run(node, ['-e', hang], { cwd })
    jump = 15 * 60_000
    const slept = await running
    expect(slept).toMatchObject({ code: null, slept: true })
    expect(slept.stderr).toMatch(/timed out after 100ms while the computer slept$/)
  })

  it('stopAll waits for an engine that ignores SIGTERM until it is force-killed', async (context) => {
    needs(context, cantPs)
    const machine = localMachine({ killGraceMs: 200 })
    const stubborn = `process.on('SIGTERM', () => {}); console.log(process.pid); ${STAY}`
    const proc = machine.spawn(node, ['-e', stubborn], { cwd })
    const pid = await new Promise<number>((resolve) => proc.onStdout((chunk) => resolve(Number(chunk.trim()))))
    leftovers.push(pid)
    const start = performance.now()
    await machine.stopAll()
    expect(performance.now() - start).toBeGreaterThanOrEqual(190)
    expect(alive(pid)).toBe(false)
  })

  it('stopAll returns as soon as engines and the processes they started have exited', async (context) => {
    needs(context, cantPs)
    // The grace's SIGKILL is on a fake clock that never moves, so stopAll can only return by seeing the exits.
    fakeTimeouts()
    const machine = localMachine({ killGraceMs: 5000 })
    const slowToStop = `process.on('SIGTERM', () => setTimeout(() => process.exit(), 300)); console.log('ready'); ${STAY}`
    const grandchild = spawnGrandchild(slowToStop, `{ stdio: ['ignore', 'pipe', 'ignore'] }`)
    const parent = `const c = ${grandchild}; c.stdout.once('data', () => console.log(c.pid)); ${STAY}`
    const proc = machine.spawn(node, ['-e', parent], { cwd })
    const pid = await new Promise<number>((resolve) => proc.onStdout((chunk) => resolve(Number(chunk.trim()))))
    leftovers.push(pid)
    await machine.stopAll()
    expect(alive(pid)).toBe(false)
  })

  it('says whether it can sandbox: on macOS, and on Linux only with a working bwrap (bwrap.test.ts)', () => {
    expect(localMachine({ platform: 'darwin' }).canSandbox).toBe(true)
    expect(localMachine({ platform: 'linux', linux: null }).canSandbox).toBe(false)
    expect(localMachine({ platform: 'win32' }).canSandbox).toBe(false)
  })

  it('refuses to start a sandboxed process where it has no sandbox, rather than run it unsandboxed', async () => {
    const linux = localMachine({ platform: 'linux', linux: null })
    const options = { cwd, sandbox: { writable: [cwd] } }
    expect(() => linux.spawn(node, ['-e', ''], options)).toThrow(/can't sandbox engines on linux/)
    await expect(linux.run(node, ['-e', ''], options)).rejects.toThrow(/can't sandbox engines on linux/)
  })
})

describe('watching for sleep', () => {
  // A clock the test moves: wall and awake time, with the heartbeat due every 5 s while the computer is awake.
  const fakeClock = () => {
    const clock = { wall: 0, awake: 0, beat: undefined as (() => void) | undefined, stopped: false }
    const sleepClock: SleepClock = {
      wall: () => clock.wall,
      awake: () => clock.awake,
      every: (beat) => {
        clock.beat = beat
        return () => (clock.stopped = true)
      },
    }
    // asleep: wall time passes, the awake clock and the heartbeat don't. frozen: both clocks pass (an awake clock that
    // counts sleep) but no heartbeat comes.
    const pass = (ms: number, { asleep = false, frozen = false } = {}) => {
      if (asleep || frozen) {
        clock.wall += ms
        if (frozen) clock.awake += ms
        return
      }
      for (let left = ms; left > 0; left -= 5_000) {
        const step = Math.min(5_000, left)
        clock.wall += step
        clock.awake += step
        if (step === 5_000) clock.beat?.()
      }
    }
    return { clock, sleepClock, pass }
  }

  it('sees no sleep while the computer stays awake, however long the call', () => {
    const { clock, sleepClock, pass } = fakeClock()
    const watch = watchSleep(sleepClock)
    expect(clock.beat).toBeDefined()
    pass(300_000)
    expect(watch.slept()).toBe(false)
    expect(watch.awakeMs()).toBe(300_000)
  })

  it('sees sleep when wall time runs ahead of the awake clock', () => {
    const { sleepClock, pass } = fakeClock()
    const watch = watchSleep(sleepClock)
    pass(60_000)
    pass(15 * 60_000, { asleep: true })
    pass(120_000)
    expect(watch.slept()).toBe(true)
    expect(watch.awakeMs()).toBe(180_000)
  })

  it('sees sleep from a late heartbeat even when the awake clock counted the sleep too', () => {
    const { sleepClock, pass } = fakeClock()
    const watch = watchSleep(sleepClock)
    pass(5_000)
    pass(10 * 60_000, { frozen: true })
    pass(5_000)
    expect(watch.slept()).toBe(true)
  })

  it('ignores a short nap under the threshold', () => {
    const { sleepClock, pass } = fakeClock()
    const watch = watchSleep(sleepClock)
    pass(10_000, { asleep: true })
    expect(watch.slept()).toBe(false)
    expect(SLEEP_GAP_MS).toBeGreaterThan(10_000)
  })

  it('marks a failed call slept, timed out, or neither, and stops watching once it settles', async () => {
    const failAfter = (fake: ReturnType<typeof fakeClock>, ms: number, asleep = false) => () => {
      fake.pass(ms, { asleep })
      return Promise.reject(new Error('claude timed out after 180000ms'))
    }
    const slept = fakeClock()
    await expect(watchedCall(failAfter(slept, 20 * 60_000, true), 180_000, slept.sleepClock)).rejects.toMatchObject({ kind: 'slept' })
    expect(slept.clock.stopped).toBe(true)
    const late = fakeClock()
    await expect(watchedCall(failAfter(late, 180_000), 180_000, late.sleepClock)).rejects.toMatchObject({ kind: 'timeout' })
    const quick = fakeClock()
    const error = await watchedCall(failAfter(quick, 2_000), 180_000, quick.sleepClock).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(Error)
    expect((error as { kind?: string }).kind).toBeUndefined()
    const fine = fakeClock()
    expect(await watchedCall(async () => 'ok', 180_000, fine.sleepClock)).toBe('ok')
    expect(fine.clock.stopped).toBe(true)
  })
})

describe('the sandbox profile', () => {
  const profileOf = (sandbox: Parameters<typeof sandboxed>[2]) => {
    const { command, args } = sandboxed('/bin/echo', ['hi'], sandbox, 'darwin')
    expect(command).toBe('/usr/bin/sandbox-exec')
    expect(args[0]).toBe('-p')
    return args[1] ?? ''
  }

  it("keeps every sandboxed process from reaching authd and SecurityAgent, so it can't put up a keychain dialog", () => {
    for (const name of ['com.apple.authd', 'com.apple.SecurityAgent']) expect(NO_DIALOG_SERVICES).toContain(name)
    for (const service of NO_DIALOG_SERVICES) expect(NO_DIALOG_RULES).toContain(`(global-name "${service}")`)
    expect(NO_DIALOG_RULES).toMatch(/^\(deny mach-lookup /)
  })

  it('denies them last, so no allow rule (writable folders, the keychain an engine may write) lets them back in', () => {
    const keychain = join(cwd, 'Library', 'Keychains', 'login.keychain-db*')
    for (const sandbox of [{ writable: [] }, { writable: [cwd, keychain], readOnly: [join(cwd, 'ref')] }]) {
      const profile = profileOf(sandbox)
      expect(profile.endsWith(NO_DIALOG_RULES)).toBe(true)
      expect(profile.match(/mach-lookup/g)).toHaveLength(1)
    }
  })

  it("denies reading a file kept from the sandbox (the CLI's token), by its real path, after every allow", () => {
    const dir = mkdtempSync(join(tmpdir(), 'kothar-keep-'))
    const file = join(dir, 'cli.json')
    const forget = keepFromSandbox(file)
    try {
      const { args } = sandboxed('/bin/echo', ['hi'], { writable: [dir] }, 'darwin')
      const profile = args[1] ?? ''
      expect(profile).toMatch(/\(deny file-read\* \(subpath \(param "H0"\)\)\)/)
      expect(profile.lastIndexOf('(deny file-read*')).toBeGreaterThan(profile.lastIndexOf('(allow file-write*'))
      expect(args).toEqual(expect.arrayContaining(['-D', `H0=${realPath(file)}`]))
    } finally {
      forget()
      rmSync(dir, { recursive: true, force: true })
    }
    expect(sandboxed('/bin/echo', ['hi'], { writable: [] }, 'darwin').args[1]).not.toContain('file-read')
  })

  it("gives a session its own key folder back after every denial, readable and writable, by its real path", () => {
    const root = mkdtempSync(join(tmpdir(), 'kothar-keys-'))
    const own = join(root, 'mine')
    const forget = keepFromSandbox(root)
    try {
      const { args } = sandboxed('/bin/echo', ['hi'], { writable: [], own }, 'darwin')
      const profile = args[1] ?? ''
      expect(profile.lastIndexOf('(allow file-read* (subpath (param "O")))')).toBeGreaterThan(profile.lastIndexOf('(deny file-read*'))
      expect(args).toEqual(expect.arrayContaining(['-D', `O=${realPath(own)}`]))
      expect(args).toEqual(expect.arrayContaining(['-D', `W0=${realPath(own)}`]))
    } finally {
      forget()
      rmSync(root, { recursive: true, force: true })
    }
    expect(sandboxed('/bin/echo', ['hi'], { writable: [] }, 'darwin').args[1]).not.toContain('(param "O")')
  })

  it("asks a kept list again at each sandbox's start (what extensions keep), and a path kept twice is denied once", () => {
    const dir = mkdtempSync(join(tmpdir(), 'kothar-keep-'))
    const [first, second] = [join(dir, 'pairing.msg'), join(dir, 'state.json')]
    let now = [{ path: first }]
    const kept = () => sandboxed('/bin/echo', ['hi'], { writable: [] }, 'darwin').args.filter((arg) => /^H\d+=/.test(arg))
    const forgetList = keepListFromSandbox(() => now)
    const forgetOne = keepFromSandbox(first)
    try {
      expect(kept()).toEqual([`H0=${realPath(first)}`])
      now = [{ path: first }, { path: second }]
      expect(kept()).toEqual([`H0=${realPath(first)}`, `H1=${realPath(second)}`])
    } finally {
      forgetList()
      forgetOne()
      rmSync(dir, { recursive: true, force: true })
    }
    expect(kept()).toEqual([])
  })

  it("leaves the keychain's own service alone, so an engine's keychain login keeps working", () => {
    const profile = profileOf({ writable: [] })
    expect(profile).not.toMatch(/com\.apple\.SecurityServer|com\.apple\.securityd/)
  })
})

describe.skipIf(process.platform !== 'darwin')('a sandboxed process', () => {
  beforeEach((context) => needs(context, cantSandbox))
  // Made in a hook: this block's body runs even where its tests are skipped, and its afterAll doesn't.
  let root: string
  beforeAll(() => void (root = mkdtempSync(join(tmpdir(), 'kothar-sandbox-'))))
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  let dirs = 0
  const newDir = () => {
    const dir = join(root, `dir-${++dirs}`)
    mkdirSync(dir)
    return dir
  }
  const tryWrites = (paths: string[]) => `
    const fs = require('node:fs')
    console.log(JSON.stringify(${JSON.stringify(paths)}.map((path) => {
      try {
        fs.writeFileSync(path, 'x')
        return 'ok'
      } catch (error) {
        return error.code
      }
    })))`
  const writes = async (writable: string[], paths: string[]) => {
    const { stdout, stderr } = await fast.run(node, ['-e', tryWrites(paths)], { cwd, sandbox: { writable } })
    if (!stdout) throw new Error(stderr)
    return JSON.parse(stdout)
  }

  it('writes only inside its writable folders', async () => {
    const [inside, outside] = [newDir(), newDir()]
    const paths = [join(inside, 'a'), join(outside, 'b'), join(root, 'c')]
    expect(await writes([inside], paths)).toEqual(['ok', 'EPERM', 'EPERM'])
  })

  it('passes the limit on to every process it starts', async () => {
    const [inside, outside] = [newDir(), newDir()]
    const write = (path: string) => JSON.stringify(`require('node:fs').writeFileSync(${JSON.stringify(path)}, 'x')`)
    const child = (path: string) =>
      `console.log(require('node:child_process').spawnSync(process.execPath, ['-e', ${write(path)}], { stdio: 'inherit' }).status)`
    const run = (path: string) => fast.run(node, ['-e', child(path)], { cwd, sandbox: { writable: [inside] } })
    expect((await run(join(inside, 'a'))).stdout.trim()).toBe('0')
    const denied = await run(join(outside, 'b'))
    expect(denied.stdout.trim()).toBe('1')
    expect(denied.stderr).toMatch(/EPERM/)
  })

  it('matches folders by their real path, so a symlinked one stays writable', async () => {
    const real = newDir()
    const link = join(root, `link-${dirs}`)
    symlinkSync(real, link)
    expect(await writes([link], [join(link, 'a'), join(real, 'b'), join(root, 'c')])).toEqual(['ok', 'ok', 'EPERM'])
  })

  it("can't read a folder kept from the sandbox (the window's Session Storage), or a hard link to a file in it, and reads the rest", async () => {
    const [kept, work] = [newDir(), newDir()]
    writeFileSync(join(kept, '000003.log'), 'secret')
    writeFileSync(join(work, 'mine.txt'), 'mine')
    const forget = keepFromSandbox(kept)
    try {
      const script = `
        const fs = require('node:fs')
        const attempt = (run) => { try { run(); return 'ok' } catch (error) { return error.code } }
        console.log(JSON.stringify([
          attempt(() => fs.readFileSync(${JSON.stringify(join(kept, '000003.log'))})),
          attempt(() => fs.readdirSync(${JSON.stringify(kept)})),
          attempt(() => { fs.linkSync(${JSON.stringify(join(kept, '000003.log'))}, ${JSON.stringify(join(work, 'linked'))}); fs.readFileSync(${JSON.stringify(join(work, 'linked'))}) }),
          attempt(() => fs.readFileSync(${JSON.stringify(join(work, 'mine.txt'))})),
        ]))`
      const { stdout, stderr } = await fast.run(node, ['-e', script], { cwd, sandbox: { writable: [work] } })
      if (!stdout) throw new Error(stderr)
      expect(JSON.parse(stdout)).toEqual(['EPERM', 'EPERM', 'EPERM', 'ok'])
    } finally {
      forget()
    }
  })

  it("reads, writes and resolves its own key folder, and can't read another session's next to it", async () => {
    const keys = newDir()
    const [mine, theirs] = [join(keys, 'mine'), join(keys, 'theirs')]
    for (const dir of [mine, theirs]) {
      mkdirSync(dir)
      writeFileSync(join(dir, 'token'), dir)
    }
    const forget = keepFromSandbox(keys)
    try {
      const script = `
        const fs = require('node:fs')
        const attempt = (run) => { try { run(); return 'ok' } catch (error) { return error.code } }
        console.log(JSON.stringify([
          attempt(() => fs.readFileSync(${JSON.stringify(join(mine, 'token'))})),
          attempt(() => fs.writeFileSync(${JSON.stringify(join(mine, 'config'))}, 'x')),
          attempt(() => fs.readFileSync(${JSON.stringify(join(theirs, 'token'))})),
          attempt(() => fs.readdirSync(${JSON.stringify(keys)})),
          attempt(() => fs.realpathSync.native(${JSON.stringify(mine)})),
          attempt(() => fs.realpathSync.native(${JSON.stringify(theirs)})),
        ]))`
      const { stdout, stderr } = await fast.run(node, ['-e', script], { cwd, sandbox: { writable: [], own: mine } })
      if (!stdout) throw new Error(stderr)
      expect(JSON.parse(stdout)).toEqual(['ok', 'ok', 'EPERM', 'EPERM', 'ok', 'EPERM'])
    } finally {
      forget()
    }
  })

  it('allows a writable folder that does not exist yet', async () => {
    const later = join(newDir(), 'later')
    const script = `require('node:fs').mkdirSync(${JSON.stringify(later)}); ${tryWrites([join(later, 'a'), join(root, 'b')])}`
    const { stdout } = await fast.run(node, ['-e', script], { cwd, sandbox: { writable: [later] } })
    expect(JSON.parse(stdout)).toEqual(['ok', 'EPERM'])
  })

  it('treats a writable path ending in * as a prefix, for lock and temp files next to a file', async () => {
    const dir = newDir()
    const file = join(dir, 'login.keychain-db')
    const paths = [file, `${file}.sb-123`, join(dir, 'login.keychain'), join(dir, 'other')]
    expect(await writes([`${file}*`], paths)).toEqual(['ok', 'ok', 'EPERM', 'EPERM'])
  })

  it('keeps read-only paths inside a writable folder read-only, a file or a whole folder', async () => {
    const dir = newDir()
    const [ref, locked] = [join(dir, 'main'), join(dir, 'locked')]
    mkdirSync(locked)
    const paths = [ref, `${ref}.lock`, join(locked, 'a'), join(dir, 'other')]
    const { stdout } = await fast.run(node, ['-e', tryWrites(paths)], {
      cwd,
      sandbox: { writable: [dir], readOnly: [ref, `${ref}.lock`, locked] },
    })
    expect(JSON.parse(stdout)).toEqual(['EPERM', 'EPERM', 'EPERM', 'ok'])
  })

  it('takes any path as it is, quotes and newlines included', async () => {
    const odd = join(newDir(), 'we"ird\\ (dir)\n")(allow file-write*)')
    mkdirSync(odd)
    expect(await writes([odd], [join(odd, 'a'), join(root, 'escaped')])).toEqual(['ok', 'EPERM'])
  })

  // `security` without a prompt: authorizationdb read asks authd, list-keychains asks securityd. Neither shows UI.
  it('cannot reach authd, where keychain and admin dialogs come from, but still reaches the keychain', async () => {
    const security = (...args: string[]) => fast.run('/usr/bin/security', args, { cwd, sandbox: { writable: [] }, timeoutMs: 5000 })
    const authd = await security('authorizationdb', 'read', 'system.login.console')
    expect(authd.code).not.toBe(0)
    const unsandboxed = spawnSync('/usr/bin/security', ['authorizationdb', 'read', 'system.login.console'])
    expect(unsandboxed.status).toBe(0)
    const keychains = await security('list-keychains')
    expect(keychains.code).toBe(0)
  })

  it('can still use /dev/null, its own output and a terminal', async () => {
    const script = `
      const fs = require('node:fs')
      fs.writeFileSync('/dev/null', 'x')
      fs.writeFileSync('/dev/stdout', 'out ')
      fs.writeFileSync('/dev/fd/1', 'fd ')
      fs.closeSync(fs.openSync('/dev/ptmx', 'r+'))
      console.log('pty')`
    const { stdout, stderr } = await fast.run(node, ['-e', script], { cwd, sandbox: { writable: [] } })
    expect(stderr).toBe('')
    expect(stdout).toBe('out fd pty\n')
  })

  it('points temp files and caches into its temp folder, made if missing, which it can write', async () => {
    const tmpDir = join(newDir(), '.tmp')
    const script = `${tryWrites([join(tmpDir, 'a')])}; console.log(JSON.stringify(process.env))`
    const { stdout, stderr } = await fast.run(node, ['-e', script], { cwd, sandbox: { writable: [], tmpDir } })
    const [writes, env] = stdout.trim().split('\n').map((line) => JSON.parse(line))
    expect(stderr).toBe('')
    expect(writes).toEqual(['ok'])
    expect(env).toMatchObject({
      TMPDIR: tmpDir,
      TMPPREFIX: join(tmpDir, 'zsh'),
      XDG_CACHE_HOME: join(tmpDir, 'cache'),
      npm_config_cache: join(tmpDir, 'cache', 'npm'),
    })
  })

  it('lets zsh here-documents and mktemp work in a process with a temp folder', async () => {
    const sandbox = { writable: [], tmpDir: join(newDir(), '.tmp') }
    const heredoc = await fast.run('/bin/zsh', ['-c', 'cat <<EOF\nhere\nEOF'], { cwd, sandbox })
    expect(heredoc).toMatchObject({ code: 0, stdout: 'here\n' })
    const mktemp = await fast.run('/usr/bin/mktemp', ['-t', 'kothar'], { cwd, sandbox })
    expect(mktemp.stderr).toBe('')
    rmSync(mktemp.stdout.trim(), { force: true })
  })

  it('is still stopped with the processes it started', async (context) => {
    needs(context, cantPs)
    const grandchild = spawnGrandchild(STAY)
    const parent = `const c = ${grandchild}; console.log(c.pid); ${STAY}`
    const proc = fast.spawn(node, ['-e', parent], { cwd, sandbox: { writable: [] } })
    const pid = await new Promise<number>((resolve) => proc.onStdout((chunk) => resolve(Number(chunk.trim()))))
    leftovers.push(pid)
    proc.kill()
    await waitFor(() => !alive(pid))
  })
})

describe('when the core dies', () => {
  const machineUrl = new URL('./machine.ts', import.meta.url).href
  const runCore = async (death: string) => {
    const engine = `process.on('SIGTERM', () => {}); ${STAY}`
    const script = `
      import { localMachine } from ${JSON.stringify(machineUrl)}
      const proc = localMachine.spawn(process.execPath, ['-e', ${JSON.stringify(`console.log(process.pid); ${engine}`)}], { cwd: process.cwd() })
      proc.onStdout((chunk) => { console.log(chunk.trim()); ${death} })
      ${STAY}`
    const core = spawn(node, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'ignore'] })
    const pid = await new Promise<number>((resolve) => core.stdout.on('data', (chunk) => resolve(Number(String(chunk).trim()))))
    leftovers.push(pid)
    await new Promise((resolve) => core.on('exit', resolve))
    return pid
  }

  it('kills its engines when it crashes', async (context) => {
    needs(context, cantPs)
    const pid = await runCore(`setTimeout(() => { throw new Error('crash') })`)
    await waitFor(() => !alive(pid))
  })

  it('kills its engines when it exits', async (context) => {
    needs(context, cantPs)
    const pid = await runCore(`process.exit(3)`)
    await waitFor(() => !alive(pid))
  })
})
