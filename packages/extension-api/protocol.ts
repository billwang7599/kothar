// The wire protocol between Kothar's core and an extension running in a process of its own: newline-delimited
// JSON-RPC 2.0 over a local socket (stdio for development). Step 1 of docs/plans/out-of-process-extensions.md: the
// messages, the method tables and a small validator. Nothing in Kothar speaks it yet; extensions still load in the
// core's process. The prose spec is docs/extension-protocol.md.
//
// This file is the protocol's single source: the method tables below are typed against ExtensionHost and Extension, so
// a host method, hook or callback added to index.ts without an entry here (or with the wrong number of arguments, or
// sync where it was async) fails typecheck. It has runtime code (the tables and the validator) but imports nothing, so
// an extension, the core and a runner in another language's port can all use it. MIT, like index.ts.

import type { Extension, ExtensionHost, ExtensionStorage, ExtensionUse, ExtensionValues, TimeWords } from './index.ts'

// The protocol's version, exchanged in the hello. It moves with the manifest's api: an extension written for api 1
// speaks protocol 1.
export const PROTOCOL_VERSION = 1

// The longest line either side accepts, in UTF-16 code units (a string's length), before parsing it. Large enough for
// a tool frame's html or a chat's log; a longer line is a ParseError and the connection carries on.
export const MAX_LINE_LENGTH = 32 * 1024 * 1024

// ---------------------------------------------------------------------------------------------------------------------
// Messages

export type RpcId = number | string

// Params are always an object of named values (never JSON-RPC's positional array), named as in the method tables.
export type RpcParams = { [name: string]: unknown }

export type RpcRequest = { jsonrpc: '2.0'; id: RpcId; method: string; params?: RpcParams }
export type RpcNotification = { jsonrpc: '2.0'; method: string; params?: RpcParams }
export type RpcError = { code: number; message: string; data?: unknown }
export type RpcSuccess = { jsonrpc: '2.0'; id: RpcId; result: unknown }
// id is null only when the request it answers couldn't be read (a ParseError, or an InvalidRequest without an id).
export type RpcFailure = { jsonrpc: '2.0'; id: RpcId | null; error: RpcError }
export type RpcResponse = RpcSuccess | RpcFailure
export type RpcMessage = RpcRequest | RpcNotification | RpcResponse

// Error codes. The first five are JSON-RPC's own; the rest are Kothar's, in the range JSON-RPC leaves for servers
// (Cancelled is LSP's RequestCancelled, so tools that know LSP read it right).
export const RPC_ERRORS = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
  // The call ran and threw: a hook's own error, or a host method's (a chat that's gone, a model call offline).
  // message is the error's message, written for the user; data: { kind } when the error carries a kind, such as a
  // CompletionErrorKind or an engine error's kind, so the other side can rethrow it labelled the same way.
  Failed: -32000,
  // The method needs a use the extension's grant doesn't include. data: { method, use }.
  PermissionDenied: -32001,
  // A call other than kothar.hello before the hello finished, or any call after kothar.shutdown.
  NotReady: -32002,
  // The hello's protocol or api isn't one this side speaks. data: { supported: number[] }.
  ProtocolMismatch: -32003,
  // The request was cancelled with $/cancelRequest before it finished.
  Cancelled: -32800,
} as const

export type RpcErrorCode = (typeof RPC_ERRORS)[keyof typeof RPC_ERRORS]

// ---------------------------------------------------------------------------------------------------------------------
// Protocol methods, outside the host and hook tables

// Extension → core, first message on the connection. The core answers with a HelloResult or an error, and nothing else
// flows until it has answered.
export type HelloParams = {
  protocol: number
  // The manifest the process was built with. The core checks it against the one the user approved: same id and
  // version, and uses no wider than approved (else PermissionDenied: the user must turn it on again).
  manifest: {
    id: string
    version: string
    api: 1
    uses: ExtensionUse[]
    // Exempt from idle shutdown: a watcher or poller that must keep running. Shown as "Runs in background".
    background?: boolean
  }
  // The extension's default export as data: every function replaced by true (Described), so the core knows its
  // settings, panels, tools and which hooks and callbacks it has without running it. The core keeps the last one it saw
  // for each installed version, to know what a stopped process should wake for.
  extension: Described<Extension>
  // What runs it, for logs and Debug mode: { name: 'node', version: '26.1.0' }.
  runtime?: { name: string; version?: string }
}

export type HelloResult = {
  protocol: number
  // The uses the core enforces on every host call from now on: the manifest's, plus chatFiles for an older manifest
  // that lists memory (which used to include it).
  granted: ExtensionUse[]
  // The extension's global settings, defaults filled in, as ExtensionContext.values.
  values: ExtensionValues
  // host.storage.dir.
  storageDir: string
  // host.home, only when 'files' is granted.
  home?: string
  // The core's clock at the hello, ISO; host.now asks again.
  now: string
  // Whether Debug mode is on (Settings → General → Advanced), so the runner can log more.
  debug: boolean
}

// Methods that belong to the protocol itself rather than the API.
export const PROTOCOL_METHODS = {
  // Extension → core request: HelloParams → HelloResult.
  hello: 'kothar.hello',
  // Core → extension request, no params, result null: finish in-flight work and answer; the core then closes the
  // connection and the process exits on its own (the core stops it after a grace if it doesn't). Not onStop: onStop
  // means the user turned the extension off, and is sent as extension.onStop first when that's the reason.
  shutdown: 'kothar.shutdown',
  // Either way, notification { id }: stop working on that request; it's answered with Cancelled (or its result, if it
  // was already done).
  cancel: '$/cancelRequest',
  // Either way, notification { id, value }: part of a request's answer before the answer itself, for the request with
  // that id: host.run's stdout chunks (with stdout: true), setup.install's report, an upgrade's progress.
  progress: '$/progress',
  // Core → extension notifications for a process from host.spawn: { process, chunk } and { process, code, stderrTail }.
  processOutput: 'host.process.output',
  processExit: 'host.process.exit',
  // Extension → core request { process }: ExtensionProcess.stop.
  processStop: 'host.process.stop',
  // Extension → core request { name, method, args }: call a method of the API another extension provides
  // (host.use(name).method(...args)). The core routes it to the provider as extension.provided.call.
  useCall: 'host.use.call',
  // Core → extension request { name, method, args }: a call into the API this extension provides.
  providedCall: 'extension.provided.call',
  // Core → extension notification, a Snapshot (only the fields that changed): what the runner answers synchronous reads
  // from. Sent after the hello and again before any call into the extension when something in it changed.
  snapshot: 'kothar.snapshot',
} as const

// What the core keeps an extension's runner up to date with, so these synchronous reads are answered without a round
// trip (decided for step 2: docs/plans/out-of-process-extensions.md). Each is sent only when its use is granted.
export type Snapshot = {
  // host.chats(), with readChats.
  chats?: unknown[]
  // host.globalInstructions(), with memory.
  globalInstructions?: string
  // host.home, with files.
  home?: string
}

// The use each snapshot field needs.
export const SNAPSHOT_USES: { readonly [K in keyof Snapshot]-?: ExtensionUse } = {
  chats: 'readChats',
  globalInstructions: 'memory',
  home: 'files',
}

// ---------------------------------------------------------------------------------------------------------------------
// Type helpers for the tables

type Fn = (...args: any[]) => any

// A name for each argument, in order: a tuple as long as the function's parameter list, optional ones included.
type NamesOf<P extends readonly unknown[]> = { readonly [I in keyof P]-?: string }
export type ParamNames<F> = F extends Fn ? NamesOf<Parameters<F>> : never

// Whether the in-process API returns at once ('sync'), always a promise ('async'), or may do either ('either'). A
// 'sync' method or hook has to be bridged over the wire (see docs/extension-protocol.md, Synchronous calls).
export type Returns<F> = F extends Fn
  ? [ReturnType<F>] extends [Promise<unknown>]
    ? 'async'
    : [Extract<ReturnType<F>, Promise<unknown>>] extends [never]
      ? 'sync'
      : 'either'
  : never

// T as data: every function replaced by true, through arrays and objects. What the hello carries of an Extension.
export type Described<T> = T extends Fn
  ? true
  : T extends readonly (infer E)[]
    ? Described<E>[]
    : T extends object
      ? { [K in keyof T]: Described<T[K]> }
      : T

// ---------------------------------------------------------------------------------------------------------------------
// Extension → core: the host

type Host = Required<ExtensionHost>

export type HostCallEntry<F> = {
  kind: 'call'
  // Wire params, named in argument order. host.send(chatId, text) is host.send { chatId, text }.
  params: ParamNames<F>
  returns: Returns<F>
  // The use the manifest must list, or null for a call any extension may make. The core's ACL.
  use: ExtensionUse | null
}

type StorageMethods = { readonly [M in Exclude<keyof ExtensionStorage, 'dir'>]: ParamNames<ExtensionStorage[M]> }
type TimeMethods = { readonly [M in keyof TimeWords]: ParamNames<TimeWords[M]> }

export type HostEntry<K extends keyof Host> = K extends 'storage' | 'chatStorage' | 'everyChatStorage'
  ? {
      // Plain files: host.storage.read { name } and so on. chatStorage's methods take chatId first
      // (host.chatStorage.read { chatId, name }) and its dir comes from host.chatStorage.dir { chatId };
      // everyChatStorage answers [{ chatId, dir }] and the runner builds each storage on chatStorage's methods.
      kind: 'storage'
      scope: K extends 'storage' ? 'own' : K extends 'chatStorage' ? 'chat' : 'every'
      methods: StorageMethods
      use: ExtensionUse | null
    }
  : K extends 'home'
    ? // A value, sent in HelloResult.home when the use is granted.
      { kind: 'value'; use: ExtensionUse | null }
    : K extends 'time'
      ? // host.time.ago { at, now } and so on: worded by the core, in the user's locale and time zone.
        { kind: 'words'; methods: TimeMethods; use: ExtensionUse | null }
      : HostCallEntry<Host[K]> & {
          // run with an onStdout listener: the request has stdout: true and the core sends each chunk as $/progress.
          stream?: 'stdout'
          // spawn answers { process } (a handle), with host.process.* for the rest.
          handle?: 'process'
          // provide sends { name, methods } (the API's function names); use answers { methods } or null, and the
          // runner calls them with host.use.call.
          bridge?: 'provide' | 'use'
        }

// Every ExtensionHost member, as it travels. The wire method is `host.<name>` (host.storage.<method> and so on for the
// grouped ones). Typed so a host member missing here, or one here that isn't on ExtensionHost, fails typecheck.
export const HOST_METHODS: { readonly [K in keyof Host]: HostEntry<K> } = {
  createChat: { kind: 'call', params: ['spec'], returns: 'sync', use: 'sendMessages' },
  send: { kind: 'call', params: ['chatId', 'text'], returns: 'sync', use: 'sendMessages' },
  report: { kind: 'call', params: ['chatId', 'report'], returns: 'sync', use: 'sendMessages' },
  chats: { kind: 'call', params: [], returns: 'sync', use: 'readChats' },
  spaceValues: { kind: 'call', params: ['chatId'], returns: 'sync', use: 'settings' },
  setSpaceValue: { kind: 'call', params: ['chatId', 'key', 'value'], returns: 'sync', use: 'settings' },
  reaches: { kind: 'call', params: ['callerId', 'chatId'], returns: 'sync', use: 'readChats' },
  reachable: { kind: 'call', params: ['callerId'], returns: 'sync', use: 'readChats' },
  chat: { kind: 'call', params: ['chatId'], returns: 'sync', use: 'readChats' },
  usage: { kind: 'call', params: ['chatId'], returns: 'sync', use: 'readChats' },
  read: { kind: 'call', params: ['chatId', 'options'], returns: 'sync', use: 'readChats' },
  space: { kind: 'call', params: ['chatId'], returns: 'sync', use: 'readChats' },
  reviewSubagent: { kind: 'call', params: ['chatId', 'subagentId', 'action'], returns: 'async', use: 'reviewSubagents' },
  interrupt: { kind: 'call', params: ['chatId'], returns: 'sync', use: 'sendMessages' },
  accounts: { kind: 'call', params: ['engine'], returns: 'sync', use: 'accounts' },
  useAccount: { kind: 'call', params: ['engine', 'accountId'], returns: 'sync', use: 'accounts' },
  skipEngine: { kind: 'call', params: ['engine', 'until'], returns: 'sync', use: 'accounts' },
  retry: { kind: 'call', params: ['chatId'], returns: 'sync', use: 'sendMessages' },
  continue: { kind: 'call', params: ['chatId', 'text'], returns: 'sync', use: 'sendMessages' },
  note: { kind: 'call', params: ['chatId', 'text', 'options'], returns: 'sync', use: null },
  changed: { kind: 'call', params: ['chatId', 'change'], returns: 'sync', use: null },
  error: { kind: 'call', params: ['text', 'options'], returns: 'sync', use: null },
  notify: { kind: 'call', params: ['notification'], returns: 'sync', use: null },
  run: { kind: 'call', params: ['command', 'args', 'options'], returns: 'async', use: 'run', stream: 'stdout' },
  spawn: { kind: 'call', params: ['command', 'args', 'options'], returns: 'async', use: 'run', handle: 'process' },
  storage: {
    kind: 'storage',
    scope: 'own',
    methods: { read: ['name'], write: ['name', 'text', 'options'], append: ['name', 'text'], remove: ['name'], list: ['folder'] },
    use: null,
  },
  openTerminal: { kind: 'call', params: ['path'], returns: 'async', use: 'run' },
  reveal: { kind: 'call', params: ['path'], returns: 'async', use: 'run' },
  openInEditor: { kind: 'call', params: ['chatId', 'path', 'line'], returns: 'async', use: 'run' },
  addContextFile: { kind: 'call', params: ['chatId', 'path'], returns: 'sync', use: 'sendMessages' },
  addInstruction: { kind: 'call', params: ['text', 'chatId'], returns: 'sync', use: 'sendMessages' },
  globalInstructions: { kind: 'call', params: [], returns: 'sync', use: 'memory' },
  chatStorage: {
    kind: 'storage',
    scope: 'chat',
    methods: { read: ['name'], write: ['name', 'text', 'options'], append: ['name', 'text'], remove: ['name'], list: ['folder'] },
    use: 'chatFiles',
  },
  estimateTokens: { kind: 'call', params: ['text'], returns: 'sync', use: null },
  everyChatStorage: {
    kind: 'storage',
    scope: 'every',
    methods: { read: ['name'], write: ['name', 'text', 'options'], append: ['name', 'text'], remove: ['name'], list: ['folder'] },
    use: 'chatFiles',
  },
  home: { kind: 'value', use: 'files' },
  now: { kind: 'call', params: [], returns: 'sync', use: null },
  time: {
    kind: 'words',
    methods: {
      ago: ['at', 'now'],
      agoSentence: ['at', 'now'],
      moment: ['at', 'options'],
      ahead: ['at', 'now'],
      reset: ['at', 'now'],
      span: ['ms', 'options'],
      full: ['at'],
    },
    use: null,
  },
  messages: { kind: 'call', params: ['chatId'], returns: 'sync', use: 'readChats' },
  message: { kind: 'call', params: ['chatId', 'entry'], returns: 'sync', use: 'readChats' },
  complete: { kind: 'call', params: ['request'], returns: 'async', use: 'models' },
  whenOnline: { kind: 'call', params: [], returns: 'async', use: null },
  showPanel: { kind: 'call', params: ['chatId', 'panel'], returns: 'sync', use: 'panels' },
  closePanel: { kind: 'call', params: ['chatId', 'panel'], returns: 'sync', use: 'panels' },
  openChat: { kind: 'call', params: ['chatId', 'options'], returns: 'sync', use: 'panels' },
  refresh: { kind: 'call', params: ['chatId'], returns: 'sync', use: null },
  wait: { kind: 'call', params: ['chatId', 'wait'], returns: 'sync', use: 'panels' },
  endWait: { kind: 'call', params: ['chatId'], returns: 'sync', use: 'panels' },
  processes: { kind: 'call', params: ['spaceId'], returns: 'sync', use: 'panels' },
  processAction: { kind: 'call', params: ['spaceId', 'extension', 'key', 'action'], returns: 'async', use: 'panels' },
  processesChanged: { kind: 'call', params: ['spaceId'], returns: 'sync', use: 'panels' },
  callTool: { kind: 'call', params: ['chatId', 'name', 'input'], returns: 'async', use: 'tools' },
  toggled: { kind: 'call', params: ['chatId', 'toggle', 'options'], returns: 'sync', use: 'commands' },
  setToggle: { kind: 'call', params: ['chatId', 'toggle', 'on', 'options'], returns: 'sync', use: 'commands' },
  prompt: { kind: 'call', params: ['id'], returns: 'sync', use: null },
  activity: { kind: 'call', params: ['event'], returns: 'sync', use: null },
  extensionEnabled: { kind: 'call', params: ['id'], returns: 'sync', use: null },
  provide: { kind: 'call', params: ['name', 'api'], returns: 'sync', use: null, bridge: 'provide' },
  use: { kind: 'call', params: ['name'], returns: 'sync', use: null, bridge: 'use' },
  requestPermission: { kind: 'call', params: ['chatId', 'request', 'options'], returns: 'async', use: 'permissions' },
  askUser: { kind: 'call', params: ['chatId', 'questions'], returns: 'async', use: 'panels' },
}

// The synchronous host calls that return nothing: writes such as send, note and refresh. The runner sends them as
// notifications and doesn't wait (decided for step 2): when one fails, the core reports it as a background error, shown
// only in Debug mode unless it needs the user. Typed so a void host call added without an entry, or an entry that
// returns something, fails typecheck.
type OneWay<K extends keyof Host> = Host[K] extends Fn
  ? Returns<Host[K]> extends 'sync'
    ? [ReturnType<Host[K]>] extends [void]
      ? K
      : never
    : never
  : never
export const ONE_WAY_HOST_METHODS: { readonly [K in keyof Host as OneWay<K>]: true } = {
  send: true,
  report: true,
  setSpaceValue: true,
  interrupt: true,
  useAccount: true,
  skipEngine: true,
  retry: true,
  continue: true,
  note: true,
  changed: true,
  error: true,
  notify: true,
  addContextFile: true,
  addInstruction: true,
  showPanel: true,
  closePanel: true,
  openChat: true,
  refresh: true,
  wait: true,
  endWait: true,
  processesChanged: true,
  setToggle: true,
  activity: true,
  provide: true,
}

// Every wire method the host answers, with the use it needs (null: any extension). The core's RPC server refuses a
// method that isn't here with MethodNotFound, and one whose use isn't granted with PermissionDenied.
export function hostWireMethods(): Map<string, ExtensionUse | null> {
  const methods = new Map<string, ExtensionUse | null>()
  for (const [name, entry] of Object.entries(HOST_METHODS) as [keyof Host, HostEntry<keyof Host>][]) {
    if (entry.kind === 'call') methods.set(`host.${name}`, entry.use)
    else if (entry.kind === 'words') for (const method of Object.keys(entry.methods)) methods.set(`host.${name}.${method}`, entry.use)
    else if (entry.kind === 'storage') {
      if (entry.scope === 'every') methods.set(`host.${name}`, entry.use)
      else for (const method of Object.keys(entry.methods)) methods.set(`host.${name}.${method}`, entry.use)
      if (entry.scope === 'chat') methods.set(`host.${name}.dir`, entry.use)
    }
    // home is a value in the hello, not a method.
  }
  // A spawned process's stop needs what spawn needed; host.use.call is free, as host.use is.
  methods.set(PROTOCOL_METHODS.processStop, HOST_METHODS.spawn.use)
  methods.set(PROTOCOL_METHODS.useCall, HOST_METHODS.use.use)
  return methods
}

// ---------------------------------------------------------------------------------------------------------------------
// Core → extension: hooks and callbacks

// Every function in an Extension, found through its fields, arrays and nested objects, with its dotted path
// (extension.onTurnCompleted, extension.tools.run, extension.tools.frame.render) and whether it sits in an array (so the
// call must say which item).
type Callbacks<T, P extends string, InArray extends boolean> =
  | ([Extract<T, Fn>] extends [never] ? never : { path: P; fn: Extract<T, Fn>; inArray: InArray })
  | (Exclude<T, Fn> extends infer D
      ? D extends readonly (infer E)[]
        ? Callbacks<E, P, true>
        : D extends object
          ? { [K in keyof D & string]-?: Callbacks<NonNullable<D[K]>, `${P}.${K}`, InArray> }[keyof D & string]
          : never
      : never)

type ExtensionCallback = Callbacks<Extension, 'extension', false>

export type HookEntry<F, InArray extends boolean> = {
  // Wire params, named in argument order. An ExtensionContext travels as { values } (the runner adds its host), a
  // tool's call as { caller, values } (plus approved for a frame's request; its signal stays
  // with the core). Params named in local don't travel.
  params: ParamNames<F>
  returns: Returns<F>
  // The use the manifest must list for the field this lives in.
  use: ExtensionUse
  // Callbacks of things in arrays (tools, panels, …) are sent { item, ...params }, item being this key's value.
  item: InArray extends true ? 'id' | 'name' | 'version' : null
  // Params the runner supplies itself: setup's run (its host.run), install's report and an upgrade's progress (sent as
  // $/progress on the request).
  local?: readonly string[]
}

// Every hook and callback an Extension can have, by wire method. Typed so one added to Extension without an entry here
// fails typecheck, as does a wrong number of arguments or a changed sync/async.
export const EXTENSION_METHODS: { readonly [C in ExtensionCallback as C['path']]: HookEntry<C['fn'], C['inArray']> } = {
  // Settings and dependencies
  'extension.onDependencyChanged': { params: ['change', 'context'], returns: 'either', use: 'events', item: null },
  'extension.migrateSettings': { params: ['saved', 'from', 'where'], returns: 'sync', use: 'settings', item: null },
  'extension.onSettingsChanged': { params: ['changed', 'context'], returns: 'either', use: 'settings', item: null },
  'extension.settingsView.render': { params: ['context'], returns: 'sync', use: 'settings', item: null },
  'extension.settingsView.onAction': { params: ['action', 'context'], returns: 'either', use: 'settings', item: null },
  'extension.upgrades.pending': { params: ['where', 'context'], returns: 'sync', use: 'settings', item: 'version' },
  'extension.upgrades.run': { params: ['where', 'context', 'progress'], returns: 'either', use: 'settings', item: 'version', local: ['progress'] },
  'extension.upgrades.undo': { params: ['where', 'context'], returns: 'either', use: 'settings', item: 'version' },
  'extension.importSetup': { params: ['picked', 'context'], returns: 'either', use: 'settings', item: null },
  'extension.findSetup': { params: ['context'], returns: 'either', use: 'settings', item: null },
  'extension.marketplace.items': { params: ['listed', 'context'], returns: 'sync', use: 'panels', item: null },
  'extension.marketplace.render': { params: ['item', 'context'], returns: 'either', use: 'panels', item: null },
  'extension.marketplace.onAction': { params: ['action', 'item', 'context'], returns: 'either', use: 'panels', item: null },
  'extension.marketplace.uninstall': { params: ['item', 'context'], returns: 'either', use: 'panels', item: null },
  'extension.marketplace.offer': { params: ['context'], returns: 'sync', use: 'panels', item: null },
  // Tools, MCP servers and what sessions are sent
  'extension.tools.offered': { params: ['caller'], returns: 'sync', use: 'tools', item: 'name' },
  // Typed unknown, so 'sync' here, but it may return a promise and the core awaits it: callers treat it as 'either'.
  'extension.tools.run': { params: ['input', 'call'], returns: 'sync', use: 'tools', item: 'name' },
  'extension.tools.frame.render': { params: ['input', 'result', 'call'], returns: 'either', use: 'tools', item: 'name' },
  'extension.tools.frame.request': { params: ['method', 'params', 'call'], returns: 'either', use: 'tools', item: 'name' },
  'extension.toolsFor': { params: ['caller', 'context', 'options'], returns: 'sync', use: 'tools', item: null },
  'extension.toolsPending': { params: ['caller', 'context'], returns: 'sync', use: 'tools', item: null },
  'extension.mcpServers': { params: ['session'], returns: 'sync', use: 'mcpServers', item: null },
  'extension.instructions': { params: ['session', 'context'], returns: 'sync', use: 'instructions', item: null },
  'extension.contextInstructions': { params: ['session', 'context'], returns: 'sync', use: 'instructions', item: null },
  'extension.memory.view': { params: ['request', 'context'], returns: 'sync', use: 'memory', item: null },
  'extension.memory.instructions': { params: ['request', 'context'], returns: 'sync', use: 'memory', item: null },
  // Setup
  'extension.setup.description': { params: ['values'], returns: 'sync', use: 'setup', item: null },
  'extension.setup.check': { params: ['run', 'values', 'context'], returns: 'async', use: 'setup', item: null, local: ['run'] },
  'extension.setup.install': {
    params: ['run', 'report', 'values', 'context'],
    returns: 'async',
    use: 'setup',
    item: null,
    local: ['run', 'report'],
  },
  'extension.needs': { params: ['context'], returns: 'sync', use: 'setup', item: null },
  // Panels, cards and the transcript
  'extension.panels.shown': { params: ['chat', 'context'], returns: 'sync', use: 'panels', item: 'id' },
  'extension.panels.render': { params: ['chat', 'context'], returns: 'either', use: 'panels', item: 'id' },
  'extension.panels.onAction': { params: ['action', 'chat', 'context'], returns: 'either', use: 'panels', item: 'id' },
  'extension.panels.onOpen': { params: ['chat', 'context'], returns: 'either', use: 'panels', item: 'id' },
  'extension.fileOpener.shown': { params: ['chat', 'context'], returns: 'sync', use: 'panels', item: null },
  'extension.fileOpener.open': { params: ['file', 'chat', 'context'], returns: 'either', use: 'panels', item: null },
  'extension.messageDetails.shown': { params: ['chat', 'context'], returns: 'sync', use: 'panels', item: 'id' },
  'extension.messageDetails.entries': { params: ['chat', 'context'], returns: 'sync', use: 'panels', item: 'id' },
  'extension.messageDetails.render': { params: ['message', 'chat', 'context'], returns: 'either', use: 'panels', item: 'id' },
  'extension.noteViews.render': { params: ['key', 'chat', 'context'], returns: 'either', use: 'panels', item: 'id' },
  'extension.noteViews.onAction': { params: ['action', 'key', 'chat', 'context'], returns: 'either', use: 'panels', item: 'id' },
  'extension.noteViews.searchText': { params: ['key', 'chat', 'context'], returns: 'sync', use: 'panels', item: 'id' },
  'extension.onWaitAction': { params: ['chat', 'answer', 'context'], returns: 'either', use: 'panels', item: null },
  'extension.processes': { params: ['spaceId', 'context'], returns: 'sync', use: 'panels', item: null },
  'extension.onProcessAction': { params: ['spaceId', 'key', 'action', 'context'], returns: 'either', use: 'panels', item: null },
  'extension.onProcessesChanged': { params: ['spaceId', 'context'], returns: 'sync', use: 'panels', item: null },
  // Commands, the status line, message actions and composer toggles
  'extension.commands.shown': { params: ['chat', 'context'], returns: 'sync', use: 'commands', item: 'id' },
  'extension.commands.run': { params: ['chat', 'context'], returns: 'either', use: 'commands', item: 'id' },
  'extension.statusLine': { params: ['chat', 'context'], returns: 'sync', use: 'commands', item: null },
  'extension.messageActions.shown': { params: ['chat', 'context'], returns: 'sync', use: 'commands', item: 'id' },
  'extension.messageActions.marked': { params: ['chat', 'context'], returns: 'sync', use: 'commands', item: 'id' },
  'extension.messageActions.run': { params: ['message', 'chat', 'context'], returns: 'either', use: 'commands', item: 'id' },
  'extension.messageActions.naming.placeholder': { params: ['message', 'chat', 'context'], returns: 'sync', use: 'commands', item: 'id' },
  'extension.messageActions.naming.save': { params: ['message', 'text', 'chat', 'context'], returns: 'either', use: 'commands', item: 'id' },
  'extension.composerToggles.shown': { params: ['chat', 'context'], returns: 'sync', use: 'commands', item: 'id' },
  'extension.composerToggles.onChange': { params: ['on', 'chat', 'context'], returns: 'either', use: 'commands', item: 'id' },
  // Lifecycle and events
  'extension.onStart': { params: ['context'], returns: 'either', use: 'events', item: null },
  'extension.onStop': { params: ['context'], returns: 'either', use: 'events', item: null },
  'extension.onChatCreated': { params: ['chat', 'context'], returns: 'either', use: 'events', item: null },
  'extension.onChatRemoved': { params: ['chat', 'context'], returns: 'either', use: 'events', item: null },
  'extension.onChatArchived': { params: ['chat', 'archived', 'context'], returns: 'either', use: 'events', item: null },
  'extension.onMessagesRemoved': { params: ['removed', 'context'], returns: 'either', use: 'events', item: null },
  'extension.onSpaceRemoved': { params: ['space', 'context'], returns: 'either', use: 'events', item: null },
  'extension.onStatusChanged': { params: ['chat', 'status', 'context'], returns: 'either', use: 'events', item: null },
  'extension.onTurnStarted': { params: ['turn', 'context'], returns: 'either', use: 'events', item: null },
  'extension.onTurnCompleted': { params: ['turn', 'context'], returns: 'either', use: 'events', item: null },
  'extension.onSessionEnded': { params: ['ended', 'context'], returns: 'either', use: 'events', item: null },
  'extension.onEvent': { params: ['chat', 'event', 'context'], returns: 'sync', use: 'events', item: null },
  'extension.onLimitReached': { params: ['limit', 'context'], returns: 'sync', use: 'events', item: null },
  'extension.watchesLimits': { params: ['context'], returns: 'sync', use: 'events', item: null },
  'extension.onTurnSent': { params: ['sent', 'context'], returns: 'sync', use: 'readChats', item: null },
  'extension.onActivity': { params: ['event', 'context'], returns: 'sync', use: 'readChats', item: null },
  'extension.onUsage': { params: ['report', 'context'], returns: 'sync', use: 'readChats', item: null },
  // Permissions, turn options and transforms
  'extension.onPermissionRequested': { params: ['request', 'chat', 'context'], returns: 'either', use: 'permissions', item: null },
  'extension.turnOptions': { params: ['chat', 'context'], returns: 'sync', use: 'permissions', item: null },
  'extension.transformMessage': { params: ['text', 'chat', 'context'], returns: 'sync', use: 'transforms', item: null },
  'extension.transformOutput': { params: ['text', 'chat', 'context'], returns: 'sync', use: 'transforms', item: null },
}

// The Extension field a wire method belongs to: extension.tools.frame.render → tools.
export const extensionFieldOf = (method: string): string => method.split('.')[1] ?? ''

// ---------------------------------------------------------------------------------------------------------------------
// Validation

// Every use a manifest may list. Typed so a use added to ExtensionUse without an entry here fails typecheck.
const USES: { readonly [U in ExtensionUse]: true } = {
  tools: true,
  mcpServers: true,
  instructions: true,
  permissions: true,
  transforms: true,
  events: true,
  panels: true,
  commands: true,
  settings: true,
  chats: true,
  setup: true,
  memory: true,
  chatFiles: true,
  readChats: true,
  sendMessages: true,
  reviewSubagents: true,
  accounts: true,
  run: true,
  models: true,
  network: true,
  files: true,
  browser: true,
}
export const EXTENSION_USE_IDS = Object.keys(USES) as ExtensionUse[]

export class ProtocolError extends Error {
  readonly code: RpcErrorCode
  readonly data?: unknown
  constructor(code: RpcErrorCode, message: string, data?: unknown) {
    super(message)
    this.name = 'ProtocolError'
    this.code = code
    if (data !== undefined) this.data = data
  }
  // As the error of a response.
  toRpc(): RpcError {
    return { code: this.code, message: this.message, ...(this.data !== undefined && { data: this.data }) }
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isId = (value: unknown): value is RpcId =>
  (typeof value === 'string' && value.length > 0) || (typeof value === 'number' && Number.isSafeInteger(value))
const has = (value: Record<string, unknown>, key: string) => Object.hasOwn(value, key)

// One message, checked for shape: a request, a notification or a response, by JSON-RPC 2.0's rules and the
// protocol's own (params always named, ids non-empty strings or safe integers, no batches). Throws ProtocolError with
// InvalidRequest otherwise. Says nothing about whether the method exists or its params fit; see validateParams.
export function validateMessage(value: unknown): RpcMessage {
  const invalid = (why: string) => new ProtocolError(RPC_ERRORS.InvalidRequest, `Invalid message: ${why}`)
  if (Array.isArray(value)) throw invalid('batches are not used')
  if (!isObject(value)) throw invalid('not an object')
  if (value.jsonrpc !== '2.0') throw invalid('jsonrpc must be "2.0"')
  const known = new Set(['jsonrpc', 'id', 'method', 'params', 'result', 'error'])
  const extra = Object.keys(value).find((key) => !known.has(key))
  if (extra) throw invalid(`unknown member "${extra}"`)
  if (has(value, 'method')) {
    if (typeof value.method !== 'string' || !value.method) throw invalid('method must be a non-empty string')
    if (has(value, 'result') || has(value, 'error')) throw invalid('a request has no result or error')
    if (has(value, 'params') && !isObject(value.params)) throw invalid('params must be an object of named values')
    if (has(value, 'id') && !isId(value.id)) throw invalid('id must be a non-empty string or a safe integer')
    return value as RpcRequest | RpcNotification
  }
  if (has(value, 'params')) throw invalid('a response has no params')
  if (has(value, 'result') === has(value, 'error')) throw invalid('a response has exactly one of result and error')
  if (has(value, 'result')) {
    if (!isId(value.id)) throw invalid('id must be a non-empty string or a safe integer')
    return value as RpcSuccess
  }
  if (value.id !== null && !isId(value.id)) throw invalid('id must be a non-empty string, a safe integer or null')
  const error = value.error
  if (!isObject(error)) throw invalid('error must be an object')
  if (!Number.isInteger(error.code)) throw invalid('error.code must be an integer')
  if (typeof error.message !== 'string') throw invalid('error.message must be a string')
  if (Object.keys(error).some((key) => key !== 'code' && key !== 'message' && key !== 'data')) throw invalid('unknown member in error')
  return value as RpcFailure
}

export const isRequest = (message: RpcMessage): message is RpcRequest => 'method' in message && 'id' in message
export const isNotification = (message: RpcMessage): message is RpcNotification => 'method' in message && !('id' in message)
export const isResponse = (message: RpcMessage): message is RpcResponse => !('method' in message)

// One line off the wire, without its newline: parsed and checked. Throws ProtocolError: ParseError for a line that
// is too long or isn't JSON, InvalidRequest for JSON that isn't a message.
export function parseLine(line: string): RpcMessage {
  if (line.length > MAX_LINE_LENGTH) throw new ProtocolError(RPC_ERRORS.ParseError, `Line too long (${line.length} > ${MAX_LINE_LENGTH})`)
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch (error) {
    throw new ProtocolError(RPC_ERRORS.ParseError, `Not JSON: ${(error as Error).message}`)
  }
  return validateMessage(value)
}

// A message as one line, newline included. JSON.stringify leaves U+2028 and U+2029 raw, which some line readers
// split on; they're escaped, so a line is always one line to every reader.
export function encodeMessage(message: RpcMessage): string {
  return `${JSON.stringify(message).replace(/[\u2028\u2029]/g, (c) => (c === '\u2028' ? '\\u2028' : '\\u2029'))}\n`
}

// The named params a wire method takes, for any method the protocol defines; undefined for one it doesn't.
// Storage and time words are listed by their own method; chatStorage's take chatId first.
export function paramsOf(method: string): readonly string[] | undefined {
  if (method in EXTENSION_METHODS) {
    const entry = EXTENSION_METHODS[method as keyof typeof EXTENSION_METHODS] as HookEntry<Fn, boolean>
    const sent = entry.params.filter((name) => !entry.local?.includes(name))
    return entry.item ? ['item', ...sent] : sent
  }
  const [, name, member] = method.split('.')
  if (!method.startsWith('host.') || !name) return undefined
  const entry = (HOST_METHODS as Record<string, HostEntry<keyof Host>>)[name]
  if (!entry || entry.kind === 'value') return undefined
  if (entry.kind === 'call') return member ? undefined : entry.params
  if (entry.kind === 'words') return member && has(entry.methods, member) ? entry.methods[member as keyof TimeMethods] : undefined
  if (entry.scope === 'every') return member ? undefined : []
  if (entry.scope === 'chat' && member === 'dir') return ['chatId']
  const params = member && has(entry.methods, member) ? entry.methods[member as keyof StorageMethods] : undefined
  return params && entry.scope === 'chat' ? ['chatId', ...params] : params
}

// Whether a request's or notification's params fit its method: a method the protocol defines, and no param it doesn't
// name (missing ones are left to the receiver, as optional arguments are). Throws ProtocolError: MethodNotFound or
// InvalidParams. Protocol methods (kothar.*, $/*, host.process.*, host.use.call, extension.provided.call) are checked
// by their own validators.
export function validateParams(message: RpcRequest | RpcNotification): void {
  const names = paramsOf(message.method)
  if (!names) throw new ProtocolError(RPC_ERRORS.MethodNotFound, `No such method: ${message.method}`)
  const allowed = new Set(names)
  // run's streaming flag rides beside its params.
  if (message.method === 'host.run') allowed.add('stdout')
  const extra = Object.keys(message.params ?? {}).find((key) => !allowed.has(key))
  if (extra) throw new ProtocolError(RPC_ERRORS.InvalidParams, `${message.method} takes no "${extra}"`)
}

const ID_PATTERN = /^[a-z0-9-]+$/

// A hello's params, checked: the protocol and api this core speaks, a manifest with a valid id, a version, known uses
// listed once each, and an extension description whose id matches. Throws ProtocolError: ProtocolMismatch for a
// protocol or api it doesn't speak, InvalidParams for anything else.
export function validateHello(params: unknown): HelloParams {
  const bad = (why: string) => new ProtocolError(RPC_ERRORS.InvalidParams, `Invalid hello: ${why}`)
  if (!isObject(params)) throw bad('params must be an object')
  if (params.protocol !== PROTOCOL_VERSION)
    throw new ProtocolError(RPC_ERRORS.ProtocolMismatch, `Protocol ${String(params.protocol)} isn't spoken here`, { supported: [PROTOCOL_VERSION] })
  const manifest = params.manifest
  if (!isObject(manifest)) throw bad('manifest must be an object')
  if (typeof manifest.id !== 'string' || !ID_PATTERN.test(manifest.id)) throw bad('manifest.id must be lowercase letters, digits and dashes')
  if (typeof manifest.version !== 'string' || !manifest.version) throw bad('manifest.version must be a non-empty string')
  if (manifest.api !== 1) throw new ProtocolError(RPC_ERRORS.ProtocolMismatch, `API ${String(manifest.api)} isn't spoken here`, { supported: [1] })
  if (!Array.isArray(manifest.uses)) throw bad('manifest.uses must be an array')
  const seen = new Set<string>()
  for (const use of manifest.uses) {
    if (typeof use !== 'string' || !has(USES, use)) throw bad(`unknown use ${JSON.stringify(use)}`)
    if (seen.has(use)) throw bad(`use "${use}" listed twice`)
    seen.add(use)
  }
  if (has(manifest, 'background') && typeof manifest.background !== 'boolean') throw bad('manifest.background must be a boolean')
  const extension = params.extension
  if (!isObject(extension)) throw bad('extension must be an object')
  if (extension.id !== manifest.id) throw bad('extension.id must match manifest.id')
  if (typeof extension.name !== 'string' || typeof extension.description !== 'string') throw bad('extension needs a name and description')
  if (typeof extension.enabledByDefault !== 'boolean') throw bad('extension.enabledByDefault must be a boolean')
  if (has(params, 'runtime')) {
    const runtime = params.runtime
    if (!isObject(runtime) || typeof runtime.name !== 'string') throw bad('runtime must be { name, version? }')
    if (has(runtime, 'version') && typeof runtime.version !== 'string') throw bad('runtime.version must be a string')
  }
  return params as HelloParams
}
