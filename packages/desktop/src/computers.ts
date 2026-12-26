// Computers, put together for the window (main.ts, preload's window.kothar.servers): the saved list (servers.ts),
// pairing (pairing.ts over https, ssh.ts over SSH), and, while the window shows a server, the broker (broker.ts) and
// for an SSH server its tunnel.
//
// How the window reaches a server: it never leaves its own page (this Mac's core's UI address). Switching reloads that
// page as `<ui>/?computer=<id>#token=<broker token>&core=<broker socket URL>`; the UI takes the core address from
// `core` (as it takes the token from `token`) and keeps both in sessionStorage, so a reload stays on that computer.
// Back to This Mac loads the core's own open URL, `<ui>/#token=<core token>` with no `core`. A whole page load per
// switch means nothing of one computer's state survives into another's.
//
// This Mac with no server ever added: no broker, no ssh, no reads; one existsSync at start.
import { join } from 'node:path'
import { startBroker, type Broker, type BrokerTarget } from './broker.ts'
import { ComputerError, errorInfo, type ComputerErrorInfo, type ComputerErrorKind } from './computer-errors.ts'
import { answers, pairOverHttps } from './pairing.ts'
import { cleanName, cleanPort, DEFAULT_SERVER_PORT, serverStore, SERVERS_FILE, sshHost, type Computer, type SavedComputer } from './servers.ts'
import { pairOverSsh, sshTunnel, type SshRunner, type TunnelState } from './ssh.ts'

export type Connection = 'here' | 'connecting' | 'connected' | 'reconnecting' | 'failed'
/** What the window sees: never a token. */
export type ServersState = { computers: Computer[]; current: string | null; connection: Connection; error?: ComputerErrorInfo }

export type AddInput =
  | { kind: 'tailscale'; address: string; code: string; name?: string }
  | { kind: 'ssh'; host: string; port?: number | string; remotePort?: number | string; name?: string }

export type Result<T> = ({ ok: true } & T) | { ok: false; error: ComputerErrorInfo }

export type ComputersOptions = {
  /** The desktop's own folder (Electron's userData), where servers.json lives. */
  dir: string
  /** The window's origin: this Mac's core's UI address. */
  windowOrigin: string
  /** This Mac's core, for what the window draws with this Mac's own (fonts). */
  local: BrokerTarget
  /** The URL that opens the window on This Mac (the core's open URL, with its token). */
  localUrl: string
  /** This Mac's name, sent when pairing so the server's device list says which Mac. */
  device: string
  /** Loads the window at a URL on its own origin. */
  open: (url: string) => void
  onChange: (state: ServersState) => void
  ssh?: SshRunner
  fetch?: typeof fetch
  log?: (line: string) => void
  /** Tests pass one that fails. */
  startBroker?: typeof startBroker
}

type Live = { id: string; tunnel?: ReturnType<typeof sshTunnel> }

const fail = (error: unknown, name?: string, via?: 'tailscale' | 'ssh'): { ok: false; error: ComputerErrorInfo } => ({
  ok: false,
  error: errorInfo(error, name, via),
})
const shortHost = (host: string) => host.slice(host.lastIndexOf('@') + 1)

export function createComputers(options: ComputersOptions) {
  const store = serverStore(join(options.dir, SERVERS_FILE), { log: options.log })
  const fetcher = options.fetch ?? fetch
  let broker: Broker | undefined
  let starting: Promise<Broker> | undefined
  let live: Live | undefined
  let connection: Connection = 'here'
  // Switches run one at a time, in the order asked: two quick connects, a connect and a remove, or This Mac asked while
  // a server's broker is still starting would otherwise each pass stopLive() and overwrite `live`, leaving an ssh
  // tunnel nobody stops or a closed broker in use. The last one asked wins: a switch overtaken by a newer one before it
  // starts is skipped, and one overtaken while it runs doesn't load the window (the newer one does, and stops what the
  // older one started). close() waits for the switch running, then ends everything.
  let queue: Promise<unknown> = Promise.resolve()
  let asked = 0
  let closed = false
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const run = queue.then(work)
    queue = run.catch(() => {})
    return run
  }
  let error: ComputerErrorInfo | undefined

  const state = (): ServersState => ({
    computers: store.saved() ? store.list() : [],
    current: live?.id ?? null,
    connection,
    ...(error && { error }),
  })
  const changed = () => options.onChange(state())
  const setConnection = (next: Connection, problem?: ComputerErrorInfo) => {
    if (next === connection && problem?.kind === error?.kind) return
    connection = next
    error = problem
    changed()
  }

  const saved = (id: string | null | undefined): SavedComputer | undefined => (id ? store.secret(id) : undefined)
  /**
   * Which computer to open on next launch. Only a hint: if servers.json can't be written (a full disk), it's logged
   * and the switch goes on, so the user is never stuck on a server, nor left with a tunnel the window isn't on.
   */
  const remember = (id: string | null) => {
    if (id === null && !store.saved()) return
    try {
      store.setCurrent(id)
    } catch (problem) {
      options.log?.(`couldn’t save the last computer shown: ${problem instanceof Error ? problem.message : 'unknown'}`)
    }
  }
  const via = (computer: SavedComputer) => computer.kind

  /** Where the broker sends the window now, for the computer it shows. */
  const target = (): BrokerTarget | undefined => {
    const computer = saved(live?.id)
    if (!computer) return undefined
    if (computer.kind === 'tailscale') return { base: computer.origin, origin: computer.origin, token: computer.token }
    const port = live?.tunnel?.port()
    if (port === undefined) return undefined
    // Through the tunnel, the server's core sees the window as a page of its own loopback address.
    return { base: `http://127.0.0.1:${port}`, origin: `http://127.0.0.1:${computer.ssh.remotePort}`, token: computer.token }
  }

  const launchBroker = options.startBroker ?? startBroker
  const ensureBroker = () =>
    (starting ??= launchBroker({
      windowOrigin: options.windowOrigin,
      local: options.local,
      target,
      onRemoteReady: () => setConnection('connected'),
      onRemoteClose: (code) => {
        const computer = saved(live?.id)
        if (code === 4401 && computer) setConnection('failed', new ComputerError('signed-out', computer.name, via(computer)).info())
      },
      // The link went quiet: an SSH tunnel is checked now, and started again if it no longer answers.
      onRemoteStale: () => void live?.tunnel?.wake(),
      onRemoteFailed: () => {
        const computer = saved(live?.id)
        // A tunnel's own state says more (and a failure the user must fix stays shown).
        if (!computer || connection === 'failed' || live?.tunnel) return
        setConnection('reconnecting', new ComputerError('unreachable', computer.name, 'tailscale').info())
      },
    }).then(
      (started) => (broker = started),
      (problem: unknown) => {
        // A start that failed isn't kept: the next connect tries again.
        starting = undefined
        throw problem
      },
    ))

  const onTunnel = (id: string, computer: SavedComputer) => (tunnel: TunnelState) => {
    if (live?.id !== id) return
    const problem = (kind: ComputerErrorKind) => new ComputerError(kind, computer.name, 'ssh').info()
    if (tunnel.state === 'ready') setConnection(connection === 'connected' ? 'connected' : 'connecting')
    else if (tunnel.state === 'reconnecting') setConnection('reconnecting', problem(tunnel.error))
    else if (tunnel.state === 'failed') setConnection('failed', problem(tunnel.error))
  }

  async function stopLive() {
    const was = live
    live = undefined
    await was?.tunnel?.stop()
  }

  /** Starts showing a computer (or This Mac): the broker and tunnel, then the URL the window should load. */
  async function begin(id: string | null): Promise<string> {
    await stopLive()
    const computer = saved(id)
    if (!computer) {
      remember(null)
      const closing = broker
      broker = undefined
      starting = undefined
      await closing?.close()
      connection = 'here'
      error = undefined
      changed()
      return options.localUrl
    }
    const started = await ensureBroker()
    // The app quit while the broker started (closeNow, which can't wait): start nothing more.
    if (closed) return options.localUrl
    live = { id: computer.id }
    connection = 'connecting'
    error = undefined
    if (computer.kind === 'ssh') {
      live.tunnel = sshTunnel({
        address: computer.ssh,
        runner: options.ssh,
        probe: (port) => answers(`http://127.0.0.1:${port}`, fetcher),
        onState: onTunnel(computer.id, computer),
      })
    }
    remember(computer.id)
    changed()
    const hash = new URLSearchParams({ token: started.token, core: started.url })
    return `${options.windowOrigin}/?computer=${encodeURIComponent(computer.id)}#${hash}`
  }

  return {
    /** The URL to open the window at: This Mac, or the computer it showed last (reading servers.json only if it exists). */
    async startUrl(): Promise<string> {
      if (!store.saved()) return options.localUrl
      const current = store.current()
      if (!current) return options.localUrl
      ++asked
      return inTurn(async () => {
        try {
          return await begin(current)
        } catch (problem) {
          options.log?.(`couldn't reopen the last computer: ${problem instanceof Error ? problem.message : 'unknown'}`)
          return begin(null)
        }
      })
    },
    state,
    list: () => ({ computers: store.saved() ? store.list() : [], current: live?.id ?? null }),
    status: () => ({ current: live?.id ?? null, connection, ...(error && { error }) }),

    async add(input: AddInput, device = options.device): Promise<Result<{ computer: Computer }>> {
      try {
        if (input?.kind === 'tailscale') {
          const paired = await pairOverHttps({ address: input.address, code: input.code, device }, fetcher)
          const name = input.name ? cleanName(input.name) : paired.name
          const computer = store.add({ kind: 'tailscale', name, origin: paired.origin, token: paired.token, deviceId: paired.deviceId })
          changed()
          return { ok: true, computer }
        }
        if (input?.kind === 'ssh') {
          const host = sshHost(input.host)
          const ssh = { host, port: cleanPort(input.port, 22), remotePort: cleanPort(input.remotePort, DEFAULT_SERVER_PORT) }
          const name = input.name ? cleanName(input.name) : shortHost(host)
          const issued = await pairOverSsh(ssh, name, options.ssh, device)
          const computer = store.add({ kind: 'ssh', name, ssh, ...issued })
          changed()
          return { ok: true, computer }
        }
        throw new ComputerError('bad-url')
      } catch (problem) {
        const name = input?.kind === 'ssh' && typeof input.host === 'string' ? shortHost(input.host) : undefined
        return fail(problem, name, input?.kind === 'ssh' ? 'ssh' : 'tailscale')
      }
    },

    rename(id: unknown, name: unknown): Result<{ computer: Computer }> {
      try {
        const computer = store.rename(id, name)
        changed()
        return { ok: true, computer }
      } catch (problem) {
        return fail(problem)
      }
    },

    /** Forgets a computer on this Mac (its token too). The one shown goes back to This Mac first. */
    async remove(id: unknown): Promise<Result<object>> {
      const name = typeof id === 'string' ? store.get(id)?.name : undefined
      if (typeof id !== 'string' || name === undefined) return fail(new ComputerError('not-found'))
      // A switch asked after this one loads the window itself.
      const seen = asked
      return inTurn(async () => {
        if (!store.get(id)) throw new ComputerError('not-found')
        if (live?.id === id) {
          const url = await begin(null)
          if (asked === seen && !closed) options.open(url)
        }
        store.remove(id)
        changed()
        return { ok: true as const }
        // Anything else that stops it (servers.json can't be saved) says so, not that the server can't be reached.
      }).catch((problem: unknown) => fail(problem instanceof ComputerError ? problem : new ComputerError('remove-failed', name)))
    },

    /** Shows a computer in the window (null: This Mac). The window reloads on it. */
    async connect(id: unknown): Promise<Result<object>> {
      if (id !== null && (typeof id !== 'string' || !store.get(id))) return fail(new ComputerError('not-found'))
      const ticket = ++asked
      return inTurn(async () => {
        // Overtaken by a newer switch, or the app is quitting: that one decides what the window shows.
        if (ticket !== asked || closed) return { ok: true as const }
        // Removed while this waited its turn.
        if (id !== null && !store.get(id)) throw new ComputerError('not-found')
        const url = await begin(id)
        if (ticket === asked && !closed) options.open(url)
        return { ok: true as const }
      }).catch(fail)
    },

    /** After the Mac wakes: an SSH tunnel whose link died starts again now. */
    wake: () => void live?.tunnel?.wake(),

    /** Ends the tunnel and the broker, after any switch running (one asked later never starts). */
    async close() {
      closed = true
      ++asked
      await queue
      await stopLive()
      const closing = broker ?? (await starting?.catch(() => undefined))
      broker = undefined
      starting = undefined
      await closing?.close()
    },
    /** For process exit: ssh is signalled without waiting, and a switch running starts nothing more. */
    closeNow: () => {
      closed = true
      live?.tunnel?.stopNow()
    },
  }
}

export type Computers = ReturnType<typeof createComputers>
