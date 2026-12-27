import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { bwrapPlan, bwrapWorks, findBwrap, onPath, type ShieldOptions, socketShields } from './bwrap.ts'
import { type Kept, keptPaths } from './kept-paths.ts'
import { MAX_OUTPUT_CHARS, tooMuchOutput } from './output-limit.ts'
import { quickCommand } from './quick-command.ts'
import type { EngineProcess, Machine, Sandbox, SpawnOptions } from './shared.ts'
import { reportStreamError } from './stream-errors.ts'

const KILL_GRACE_MS = 5000
export const RUN_TIMEOUT_MS = 10000
export const STDERR_TAIL_CHARS = 2000
const GROUP_POLL_MS = 50
const STDOUT_FAILED = "Reading an engine's output"
const EXIT_FAILED = 'Handling an engine that stopped'
// These would make an engine bill an API key or another endpoint instead of its own login.
export const STRIPPED_ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'OPENAI_API_KEY',
  'KOTHAR_TOKEN',
] as const

const liveGroups = new Set<number>()
// Engines run detached in their own process group, so nothing else stops them when the core dies.
process.on('exit', () => {
  for (const pgid of liveGroups) signal(pgid, 'SIGKILL')
})

// A process's stdout, stderr and exit listeners run in the child's stream events, where a throw would be an uncaught
// exception and end the core. Each is guarded: a throw is reported (stream-errors.ts) and the other listeners still run.
// adapters/jsonl.ts catches per line first; this is the backstop for anything else.
function guarded<A extends unknown[]>(what: string, listener: (...args: A) => void) {
  return (...args: A) => {
    try {
      listener(...args)
    } catch (error) {
      reportStreamError(what, error)
    }
  }
}

function signal(pgid: number, name: NodeJS.Signals | 0) {
  try {
    process.kill(-pgid, name)
    return true
  } catch {
    return false
  }
}

// Shells, Node and ptys write these devices; none of them is a file on disk.
const DEVICE_RULES = [
  '(literal "/dev/null")',
  '(literal "/dev/zero")',
  '(literal "/dev/tty")',
  '(literal "/dev/dtracehelper")',
  '(literal "/dev/stdout")',
  '(literal "/dev/stderr")',
  '(regex #"^/dev/fd/")',
  '(literal "/dev/ptmx")',
  '(regex #"^/dev/ttys")',
]

// No sandboxed process may put up a macOS authorization dialog. The one users hit: a process (an agent's own Chrome
// started without --use-mock-keychain) that can't open the login keychain, as the sandbox keeps it from writing
// there, gets the Security framework's "Keychain Not Found ... Reset To Defaults" panel. The framework asks for that
// panel through authd (AuthorizationCopyRights for the login-keychain creation right), and authd has SecurityAgent
// draw it; with authd out of reach, the call fails and the process gets an error instead. "Reset To Defaults" would
// move the user's login keychain aside, so this is never a dialog an agent should cause. Keychain reads and writes go
// to securityd, not authd, so engines' own logins (Claude Code's keychain entry) keep working. The cost: anything
// needing an admin password through a dialog (osascript "with administrator privileges", AuthorizationExecute...)
// fails in a sandboxed session, which is what we want too.
export const NO_DIALOG_SERVICES = [
  'com.apple.authd',
  'com.apple.security.authhost',
  'com.apple.SecurityAgent',
  'com.apple.security.agent',
  'com.apple.security.agent.login',
] as const
export const NO_DIALOG_RULES = `(deny mach-lookup ${NO_DIALOG_SERVICES.map((name) => `(global-name "${name}")`).join(' ')})`

// The sandbox matches real paths (/tmp is /private/tmp), and a writable path may not exist yet.
export function realPath(path: string): string {
  // Checked first, as a thrown error costs far more than the check, and the Linux plan resolves dozens of missing paths.
  if (existsSync(path)) {
    try {
      return realpathSync(path)
    } catch {}
  }
  const parent = dirname(path)
  return parent === path ? path : join(realPath(parent), basename(path))
}

// BSD mktemp and Cocoa tools use the per-user temp folder whatever TMPDIR says; allowing it exposes others' temp files.
const USER_TEMP_WRITABLE = true
// When getconf can't say (it failed, hung, or gave anything but a folder's path), the sandbox leaves the folder out: a
// stricter one, in which only those tools' temp files fail. It's asked again a minute later, not at every start, as each
// start would wait for a getconf that hangs.
const USER_TEMP_RETRY_MS = 60_000

/** Looks up the per-user temp folder and remembers it, or undefined while it can't be told. */
export function userTempLookup(ask = () => quickCommand('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR']), now = () => performance.now()) {
  let found: string | undefined
  let failedAt: number | undefined
  return () => {
    if (found !== undefined || (failedAt !== undefined && now() - failedAt < USER_TEMP_RETRY_MS)) return found
    try {
      const answer = ask().trim()
      // An empty answer would resolve to the folder Kothar runs in, and "/" is everything.
      if (/^\/[^/]/.test(answer)) return (found = answer)
    } catch {}
    failedAt = now()
    return undefined
  }
}
const userTemp = userTempLookup()

// zsh puts here-documents at TMPPREFIX, not TMPDIR; the caches keep tools off the user's shared ones.
const tempEnv = (tmpDir: string): Record<string, string> => ({
  TMPDIR: tmpDir,
  TMPPREFIX: join(tmpDir, 'zsh'),
  XDG_CACHE_HOME: join(tmpDir, 'cache'),
  npm_config_cache: join(tmpDir, 'cache', 'npm'),
  PIP_CACHE_DIR: join(tmpDir, 'cache', 'pip'),
  GOCACHE: join(tmpDir, 'cache', 'go-build'),
  GOMODCACHE: join(tmpDir, 'cache', 'go-extension'),
})

// How Linux sandboxes, where it can: bwrap's path, the home and runtime folders it plans around, and the sockets of
// programs outside it keeps out of reach (bwrap.ts).
export type LinuxSandbox = { bwrap: string; home: string; runtimeDir?: string; gap?: (text: string) => void } & ShieldOptions

export function sandboxed(command: string, args: string[], sandbox: Sandbox, platform: NodeJS.Platform, linux?: LinuxSandbox) {
  // Read once, for whichever platform: each planner must be given it.
  const kept = keptPaths()
  if (platform === 'linux' && linux) return linuxSandboxed(command, args, sandbox, kept, linux)
  if (platform === 'darwin') return macSandboxed(command, args, sandbox, kept)
  throw new Error(`Kothar can't sandbox engines on ${platform} yet, so it won't start one that should be sandboxed`)
}

function macSandboxed(command: string, args: string[], sandbox: Sandbox, secrets: Kept[]) {
  const { tmpDir } = sandbox
  if (tmpDir) mkdirSync(tmpDir, { recursive: true })
  const shared = tmpDir && USER_TEMP_WRITABLE ? userTemp() : undefined
  const temp = tmpDir ? [tmpDir, ...(shared ? [shared] : [])] : []
  const writable = [...sandbox.writable, ...temp, ...(sandbox.own ? [sandbox.own] : [])]
  // Paths go in as parameters, so no path can break out of the profile's quoting.
  const filters = (paths: string[], key: string) => ({
    rules: paths.map((path, i) => `(${path.endsWith('*') ? 'prefix' : 'subpath'} (param "${key}${i}"))`).join(' '),
    params: paths.flatMap((path, i) => ['-D', `${key}${i}=${realPath(path.replace(/\*$/, ''))}`]),
  })
  const allowed = filters(writable, 'W')
  const kept = filters(sandbox.readOnly ?? [], 'R')
  const hidden = {
    rules: secrets.map((_, i) => `(deny file-read* (subpath (param "H${i}")))`).join(''),
    params: secrets.flatMap(({ path }, i) => ['-D', `H${i}=${realPath(path)}`]),
  }
  // The session's own key folder, inside one kept from every sandbox: given back to this one alone, after the denials.
  // Resolving its real path looks at the folder it's in too (Codex does so with CODEX_HOME as it starts), so that one's
  // metadata is given back as well; its listing and the other sessions' folders stay denied.
  const ownPath = sandbox.own && realPath(sandbox.own)
  const own = ownPath
    ? {
        rule: `(allow file-read-metadata (literal (param "OP")))(allow file-read* (subpath (param "O")))`,
        params: ['-D', `OP=${dirname(ownPath)}`, '-D', `O=${ownPath}`],
      }
    : { rule: '', params: [] }
  // The last matching rule wins, so read-only paths come after the writable ones.
  const profile =
    `(version 1)(allow default)(deny file-write* (subpath "/"))` +
    `(allow file-write* ${DEVICE_RULES.join(' ')} ${allowed.rules})` +
    (kept.rules ? `(deny file-write* ${kept.rules})` : '') +
    hidden.rules +
    own.rule +
    NO_DIALOG_RULES
  const params = [...allowed.params, ...kept.params, ...hidden.params, ...own.params]
  const env = tmpDir ? tempEnv(tmpDir) : {}
  return { command: '/usr/bin/sandbox-exec', args: ['-p', profile, ...params, command, ...args], env }
}

function linuxSandboxed(command: string, args: string[], sandbox: Sandbox, kept: Kept[], linux: LinuxSandbox) {
  const { tmpDir } = sandbox
  if (tmpDir) mkdirSync(tmpDir, { recursive: true })
  const { bwrap: _, gap: __, ...options } = linux
  const plan = bwrapPlan(command, args, sandbox, { ...options, realPath, kept })
  for (const gap of plan.gaps) linux.gap?.(gap)
  return { command: linux.bwrap, args: plan.args, env: tmpDir ? tempEnv(tmpDir) : {} }
}

// A sandboxed command: what runs instead, with its arguments and environment.
type Jailed = ReturnType<typeof sandboxed>

/**
 * Whether Linux can sandbox here, looked up once when first asked: bwrap found and able to make a sandbox. Says why not
 * once, on the console, so a server's log shows that commands run unsandboxed only with Allow all, and hands why short
 * to whyNot, for the user (bwrap.ts NO_BWRAP_HINT).
 */
export function linuxSandboxOf(env: Record<string, string | undefined>, home: string, uid: number | undefined, user: string, whyNot?: (hint: string) => void) {
  const bwrap = findBwrap(env)
  const works = bwrapWorks(bwrap)
  if (!works.ok) {
    console.warn(`Kothar can't sandbox agents on this system: ${works.why}. Sends are refused unless a chat uses Allow all.`)
    whyNot?.(works.hint)
    return undefined
  }
  const said = new Set<string>()
  const gap = (text: string) => {
    if (said.has(text)) return
    said.add(text)
    console.warn(`Kothar's Linux sandbox: ${text}.`)
  }
  const runtimeDir = env.XDG_RUNTIME_DIR || (uid !== undefined ? `/run/user/${uid}` : undefined)
  return { bwrap: bwrap!, home, gap, ...(runtimeDir && { runtimeDir }), ...socketShields(env, home, uid, user), installed: onPath(env) }
}

function engineEnv(extra: Record<string, string> = {}) {
  const env: Record<string, string | undefined> = { ...process.env }
  for (const key of STRIPPED_ENV_KEYS) delete env[key]
  return { ...env, ...extra }
}

// The computer sleeping through a run. A run's timer counts only the time the computer is awake (macOS's monotonic
// clock stops in sleep), so a timeout after the lid closes lands minutes or hours of wall time later, on a call that
// never had the chance to finish. Two signs, so either clock behaviour is caught: wall time ran ahead of the awake
// clock, or a heartbeat came far later than it was due (the process was frozen in between).
export const SLEEP_GAP_MS = 30_000
const SLEEP_BEAT_MS = 5_000

export type SleepClock = {
  wall(): number
  awake(): number
  // Calls beat every ms until the returned stop is called.
  every(beat: () => void, ms: number): () => void
}

const realSleepClock: SleepClock = {
  wall: () => Date.now(),
  awake: () => performance.now(),
  every(beat, ms) {
    const timer = setInterval(beat, ms)
    timer.unref()
    return () => clearInterval(timer)
  },
}

/** Watches for sleep from now until stop(): slept() says whether the computer slept meanwhile, awakeMs() how long it was
 * awake. */
export function watchSleep(clock: SleepClock = realSleepClock) {
  const wallStart = clock.wall()
  const awakeStart = clock.awake()
  let lastBeat = wallStart
  let slept = false
  const beat = () => {
    const wall = clock.wall()
    if (wall - lastBeat > SLEEP_GAP_MS) slept = true
    lastBeat = wall
  }
  const stop = clock.every(beat, SLEEP_BEAT_MS)
  return {
    slept() {
      beat()
      if (clock.wall() - wallStart - (clock.awake() - awakeStart) > SLEEP_GAP_MS) slept = true
      return slept
    },
    awakeMs: () => clock.awake() - awakeStart,
    stop,
  }
}

// Why a model call failed, when Kothar can tell (CompletionErrorKind): it slept, or it ran out its time awake.
/** Runs call, and if it rejects, marks the error with its kind: 'slept' when the computer slept during it, 'timeout'
 * when it was awake for its whole timeoutMs. Other errors pass as they are. */
export async function watchedCall<T>(call: () => Promise<T>, timeoutMs: number, clock?: SleepClock): Promise<T> {
  const watch = watchSleep(clock)
  try {
    return await call()
  } catch (error) {
    const kind = watch.slept() ? 'slept' : watch.awakeMs() >= timeoutMs ? 'timeout' : undefined
    if (!kind) throw error
    throw Object.assign(error instanceof Error ? error : new Error(String(error)), { kind })
  } finally {
    watch.stop()
  }
}

/**
 * Why a command couldn't start, in plain words: an engine uninstalled or moved since Kothar last looked reads "Kothar
 * couldn't find claude…", not Node's "spawn claude ENOENT". Other errors keep Node's message.
 */
export function spawnFailure(error: NodeJS.ErrnoException, command: string): string {
  if (error.code === 'ENOENT') return missingCommand(command)
  if (error.code === 'EACCES') return `Kothar doesn't have permission to run ${command}.`
  return error.message
}

export const missingCommand = (command: string) =>
  `Kothar couldn't find ${command}. It may have been uninstalled or moved: install it again, then try once more.`

// sandbox-exec's words when the command it should run isn't there (macOS: "sandbox-exec: execvp() of 'claude' failed:
// No such file or directory"), as the same plain sentence; anything else as it was.
export function sandboxedFailure(stderr: string): string {
  return stderr.replace(/sandbox-exec: execvp\(\) of '([^']+)' failed: No such file or directory/, (_, command: string) => missingCommand(command))
}

export function createLocalMachine({
  killGraceMs = KILL_GRACE_MS,
  runTimeoutMs = RUN_TIMEOUT_MS,
  platform = process.platform,
  sleepClock = realSleepClock,
  // Linux only: how it sandboxes, or undefined where it can't. Looked up on first use unless given (tests pass null).
  linux,
}: {
  killGraceMs?: number
  runTimeoutMs?: number
  platform?: NodeJS.Platform
  sleepClock?: SleepClock
  linux?: LinuxSandbox | null | ((whyNot?: (hint: string) => void) => LinuxSandbox | undefined)
} = {}) {
  let linuxSandbox: LinuxSandbox | undefined | null = typeof linux === 'function' ? null : (linux ?? null)
  let looked = typeof linux !== 'function' && linux !== undefined
  let whyNoSandbox: string | undefined
  const linuxOf = () => {
    if (platform !== 'linux') return undefined
    if (!looked) {
      looked = true
      const whyNot = (hint: string) => void (whyNoSandbox = hint)
      linuxSandbox = typeof linux === 'function' ? linux(whyNot) : linuxSandboxOf(process.env, homedir(), process.getuid?.(), userInfo().username, whyNot)
    }
    return linuxSandbox ?? undefined
  }
  const running = new Set<{ kill(): void; settled: Promise<void> }>()

  function spawnProcess(command: string, args: string[], options: SpawnOptions): EngineProcess {
    const plan = () => (options.sandbox ? sandboxed(command, args, options.sandbox, platform, linuxOf()) : undefined)
    const jailed = plan()
    if (!jailed || jailed.command !== linuxOf()?.bwrap) return spawnOnce(command, args, options, jailed)
    return startedAgainIfGone(command, args, options, jailed, plan)
  }

  // bwrap stops before the engine runs when a path it mounts over is gone by then: a covered socket that went away
  // since the plan (.NET's come and go with every process). Exactly that failure is planned again and started once
  // more, with the input sent so far; nothing else is retried. pid is the first start's until a second one is made.
  function startedAgainIfGone(command: string, args: string[], options: SpawnOptions, jailed: Jailed, plan: () => Jailed | undefined): EngineProcess {
    let proc = spawnOnce(command, args, options, jailed)
    // The input, kept until the engine is known to run (its first output), to send again.
    let sent: string[] | undefined = []
    let stdinClosed = false
    let killed = false
    let retried = false
    const stdoutListeners: ((chunk: string) => void)[] = []
    const exitListeners: ((code: number | null, stderrTail: string) => void)[] = []
    const wire = (current: EngineProcess, planned: Jailed) => {
      current.onStdout((chunk) => {
        sent = undefined
        for (const listener of stdoutListeners) listener(chunk)
      })
      current.onExit((code, stderr) => {
        const gone = /^bwrap: Can't create file at (.+): [^:\n]+$/.exec(stderr.trim())?.[1]
        const covered = planned.args.some((arg, i) => arg === gone && planned.args[i - 1] === '/dev/null')
        const again = !retried && !killed && sent && code === 1 && covered ? plan() : undefined
        if (!again) return exitListeners.forEach((listener) => listener(code, stderr))
        retried = true
        proc = spawnOnce(command, args, options, again)
        wire(proc, again)
        for (const data of sent!) proc.write(data)
        if (stdinClosed) proc.closeStdin()
      })
    }
    wire(proc, jailed)
    return {
      get pid() {
        return proc.pid
      },
      write: (data) => {
        sent?.push(data)
        proc.write(data)
      },
      closeStdin: () => {
        stdinClosed = true
        proc.closeStdin()
      },
      kill: (why) => {
        killed = true
        proc.kill(why)
      },
      onStdout: (listener) => stdoutListeners.push(guarded(STDOUT_FAILED, listener)),
      onExit: (listener) => exitListeners.push(guarded(EXIT_FAILED, listener)),
    }
  }

  function spawnOnce(command: string, args: string[], options: SpawnOptions, jailed: Jailed | undefined): EngineProcess {
    const child = spawn(jailed ? jailed.command : command, jailed ? jailed.args : args, {
      cwd: options.cwd,
      env: engineEnv({ ...jailed?.env, ...options.env }),
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    })
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    const exitListeners: ((code: number | null, stderrTail: string) => void)[] = []
    const pgid = child.pid
    let stderrTail = ''
    const addStderr = (text: string) => (stderrTail = (stderrTail + text).slice(-STDERR_TAIL_CHARS))
    let exited = false
    let stoppedFor: string | undefined
    let forceKill: NodeJS.Timeout | undefined
    let groupPoll: NodeJS.Timeout | undefined
    let done = false
    let settle = () => {}
    const tracked = { kill, settled: new Promise<void>((resolve) => (settle = resolve)) }
    const finish = () => {
      done = true
      clearTimeout(forceKill)
      clearInterval(groupPoll)
      if (pgid !== undefined) liveGroups.delete(pgid)
      running.delete(tracked)
      settle()
    }
    const groupAlive = () => pgid !== undefined && signal(pgid, 0)
    const exit = (code: number | null) => {
      if (exited) return
      exited = true
      // Stopped for a reason of Kothar's own, that's what is told, and never as a success, however the process took it.
      for (const listener of exitListeners) listener(stoppedFor ? null : code, stoppedFor ?? stderrTail)
      if (!groupAlive()) return finish()
      groupPoll = setInterval(() => groupAlive() || finish(), GROUP_POLL_MS)
    }
    function kill(why?: string) {
      if (pgid === undefined || done || forceKill) return
      stoppedFor = why
      signal(pgid, 'SIGTERM')
      // Runs even after the engine exits: a tool it started may still ignore SIGTERM.
      forceKill = setTimeout(() => signal(pgid, 'SIGKILL'), killGraceMs)
    }
    if (pgid !== undefined) liveGroups.add(pgid)
    running.add(tracked)
    child.stderr.on('data', guarded("Reading an engine's errors", addStderr))
    // A missing command or a dead stdin emits 'error'; unhandled, it would crash the core.
    child.on('error', (error) => {
      addStderr(spawnFailure(error, command))
      exit(null)
    })
    child.stdin.on('error', () => {})
    child.on('close', (code) => {
      // Run through sandbox-exec, a missing command is sandbox-exec's own line on stderr instead.
      if (jailed && code !== 0) stderrTail = sandboxedFailure(stderrTail)
      exit(code)
    })

    return {
      ...(pgid !== undefined && { pid: pgid }),
      write: (data) => {
        if (child.stdin.writable) child.stdin.write(data)
      },
      closeStdin: () => child.stdin.end(),
      kill,
      onStdout: (listener) => child.stdout.on('data', guarded(STDOUT_FAILED, listener)),
      onExit: (listener) => exitListeners.push(guarded(EXIT_FAILED, listener)),
    }
  }

  function run(command: string, args: string[], options: Parameters<Machine['run']>[2]) {
    const timeoutMs = options.timeoutMs ?? runTimeoutMs
    return new Promise<{ code: number | null; stdout: string; stderr: string; slept?: true }>((resolve) => {
      const child = spawnProcess(command, args, options)
      let stdout = ''
      let timedOut = false
      let tooMuch = false
      let slept = false
      const watch = watchSleep(sleepClock)
      const timeout = setTimeout(() => {
        timedOut = true
        slept = watch.slept()
        child.kill()
      }, timeoutMs)
      child.onStdout((chunk) => {
        if (tooMuch) return
        if (stdout.length + chunk.length > MAX_OUTPUT_CHARS) {
          // Nothing is handed over rather than a part, which a caller could take for the whole answer.
          tooMuch = true
          stdout = ''
          return child.kill(tooMuchOutput(command))
        }
        stdout += chunk
        options.onStdout?.(chunk)
      })
      options.signal?.addEventListener('abort', () => child.kill(), { once: true })
      child.onExit((code, stderr) => {
        clearTimeout(timeout)
        watch.stop()
        if (tooMuch) return resolve({ code: null, stdout, stderr: tooMuchOutput(command) })
        if (!timedOut) return resolve({ code, stdout, stderr })
        const why = `${command} timed out after ${timeoutMs}ms${slept ? ' while the computer slept' : ''}`
        resolve({ code: null, stdout, stderr: `${stderr}${why}`, ...(slept && { slept: true as const }) })
      })
      if (options.input) child.write(options.input)
      child.closeStdin()
    })
  }

  async function stopAll() {
    const stopping = [...running]
    for (const proc of stopping) proc.kill()
    await Promise.all(stopping.map((proc) => proc.settled))
  }

  return {
    get canSandbox() {
      return platform === 'darwin' || linuxOf() !== undefined
    },
    get whyNoSandbox() {
      return linuxOf() === undefined ? whyNoSandbox : undefined
    },
    spawn: spawnProcess,
    run,
    stopAll,
  } satisfies Machine
}

export const localMachine = createLocalMachine()

/** The same machine, said to have no one at a browser on it (Machine.headless). */
export function headlessMachine(machine: Machine): Machine {
  return {
    get canSandbox() {
      return machine.canSandbox
    },
    get whyNoSandbox() {
      return machine.whyNoSandbox
    },
    headless: true,
    spawn: (command, args, options) => machine.spawn(command, args, options),
    run: (command, args, options) => machine.run(command, args, options),
    stopAll: () => machine.stopAll(),
  }
}
