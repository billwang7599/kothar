// The core's side of an extension that runs behind the protocol (docs/extension-protocol.md): an Extension the rest of
// the core uses exactly as it uses one it imported, whose hooks are calls over a connection to a runner
// (@kothar/extension-api/runner), and which answers the runner's host calls with the extension's real, guarded host.
// Step 2 of docs/plans/out-of-process-extensions.md: the runner is in this process, over an in-memory pipe, and only
// when KOTHAR_EXTENSION_RPC=1 (off by default, so nothing changes otherwise). Step 4 swaps the pipe for a process.
//
// What it does, as decided for step 2:
// - Starts the runner on the first call that needs it, and holds calls until the hello is answered.
// - Sends onStart each time it starts the runner, and onStop before stopping it after 60 s with nothing to do (not for a
//   manifest with background: true). The core's own onStart and onStop (launch, the user's switch) start and stop it.
// - Checks every host call against the grant (PermissionDenied) before running it on the real host.
// - Writes that return nothing arrive as notifications; one that fails is reported through host.error as a retrying
//   error, so it shows only in Debug mode unless it needs the user.
// - Keeps the runner's snapshot (chats, global instructions, home) fresh before each call into it.
// - A synchronous hook the runner can't answer at once gets its last answer for the same arguments (undefined at
//   first) and is asked again in the background; whenAnswered lets the session-start path wait for those, with a
//   timeout.

import type { Extension, ExtensionHost, ExtensionManifest, ExtensionUse, ExtensionValues } from '@kothar/extension-api'
import {
  type Described,
  EXTENSION_METHODS,
  EXTENSION_USE_IDS,
  type HelloResult,
  HOST_METHODS,
  hostWireMethods,
  ONE_WAY_HOST_METHODS,
  PROTOCOL_METHODS,
  PROTOCOL_VERSION,
  ProtocolError,
  RPC_ERRORS,
  type RpcParams,
  type Snapshot,
  SNAPSHOT_USES,
  validateHello,
  validateParams,
} from '@kothar/extension-api/protocol'
import { type LineTransport, memoryPipe, type Peer, rpcPeer } from '@kothar/extension-api/rpc'
import { describeExtension, ITEM_KEYS, serveExtension } from '@kothar/extension-api/runner'
import { asksBeyond } from './extension-asks.ts'

// How long a started extension may sit with nothing to do before it's stopped.
export const EXTENSION_IDLE_MS = 60_000
// The longest whenAnswered waits by default, for the session-start path.
const SESSION_HOOK_TIMEOUT_MS = 2_000
// Synchronous answers kept per extension for hooks a runner can't answer at once; the oldest goes first.
const MAX_KEPT_ANSWERS = 500

// Whether community extensions run behind the protocol. Off unless KOTHAR_EXTENSION_RPC=1.
// Only startup asks (main.ts); the loader and the core are told.
export const extensionsOverRpc = (env: Record<string, string | undefined>) => env.KOTHAR_EXTENSION_RPC === '1'

// The hooks an extension that starts, updates and stops without a restart may have (step 3 of the plan): what draws
// panels, settings views and cards, runs commands and tools, and sets itself up, plus its own start and stop steps.
// Not the ones that hear every turn, event or session (events, readChats, permissions, transforms), shape what a
// session is given (instructions, mcpServers, memory), or run as Kothar loads (migrateSettings).
const SWAPPABLE_USES: ReadonlySet<string> = new Set(['panels', 'commands', 'tools', 'settings', 'setup'])
const SWAPPABLE_HOOKS: ReadonlySet<string> = new Set(['extension.onStart', 'extension.onStop'])
const LOAD_TIME_HOOKS: ReadonlySet<string> = new Set(['extension.migrateSettings'])

// The wire methods of every hook a described extension has.
export function hooksOf(described: Described<Extension>): string[] {
  const found = new Set<string>()
  const walk = (value: unknown, path: string) => {
    if (value === true && path in EXTENSION_METHODS) found.add(path)
    else if (Array.isArray(value)) value.forEach((one) => walk(one, path))
    else if (isPlainObject(value)) for (const [key, inner] of Object.entries(value)) walk(inner, `${path}.${key}`)
  }
  walk(described, 'extension')
  return [...found]
}

// Why an extension can't start, update or stop without a restart, or undefined when it can: it only adds panels,
// commands, tools and settings, doesn't run in the background, and declares no chats of its own.
export function swapBlocker(described: Described<Extension>, manifest: { background?: boolean }): string | undefined {
  if (manifest.background === true) return 'it runs in the background'
  return processBlocker(described)
}

// Why an extension can't run in a process of its own yet (step 4), or undefined when it can: the same hooks as
// swapBlocker, whose answers can come a moment later (a panel draws again when its answer lands), but one that runs in
// the background may too. The rest (hooks on every turn, event or session) stay in Kothar's process until step 7.
export function processBlocker(described: Described<Extension>): string | undefined {
  const chats = (described as { chats?: unknown[] }).chats
  if (Array.isArray(chats) && chats.length) return 'it has chats of its own'
  for (const hook of hooksOf(described)) {
    if (SWAPPABLE_HOOKS.has(hook)) continue
    const entry = (EXTENSION_METHODS as Record<string, { use: string }>)[hook]!
    if (LOAD_TIME_HOOKS.has(hook) || !SWAPPABLE_USES.has(entry.use)) return `it has ${hook.slice('extension.'.length)}`
  }
  return undefined
}

// A started runner: the core's end of its connection, run to start it once the core listens, and stop to end it. pid:
// its process, when it has one of its own (extension-process.ts).
export type Launch = { transport: LineTransport; run(): void; stop(): void; readonly pid?: number | undefined }

// How long stopping waits for an extension's stop step and its shutdown answer before ending it anyway.
const STOP_GRACE_MS = 2_000
const within = (promise: Promise<unknown>, ms = STOP_GRACE_MS) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

// Crashes in this window, this many times, stop the restarts: the next call fails with why, until the user turns the
// extension off and on (or Kothar starts again).
export const CRASH_LIMIT = 3
const CRASH_WINDOW_MS = 60_000

export type RpcExtensionOptions = {
  // The manifest the user approved. The hello must match its id and version and ask for nothing beyond it.
  manifest: Pick<ExtensionManifest, 'id' | 'version' | 'uses' | 'background'>
  // Whether the grant covers a use: the manifest's uses (with the old memory → chatFiles rule).
  allows(use: ExtensionUse): boolean
  // The extension as data, until a hello says otherwise: what the core lists without starting it.
  described: Described<Extension>
  // Starts a runner, or throws why it mustn't start.
  launch(): Launch
  // host.storage.dir: <garage>/extensions/<id>.
  storageDir: string
  idleMs?: number
  // The words for a host call refused for want of a use (call: the host member, such as 'run'); the in-process
  // guard's, so the user reads the same either way.
  refusal?(call: string, use: ExtensionUse): string
}

type Held = { method: string; params: RpcParams; onProgress?: (value: unknown) => void; resolve(value: unknown): void; reject(error: unknown): void }
type HookEntryLike = { params: readonly string[]; returns: 'sync' | 'async' | 'either'; item: string | null; local?: readonly string[] }

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date)

const CONNECTIONS = new WeakMap<Extension, RpcConnection>()

// The connection behind an extension made by rpcExtension, if it is one.
export const connectionOf = (extension: Extension): RpcConnection | undefined => CONNECTIONS.get(extension)

// Resolves once every synchronous hook the extension's runner couldn't answer at once has its answer, or after timeoutMs:
// the session-start path awaits it before reading toolsFor, instructions and the like. At once for an extension that
// isn't behind the protocol.
export const whenAnswered = (extension: Extension, timeoutMs = SESSION_HOOK_TIMEOUT_MS, firstsOnly = false): Promise<void> =>
  connectionOf(extension)?.whenAnswered(timeoutMs, firstsOnly) ?? Promise.resolve()

export type RpcConnection = ReturnType<typeof connect>

// An Extension whose hooks run in a runner over the protocol.
export function rpcExtension(options: RpcExtensionOptions): Extension {
  const connection = connect(options)
  const extension = connection.extension
  CONNECTIONS.set(extension, connection)
  return extension
}

// Step 2's runner: the extension's own default export, served over an in-memory pipe in this process.
export function inProcessExtension(
  extension: Extension,
  manifest: ExtensionManifest,
  options: { allows(use: ExtensionUse): boolean; storageDir: string; idleMs?: number; refusal?(call: string, use: ExtensionUse): string },
): Extension {
  return rpcExtension({
    manifest,
    allows: options.allows,
    ...(options.refusal && { refusal: options.refusal }),
    described: describeExtension(extension),
    storageDir: options.storageDir,
    ...(options.idleMs !== undefined && { idleMs: options.idleMs }),
    launch() {
      const [core, runner] = memoryPipe()
      let served: { close(): void } | undefined
      return {
        transport: core,
        run: () => {
          served = serveExtension(extension, {
            manifest: { id: manifest.id, version: manifest.version, api: 1, uses: manifest.uses, ...(manifest.background === true && { background: true }) },
            transport: runner,
            runtime: { name: 'node', version: process.versions.node },
          })
        },
        stop: () => served?.close(),
      }
    },
  })
}

function connect(options: RpcExtensionOptions) {
  const idleMs = options.idleMs ?? EXTENSION_IDLE_MS
  let described = options.described
  let state: 'stopped' | 'starting' | 'running' | 'stopping' = 'stopped'
  let launch: Launch | undefined
  let peer: Peer | undefined
  let background = false
  // Set when the hello was answered and the work that follows it hasn't run yet.
  let helloAccepted = false
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  // Set while a window shows one of its panels: it isn't stopped for idling then (keepAwake).
  let shown = false
  // The extension's host, from the last context the core passed: what host calls run on.
  let host: ExtensionHost | undefined
  let values: ExtensionValues = {}
  const held: Held[] = []
  const sent: Snapshot = {}
  // Spawned processes, by handle.
  const processes = new Map<string, { stop(): void }>()
  let nextProcess = 1
  // Synchronous hooks' last answers, and the requests asking again.
  const kept = new Map<string, unknown>()
  const refreshing = new Set<Promise<unknown>>()
  // The ones asking for something that had no answer yet: the session-start path waits only for these.
  const firsts = new Set<Promise<unknown>>()
  // When it stopped without being asked to, lately; and, once that's too often, why it isn't started again.
  let crashes: number[] = []
  let broken: string | undefined
  // Why the last start was refused (options.launch threw), until one isn't.
  let refused: unknown

  // ---------------------------------------------------------------------------------------------------------------
  // Host calls from the runner

  const name = () => (described as { name?: string }).name ?? options.manifest.id
  const wire = hostWireMethods()

  const refuse = (method: string, use: ExtensionUse) =>
    new ProtocolError(
      RPC_ERRORS.PermissionDenied,
      options.refusal?.(method.split('.')[1]!, use) ??
        `${name()} needs an update: it calls ${method} without asking to. Update it in Settings (${method} needs "${use}" in its manifest's uses)`,
      { method, use },
    )

  const check = (method: string, params: RpcParams) => {
    if (method === PROTOCOL_METHODS.processStop || method === PROTOCOL_METHODS.useCall) {
      const use = wire.get(method)
      if (use && !options.allows(use)) throw refuse(method, use)
      return
    }
    // provide travels as { name, methods }: the API's function names, not the API.
    if (method !== 'host.provide') validateParams({ jsonrpc: '2.0', method, params })
    const use = wire.get(method)
    if (use === undefined) throw new ProtocolError(RPC_ERRORS.MethodNotFound, `No such method: ${method}`)
    if (use && !options.allows(use)) throw refuse(method, use)
  }

  const hostOrFail = () => {
    if (!host) throw new ProtocolError(RPC_ERRORS.InternalError, `${name()} called the host before Kothar gave it one`)
    return host
  }

  // Arguments in order, without trailing ones left out, so the host sees the call the extension made.
  const argsOf = (names: readonly string[], params: RpcParams) => {
    const args = names.map((one) => params[one])
    while (args.length && args.at(-1) === undefined) args.pop()
    return args
  }

  const runHost = (method: string, params: RpcParams, progress: (value: unknown) => void): unknown => {
    check(method, params)
    const real = hostOrFail()
    if (method === PROTOCOL_METHODS.processStop) {
      processes.get(String(params.process))?.stop()
      processes.delete(String(params.process))
      return null
    }
    if (method === PROTOCOL_METHODS.useCall) {
      const api = real.use(String(params.name)) as Record<string, unknown> | undefined
      const fn = api?.[String(params.method)]
      if (typeof fn !== 'function') throw new ProtocolError(RPC_ERRORS.MethodNotFound, `${String(params.name)} has no ${String(params.method)}`)
      return fn.apply(api, Array.isArray(params.args) ? params.args : [])
    }
    const [, member, sub] = method.split('.') as [string, keyof ExtensionHost, string | undefined]
    const entry = HOST_METHODS[member]
    if (entry.kind === 'words') {
      const words = real.time as unknown as Record<string, (...args: unknown[]) => unknown>
      return words[sub!]!(...argsOf(entry.methods[sub as keyof typeof entry.methods], params))
    }
    if (entry.kind === 'storage') {
      if (entry.scope === 'every') return real.everyChatStorage().map(({ chatId, storage }) => ({ chatId, dir: storage.dir }))
      const storage = entry.scope === 'own' ? real.storage : real.chatStorage(String(params.chatId))
      if (sub === 'dir') return storage.dir
      const fn = storage[sub as 'read'] as (...args: unknown[]) => unknown
      return fn(...argsOf(entry.methods[sub as keyof typeof entry.methods], params))
    }
    if (entry.kind === 'value') throw new ProtocolError(RPC_ERRORS.MethodNotFound, `No such method: ${method}`)
    if (member === 'now') return real.now().toISOString()
    if (member === 'provide') {
      const provider = String(params.name)
      const api: Record<string, unknown> = {}
      for (const one of (params.methods as string[]) ?? []) {
        api[one] = (...args: unknown[]) => call(PROTOCOL_METHODS.providedCall, { name: provider, method: one, args })
      }
      return real.provide(provider, api)
    }
    if (member === 'use') {
      const api = real.use(String(params.name)) as Record<string, unknown> | undefined
      return api ? { methods: Object.keys(api).filter((key) => typeof api[key] === 'function') } : null
    }
    if (member === 'spawn') {
      return real.spawn(...(argsOf(entry.params, params) as Parameters<ExtensionHost['spawn']>)).then((proc) => {
        const handle = `p${nextProcess++}`
        processes.set(handle, proc)
        proc.onOutput((chunk) => peer?.notify(PROTOCOL_METHODS.processOutput, { process: handle, chunk }))
        proc.onExit((code, stderrTail) => {
          processes.delete(handle)
          peer?.notify(PROTOCOL_METHODS.processExit, { process: handle, code, stderrTail })
        })
        return { process: handle }
      })
    }
    if (member === 'run') {
      const [command, args, runOptions] = argsOf(entry.params, params) as Parameters<ExtensionHost['run']>
      const onStdout = params.stdout ? (chunk: string) => progress(chunk) : undefined
      return real.run(command, args, onStdout ? { ...runOptions, onStdout } : runOptions)
    }
    const fn = real[member] as (...args: unknown[]) => unknown
    return fn.apply(real, argsOf(entry.params, params))
  }

  // A write the runner didn't wait for: one that fails is reported as a background error that retries on its own, so
  // it shows only in Debug mode, unless it reads as needing the user.
  const runOneWay = (method: string, params: RpcParams) => {
    try {
      const result = runHost(method, params, () => {})
      if (result instanceof Promise) result.catch(reportFailed(method))
    } catch (error) {
      reportFailed(method)(error)
    }
    pushSnapshot(true)
  }
  const reportFailed = (method: string) => (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    try {
      host?.error(`${message} (${method})`, { retrying: true })
    } catch {
      console.error(`${name()}: ${method} failed: ${message}`)
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The hello

  const answerHello = (params: RpcParams): HelloResult => {
    const hello = validateHello(params)
    const { manifest } = options
    if (hello.manifest.id !== manifest.id || hello.manifest.version !== manifest.version) {
      throw new ProtocolError(RPC_ERRORS.PermissionDenied, `${name()} isn't the version that was turned on (${hello.manifest.version}, not ${manifest.version})`)
    }
    const more = asksBeyond(hello.manifest, manifest)
    if (more.added.length || more.background) {
      const words = [...more.added, ...(more.background ? ['running in the background'] : [])]
      throw new ProtocolError(RPC_ERRORS.PermissionDenied, `${name()} asks for more than it was turned on with (${words.join(', ')}): turn it on again`, {
        uses: more.added,
      })
    }
    described = hello.extension
    background = hello.manifest.background === true
    helloAccepted = true
    // Runs after this answer is sent: the answer must reach the runner before anything else does.
    queueMicrotask(afterHello)
    const home = options.allows('files') ? homeOf() : undefined
    return {
      protocol: PROTOCOL_VERSION,
      // What the core lets it do: its uses, plus chatFiles for an older manifest that lists memory (allowedBy).
      granted: EXTENSION_USE_IDS.filter((use) => options.allows(use)),
      values,
      storageDir: options.storageDir,
      ...(home !== undefined && { home }),
      now: nowOf().toISOString(),
      debug: false,
    }
  }

  // The core's clock, as the extension's host tells it.
  const nowOf = () => {
    try {
      return host?.now() ?? new Date()
    } catch {
      return new Date()
    }
  }

  const homeOf = () => {
    try {
      return host?.home
    } catch {
      return undefined
    }
  }

  const hasHook = (hook: string) => (described as Record<string, unknown>)[hook] === true

  const afterHello = () => {
    if (!helloAccepted) return
    helloAccepted = false
    state = 'running'
    pushSnapshot()
    // An extension woken on demand gets its start step each time.
    if (hasHook('onStart')) void send('extension.onStart', { context: { values } }).catch(reportFailed('onStart'))
    for (const call of held.splice(0)) send(call.method, call.params, call.onProgress).then(call.resolve, call.reject)
    settled()
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Starting and stopping

  const start = () => {
    clearIdle()
    let own: Launch
    try {
      own = options.launch()
    } catch (error) {
      // It mustn't start: what waits, and each call until it may, hears why (callNow).
      state = 'stopped'
      refused = error
      for (const call of held.splice(0)) call.reject(error)
      return
    }
    refused = undefined
    state = 'starting'
    launch = own
    peer = rpcPeer(
      own.transport,
      {
        onRequest: (method, params, request) => {
          if (method === PROTOCOL_METHODS.hello) {
            try {
              return answerHello(params)
            } catch (error) {
              // Refused: the answer goes first, then the connection closes and anything held fails.
              console.error(`${name()}: ${error instanceof Error ? error.message : String(error)}`)
              queueMicrotask(() => own.transport.close())
              throw error
            }
          }
          if (state !== 'running' && !helloAccepted) throw new ProtocolError(RPC_ERRORS.NotReady, 'Not ready')
          const result = runHost(method, params, request.progress)
          if (method === 'host.createChat') pushSnapshot(true)
          return result
        },
        onQuiet: () => settled(),
        onNotification: (method, params) => {
          if (method.startsWith('host.') && method.slice(5) in ONE_WAY_HOST_METHODS) runOneWay(method, params)
        },
        onBadLine: (error) => console.error(`${name()}: ${error.message}`),
        onClose: () => {
          if (launch !== own) return
          // Closed without a shutdown: a crash. Calls in flight were failed by the peer; the next call starts it again,
          // unless it has crashed CRASH_LIMIT times in CRASH_WINDOW_MS.
          clearIdle()
          state = 'stopped'
          peer = undefined
          launch = undefined
          own.stop()
          for (const proc of processes.values()) proc.stop()
          processes.clear()
          const at = Date.now()
          crashes = [...crashes.filter((one) => at - one < CRASH_WINDOW_MS), at]
          if (crashes.length >= CRASH_LIMIT) {
            broken = `${name()} keeps stopping unexpectedly, so Kothar stopped starting it. Turn it off and on in Settings to try again`
            console.error(broken)
          }
          for (const call of held.splice(0)) call.reject(new Error(`${name()} stopped before it could answer`))
        },
      },
      { prefix: 'c' },
    )
    own.run()
    // A synchronous transport has answered the hello already.
    afterHello()
  }

  const stop = async (why: 'idle' | 'off') => {
    clearIdle()
    // Still starting (Kothar quits, or it's turned off, before its hello): it just ends, and what waited fails.
    if (state === 'starting' && launch && why === 'off') {
      const ended = launch
      launch = undefined
      peer = undefined
      state = 'stopped'
      ended.stop()
      for (const call of held.splice(0)) call.reject(new Error(`${name()} was stopped before it could answer`))
      return
    }
    if (state !== 'running' || !peer) return
    state = 'stopping'
    const own = peer
    // An extension stopped for idling gets its stop step, as one turned off does. Neither waits past STOP_GRACE_MS:
    // one that doesn't answer is ended anyway.
    if (why === 'idle' && hasHook('onStop')) await within(own.request('extension.onStop', { context: { values } }).catch(reportFailed('onStop')))
    await within(own.request(PROTOCOL_METHODS.shutdown).catch(() => {}))
    const ended = launch
    launch = undefined
    peer = undefined
    state = 'stopped'
    own.close()
    ended?.stop()
    for (const proc of processes.values()) proc.stop()
    processes.clear()
    // Calls that came while it was stopping start it again.
    if (held.length) start()
  }

  const clearIdle = () => {
    if (idleTimer !== undefined) clearTimeout(idleTimer)
    idleTimer = undefined
  }

  // Arms the idle timer once nothing is in flight either way and nothing is held.
  const settled = () => {
    clearIdle()
    if (state !== 'running' || background || shown || held.length || (peer?.busy ?? 0) > 0) return
    idleTimer = setTimeout(() => void stop('idle'), idleMs)
    ;(idleTimer as { unref?: () => void }).unref?.()
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Calls into the runner

  // Checked at most once per turn of the event loop (a panel draw calls many hooks at once), and again after the
  // extension's own writes, so what it just did shows in what it reads next.
  let snapshotChecked = false
  const later = typeof setImmediate === 'function' ? (fn: () => void) => void setImmediate(fn) : queueMicrotask
  const pushSnapshot = (force = false) => {
    if (!peer || !host || (snapshotChecked && !force)) return
    snapshotChecked = true
    later(() => (snapshotChecked = false))
    const changed: Snapshot = {}
    let any = false
    for (const [field, use] of Object.entries(SNAPSHOT_USES) as [keyof Snapshot, ExtensionUse][]) {
      if (!options.allows(use)) continue
      let value: unknown
      try {
        value = field === 'home' ? host.home : field === 'chats' ? host.chats() : host.globalInstructions()
      } catch {
        continue
      }
      if (value === undefined || JSON.stringify(value) === JSON.stringify(sent[field])) continue
      ;(changed as Record<string, unknown>)[field] = value
      ;(sent as Record<string, unknown>)[field] = value
      any = true
    }
    if (any) peer.notify(PROTOCOL_METHODS.snapshot, changed as RpcParams)
  }

  // A request to a running runner, after bringing its snapshot up to date.
  const send = (method: string, params: RpcParams, onProgress?: (value: unknown) => void) => {
    pushSnapshot()
    return peer!.request(method, params, onProgress ? { onProgress } : {})
  }

  const ensureStarted = () => {
    if (state === 'stopped') start()
  }

  // A call that may be answered at once: the answer, or a promise of it.
  const callNow = (method: string, params: RpcParams, onProgress?: (value: unknown) => void): { now: true; value: unknown } | { now: false; promise: Promise<unknown> } => {
    if (broken && state === 'stopped') {
      const promise = Promise.reject(new Error(broken))
      promise.catch(() => {})
      return { now: false, promise }
    }
    clearIdle()
    ensureStarted()
    if (state === 'stopped' && refused !== undefined) {
      const promise = Promise.reject(refused)
      promise.catch(() => {})
      return { now: false, promise }
    }
    if (state !== 'running' || !peer) {
      const promise = new Promise((resolve, reject) => held.push({ method, params, ...(onProgress && { onProgress }), resolve, reject }))
      return { now: false, promise }
    }
    if (onProgress) return { now: false, promise: send(method, params, onProgress) }
    pushSnapshot()
    const answer = peer.requestSync(method, params)
    if (answer.answered) return { now: true, value: answer.result }
    return { now: false, promise: answer.promise }
  }

  const call = (method: string, params: RpcParams, onProgress?: (value: unknown) => void): Promise<unknown> => {
    const answer = callNow(method, params, onProgress)
    return answer.now ? Promise.resolve(answer.value) : answer.promise
  }

  // A synchronous hook: its answer at once if the runner gives one; else the last answer for the same arguments while
  // it's asked again in the background (the panels draw again when it comes and differs).
  const callSync = (method: string, params: RpcParams): unknown => {
    const answer = callNow(method, params)
    if (answer.now) return answer.value
    const { context: _context, call: _call, ...rest } = params
    const key = `${method} ${JSON.stringify(rest)}`
    const first = !kept.has(key)
    const tracked = answer.promise.then(
      (value) => {
        const before = kept.get(key)
        kept.delete(key)
        kept.set(key, value)
        if (kept.size > MAX_KEPT_ANSWERS) kept.delete(kept.keys().next().value!)
        if (JSON.stringify(before) !== JSON.stringify(value)) host?.refresh()
      },
      () => {},
    )
    refreshing.add(tracked)
    if (first) firsts.add(tracked)
    void tracked.finally(() => {
      refreshing.delete(tracked)
      firsts.delete(tracked)
    })
    return kept.get(key)
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The Extension the core sees

  const hookFn = (method: string, item: unknown) => {
    const entry = (EXTENSION_METHODS as Record<string, HookEntryLike>)[method]!
    return (...args: unknown[]) => {
      const params: RpcParams = item !== undefined ? { item } : {}
      let onProgress: ((value: unknown) => void) | undefined
      entry.params.forEach((one, i) => {
        const arg = args[i]
        if (entry.local?.includes(one)) {
          if (one !== 'run' && typeof arg === 'function') onProgress = arg as (value: unknown) => void
          return
        }
        if (arg === undefined) return
        if (one === 'context' || one === 'call') {
          // A tool call's signal isn't data, so it stays here: over the protocol a tool doesn't hear that it was stopped yet.
          const { host: given, signal: _signal, ...rest } = arg as { host?: ExtensionHost; values?: ExtensionValues; signal?: AbortSignal }
          if (given) host = given
          if (rest.values) values = rest.values
          params[one] = rest
          return
        }
        params[one] = arg
      })
      // The core's own start and stop: at launch, and the user's switch.
      if (method === 'extension.onStart') {
        // Turned on again: a fresh try after crashing.
        broken = undefined
        crashes = []
        if (state === 'stopped') {
          start()
          return Promise.resolve()
        }
        return undefined
      }
      if (method === 'extension.onStop') {
        if (state !== 'running') return undefined
        return call(method, params).finally(() => stop('off'))
      }
      // A tool's run is typed unknown, which may be a promise, and the core awaits it: it's 'either', not 'sync'.
      const returns = method === 'extension.tools.run' ? 'either' : entry.returns
      if (returns === 'sync') return callSync(method, params)
      const answer = callNow(method, params, onProgress)
      if (returns === 'either' && answer.now) return answer.value
      return answer.now ? Promise.resolve(answer.value) : answer.promise
    }
  }

  // The described extension as an Extension: data as it is, every true at a hook's path a function that calls it.
  const build = (value: unknown, path: string, item: unknown): unknown => {
    if (value === true && path in EXTENSION_METHODS) return hookFn(path, item)
    if (Array.isArray(value)) {
      const key = path.split('.').length === 2 ? ITEM_KEYS.get(path.split('.')[1]!) : undefined
      return value.map((one) => build(one, path, key && isPlainObject(one) ? one[key] : item))
    }
    if (isPlainObject(value)) {
      const out: Record<string, unknown> = {}
      for (const [key, inner] of Object.entries(value)) out[key] = build(inner, `${path}.${key}`, item)
      return out
    }
    return value
  }

  const extension = build(described, 'extension', undefined) as Extension

  return {
    extension,
    get state() {
      return state
    },
    // firstsOnly: only the hooks asked for something that had no answer yet, so a slow extension costs a wait once,
    // not on every call (the session-start path).
    whenAnswered(timeoutMs: number, firstsOnly = false): Promise<void> {
      const waiting = firstsOnly ? firsts : refreshing
      if (!waiting.size) return Promise.resolve()
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<void>((resolve) => (timer = setTimeout(resolve, timeoutMs)))
      return Promise.race([Promise.all([...waiting]).then(() => {}), timeout]).finally(() => clearTimeout(timer))
    },
    // Whether it's waiting out its idle time, to be stopped at the end of it (never with background: true).
    get idling(): boolean {
      return idleTimer !== undefined
    },
    // Its process, while it has one of its own.
    get pid(): number | undefined {
      return launch?.pid
    },
    // Why it isn't started again after crashing, if so.
    get broken() {
      return broken
    },
    // What the extension is, as data: from its hello once it has started.
    get described() {
      return described
    },
    // Whether a window shows one of its panels: while it does, it isn't stopped for idling; once none does, its idle
    // time starts again from then. Starts nothing: opening the panel draws it, and that starts it.
    keepAwake(on: boolean) {
      if (shown === on) return
      shown = on
      if (on) clearIdle()
      else settled()
    },
    get keptAwake(): boolean {
      return shown
    },
    // Stops the runner now, as after idling.
    stopIdle: () => stop('idle'),
    // Stops the runner now without its stop step: for code being replaced or dropped, whose stop step the core has
    // already sent (or never started).
    close: () => stop('off'),
  }
}
