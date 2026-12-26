// SSH, for a server without Tailscale: pairing runs `kothar server pair --issue --json --name-stdin` there (PAIR_COMMAND)
// through the user's own ssh, with this Mac's name as one JSON line on stdin, and the tunnel (`ssh -N -L 127.0.0.1:<free port>:127.0.0.1:<server port>`) carries the window's traffic. ssh is
// the user's, with their keys, agent and ~/.ssh/config; Kothar adds only what it must:
//
// - The host was checked by sshHost (servers.ts) and comes after `--`, so ssh can only read it as the destination.
//   Spawned with an argument list, never a shell on this Mac. ssh joins what follows the host with spaces and the
//   server's login shell parses it, so the remote command is one fixed string (PAIR_COMMAND) with nothing typed in it:
//   the Mac's name goes on stdin, never in an argument. Nothing secret is ever in argv: the token comes back on stdout.
// - BatchMode=yes: ssh never asks for a password, a passphrase or an unknown host key, so nothing hangs waiting for a
//   prompt no one sees. Host key checking stays as the user has it (never turned off): an unknown or changed key ends
//   in a plain message telling them to check it in Terminal. For v1, keys and ssh-agent only.
// - Only the child Kothar started is ever stopped, by its handle. So the user's ~/.ssh/config may not turn it into
//   something else: no connection sharing (ControlMaster=no, ControlPath=none: else the forward can live in a master
//   ssh Kothar didn't start, which stopping the child leaves open), no going into the background
//   (ForkAfterAuthentication=no), no RemoteCommand in place of ours, and never the agent or X11 forwarded (-a -x).
//   Checked with `ssh -G` (OpenSSH 9.6): the user's LocalForward, RemoteForward and DynamicForward still apply (and
//   ClearAllForwardings would drop Kothar's -L too), so a forward of theirs that fails ends in a plain message.
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { hostname } from 'node:os'
import { ComputerError, type ComputerErrorKind } from './computer-errors.ts'
import { cleanPort, isDeviceId, isToken, sshHost, type SshAddress } from './servers.ts'

export type SshRunner = {
  /** The ssh program (default ssh on PATH), and anything before its own arguments (tests run a fake with node). */
  path?: string
  prefix?: string[]
  env?: NodeJS.ProcessEnv
  spawn?: typeof nodeSpawn
}

const PAIR_TIMEOUT_MS = 30_000
const MAX_OUT = 64 * 1024
const MAX_ERR = 16 * 1024
// What Kothar asks of ssh every time: no prompts, a bound on how long a dead host is waited for, and the child stays
// the one process Kothar started (see the top of this file). Each is in every OpenSSH a supported macOS (13+, 9.0)
// ships: ControlMaster and ControlPath=none since 4.2, RemoteCommand since 7.6 (and =none since 7.7, as scp passes
// it), -a and -x always.
const BASE_OPTIONS = [
  '-a',
  '-x',
  '-o', 'BatchMode=yes',
  '-o', 'ConnectTimeout=15',
  '-o', 'ControlMaster=no',
  '-o', 'ControlPath=none',
  '-o', 'RemoteCommand=none',
]
// ForkAfterAuthentication came in OpenSSH 8.7 (2021); an older ssh (one from Homebrew or MacPorts on PATH, say) stops
// at an option it doesn't know. It can't read that option from a config file either, so without it nothing can fork
// such an ssh into the background, and it's simply left out: see olderSsh.
const NO_FORK = ['-o', 'ForkAfterAuthentication=no']

export type SshArgsOptions = { /** false for an ssh older than 8.7. */ noFork?: boolean }

function destination(address: SshAddress) {
  return { host: sshHost(address.host), port: cleanPort(address.port, 22), remotePort: cleanPort(address.remotePort, 4317) }
}

/**
 * -p only for a port other than ssh's own 22: the Add form's port is optional and saved as 22 when left empty, and an
 * explicit -p would override a `Port` the user's ~/.ssh/config gives that host, so it'd dial the wrong port.
 */
const portArgs = (port: number) => (port === 22 ? [] : ['-p', String(port)])

function options({ noFork = true }: SshArgsOptions) {
  return noFork ? [...BASE_OPTIONS, ...NO_FORK] : BASE_OPTIONS
}

/**
 * What the server's login shell runs to pair: the kothar the install script put in ~/.local/bin (a login over ssh may
 * not have it on PATH), else whatever kothar is on PATH. One argument, so ssh sends it as it is.
 */
export const PAIR_COMMAND =
  `sh -c 'k="$HOME/.local/bin/kothar"; [ -x "$k" ] || k=kothar; exec "$k" server pair --issue --json --name-stdin'`

export function pairArgs(address: SshAddress, extra: SshArgsOptions = {}) {
  const { host, port } = destination(address)
  return ['-T', ...options(extra), ...portArgs(port), '--', host, PAIR_COMMAND]
}

// The server keeps names to 100 characters and takes at most 1 KB on stdin.
const NAME_MAX = 100
const STDIN_MAX = 1024

/** This Mac's name as the server lists it (`kothar server devices`). */
export function macName() {
  return hostname().replace(/\.local$/, '')
}

/** The JSON line sent on stdin: {"name":"…"} and a newline, never over 1 KB. */
export function nameLine(device: string) {
  // eslint-disable-next-line no-control-regex
  let name = [...device.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()].slice(0, NAME_MAX).join('')
  while (Buffer.byteLength(JSON.stringify({ name })) + 1 > STDIN_MAX) name = [...name].slice(0, -1).join('')
  return `${JSON.stringify({ name: name || 'Mac' })}\n`
}

export function tunnelArgs(address: SshAddress, localPort: number, extra: SshArgsOptions = {}) {
  const { host, port, remotePort } = destination(address)
  const local = cleanPort(localPort, 0)
  return [
    '-N',
    '-T',
    ...options(extra),
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=3',
    '-L',
    `127.0.0.1:${local}:127.0.0.1:${remotePort}`,
    ...portArgs(port),
    '--',
    host,
  ]
}

/** What ssh's stderr (or exit) means, as a kind; the text itself never leaves this file. */
export function sshFailure(stderr: string, code: number | null): ComputerErrorKind {
  // kothar server pair's own sentences (exit 1): no core running there, or one running as the desktop app.
  if (code !== 255 && /isn't running on this computer/i.test(stderr)) return 'server-stopped'
  if (code !== 255 && /isn't running as a server/i.test(stderr)) return 'not-a-server'
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|host key for .* has changed/i.test(stderr)) return 'host-key-changed'
  if (/Host key verification failed|No .*host key is known|authenticity of host/i.test(stderr)) return 'host-key-unknown'
  if (/Permission denied|Too many authentication failures|no more authentication methods/i.test(stderr)) return 'ssh-auth'
  if (/Could not resolve hostname|Name or service not known|nodename nor servname/i.test(stderr)) return 'host-not-found'
  if (/cannot listen to port|Address already in use|forwarding failed|Could not request local forwarding/i.test(stderr)) return 'forward-failed'
  if (/Connection refused|timed out|No route to host|Network is unreachable|Connection closed|Connection reset|Broken pipe/i.test(stderr))
    return 'unreachable'
  if (code === 127 || /command not found|No such file or directory/i.test(stderr)) return 'kothar-missing'
  return 'unreachable'
}

/** ssh stopped at ForkAfterAuthentication: it's older than 8.7, and gets the same arguments without it. */
const olderSsh = (stderr: string) => /Bad configuration option: forkafterauthentication/i.test(stderr)
// The runners whose ssh is older than 8.7, found the first time it says so; the rest of the run leaves it out.
const DEFAULT_RUNNER: SshRunner = {}
const older = new WeakSet<SshRunner>()
const argsFor = (runner: SshRunner): SshArgsOptions => ({ noFork: !older.has(runner) })

// A user who has to act (check a key, add a key) gets a message and no retries; the rest are retried.
const NEEDS_THE_USER = new Set<string>(['host-key-changed', 'host-key-unknown', 'ssh-auth', 'ssh-missing', 'server-newer', 'server-older'])

function run(runner: SshRunner, args: string[], stdin: 'ignore' | 'pipe' = 'ignore') {
  const spawn = runner.spawn ?? nodeSpawn
  return spawn(runner.path ?? 'ssh', [...(runner.prefix ?? []), ...args], {
    stdio: [stdin, 'pipe', 'pipe'],
    env: runner.env ?? process.env,
    windowsHide: true,
  })
}

function collect(child: ChildProcess, limit: number, stream: 'stdout' | 'stderr') {
  let text = ''
  child[stream]?.setEncoding('utf8')
  child[stream]?.on('data', (chunk: string) => {
    if (text.length < limit) text += chunk.slice(0, limit - text.length)
  })
  return () => text
}

/** Pairs over SSH: the server's Kothar issues this device a token, through the user's own SSH login. */
export async function pairOverSsh(
  address: SshAddress,
  name: string,
  runner: SshRunner = DEFAULT_RUNNER,
  device = macName(),
): Promise<{ token: string; deviceId: string }> {
  const args = pairArgs(address, argsFor(runner))
  const child = run(runner, args, 'pipe')
  // A server that exits before reading stdin closes the pipe: that's its exit code's story, not an error here.
  child.stdin?.on('error', () => {})
  child.stdin?.end(nameLine(device))
  const stdout = collect(child, MAX_OUT, 'stdout')
  const stderr = collect(child, MAX_ERR, 'stderr')
  const timer = setTimeout(() => child.kill('SIGKILL'), PAIR_TIMEOUT_MS)
  const code = await new Promise<number | null | 'missing'>((resolve) => {
    child.once('error', (error: NodeJS.ErrnoException) => resolve(error.code === 'ENOENT' ? 'missing' : null))
    child.once('close', (exit) => resolve(exit))
  }).finally(() => clearTimeout(timer))
  if (code === 'missing') throw new ComputerError('ssh-missing', name, 'ssh')
  if (code === 0) {
    const last = stdout().trim().split('\n').at(-1) ?? ''
    try {
      const reply = JSON.parse(last) as { token?: unknown; deviceId?: unknown }
      if (isToken(reply.token) && isDeviceId(reply.deviceId)) return { token: reply.token, deviceId: reply.deviceId }
    } catch {}
    throw new ComputerError('pair-failed', name, 'ssh')
  }
  if (code === 255 && olderSsh(stderr()) && !older.has(runner)) {
    older.add(runner)
    return pairOverSsh(address, name, runner, device)
  }
  const kind = sshFailure(stderr(), code)
  // ssh itself exits 255; anything else is the remote command's own exit (kothar there failed or isn't installed).
  if (code === 127) throw new ComputerError('kothar-missing', name, 'ssh')
  if (code !== 255 && (kind === 'unreachable' || kind === 'kothar-missing')) throw new ComputerError('pair-failed', name, 'ssh')
  throw new ComputerError(kind === 'forward-failed' ? 'unreachable' : kind, name, 'ssh')
}

/** A port on 127.0.0.1 that's free right now (ssh may still lose it to another program: then it's tried again). */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })
}

export type TunnelState =
  | { state: 'connecting' }
  | { state: 'ready'; port: number }
  | { state: 'reconnecting'; error: ComputerErrorKind }
  | { state: 'failed'; error: ComputerErrorKind }
  | { state: 'stopped' }

export type TunnelOptions = {
  address: SshAddress
  runner?: SshRunner
  /** Whether a Kothar server answers through the tunnel's port; throws a ComputerError for a wrong protocol. */
  probe: (port: number) => Promise<boolean>
  onState: (state: TunnelState) => void
  freePort?: () => Promise<number>
  /** Waits; the tunnel's only timer. Tests pass one that returns at once. */
  wait?: (ms: number, signal: AbortSignal) => Promise<void>
  /** How long a started ssh may take before the server answers through it. */
  readyWithinMs?: number
}

const QUICK_PORT_TRIES = 2
const BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000]
const PROBE_MS = [50, 100, 200, 400, 500]

const realWait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true },
    )
  })

/**
 * Keeps an SSH tunnel to the server up: starts ssh, waits until Kothar answers through it, and after a drop (or the
 * Mac waking with the link dead) starts it again with backoff. Problems the user must fix stop it with a message.
 */
export function sshTunnel(options: TunnelOptions) {
  const wait = options.wait ?? realWait
  const pickPort = options.freePort ?? freePort
  const readyWithin = options.readyWithinMs ?? 30_000
  let stopped = false
  let child: ChildProcess | undefined
  let exited: Promise<void> = Promise.resolve()
  let current: TunnelState = { state: 'connecting' }
  // Aborted to cut a wait short: wake() after sleep, or stop(). Every abort is followed by a new one (cutShort), so
  // the waits after it still wait: an aborted signal would make each later wait return at once, and the probe loop
  // would spin without a pause until ssh came up or 30 s passed.
  let nap = new AbortController()
  const cutShort = () => {
    const cut = nap
    nap = new AbortController()
    cut.abort()
  }
  // wake() asked for a new try now rather than after the backoff.
  let hurry = false
  let wasReady = false

  const set = (state: TunnelState) => {
    if (stopped && state.state !== 'stopped') return
    current = state
    options.onState(state)
  }
  const kill = (target: ChildProcess | undefined) => {
    if (!target || target.exitCode !== null || target.signalCode !== null) return
    target.kill('SIGTERM')
    // ssh ends on SIGTERM; if it somehow doesn't, it isn't left behind.
    setTimeout(() => target.exitCode === null && target.signalCode === null && target.kill('SIGKILL'), 3_000).unref()
  }

  const runner = options.runner ?? DEFAULT_RUNNER

  async function once(): Promise<ComputerErrorKind | 'older-ssh' | undefined> {
    const port = await pickPort()
    const started = run(runner, tunnelArgs(options.address, port, argsFor(runner)))
    child = started
    const stderr = collect(started, MAX_ERR, 'stderr')
    let missing = false
    let done = false
    let exitCode: number | null = null
    exited = new Promise<void>((resolve) => {
      started.once('error', (error: NodeJS.ErrnoException) => {
        missing = error.code === 'ENOENT'
        done = true
        resolve()
      })
      started.once('close', (code) => {
        exitCode = code
        done = true
        resolve()
      })
    })
    if (stopped) kill(started)
    // Until Kothar answers through it, or ssh gives up, or it takes too long.
    const deadline = Date.now() + readyWithin
    let ready = false
    for (let i = 0; !done && !stopped && Date.now() < deadline; i++) {
      try {
        ready = await options.probe(port)
      } catch (error) {
        kill(started)
        await exited
        return error instanceof ComputerError ? error.kind : 'unreachable'
      }
      if (ready) break
      await Promise.race([wait(PROBE_MS[Math.min(i, PROBE_MS.length - 1)]!, nap.signal), exited])
    }
    if (ready && !done && !stopped) {
      wasReady = true
      set({ state: 'ready', port })
      await exited
    } else kill(started)
    await exited
    if (stopped) return undefined
    if (missing) return 'ssh-missing'
    if (!ready && olderSsh(stderr()) && !older.has(runner)) {
      older.add(runner)
      return 'older-ssh'
    }
    return ready ? 'unreachable' : sshFailure(stderr(), exitCode)
  }

  async function loop() {
    let attempt = 0
    // A forward that failed: another program may have taken the free port first, so a new port is tried at once, but
    // only twice. A forward of the user's own (a LocalForward in ~/.ssh/config for this host, held by another ssh)
    // fails every time, and without a limit Kothar would log in again and again; after these it backs off as for any
    // drop, with a message saying so.
    let quickPortTries = 0
    while (!stopped) {
      wasReady = false
      const failure = await once()
      if (stopped || !failure) break
      if (failure === 'older-ssh') continue // the same again without ForkAfterAuthentication, at once
      if (wasReady) quickPortTries = 0
      if (failure === 'forward-failed' && quickPortTries < QUICK_PORT_TRIES) {
        quickPortTries++
        continue
      }
      if (NEEDS_THE_USER.has(failure)) return set({ state: 'failed', error: failure })
      if (wasReady) attempt = 0
      set({ state: 'reconnecting', error: failure })
      if (hurry) {
        hurry = false
        continue
      }
      await wait(BACKOFF_MS[Math.min(attempt++, BACKOFF_MS.length - 1)]!, nap.signal)
      if (hurry) {
        hurry = false
        attempt = 0
      }
    }
  }

  set({ state: 'connecting' })
  const running = loop()

  return {
    state: () => current,
    /** The tunnel's local port while it's up. */
    port: () => (current.state === 'ready' ? current.port : undefined),
    /** After the Mac wakes: a tunnel that no longer answers starts again now, and a backoff wait ends early. */
    async wake() {
      if (stopped) return
      if (current.state === 'ready') {
        const alive = await options.probe(current.port).catch(() => false)
        if (alive) return
        hurry = true
        kill(child)
      } else {
        hurry = true
        cutShort()
      }
    },
    /** Stops ssh (only the child this tunnel started) and waits until it has exited. */
    async stop() {
      stopped = true
      nap.abort()
      kill(child)
      await exited
      await running
      set({ state: 'stopped' })
    },
    /** For process exit: signals the child without waiting. */
    stopNow() {
      stopped = true
      nap.abort()
      if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    },
  }
}
