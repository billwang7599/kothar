# Extension protocol: core ↔ extension process

**Status: step 4 of [plans/out-of-process-extensions.md](plans/out-of-process-extensions.md).** With
`KOTHAR_EXTENSION_RPC=1` (off by default) Kothar runs each community extension behind this protocol: one that only adds
panels, commands, tools and settings (or runs in the background) in a process of its own over a local socket
(`@kothar/extension-api/node-runner`, `packages/core/src/extension-process.ts`), and the rest still inside Kothar's own
process, over an in-memory pipe (`@kothar/extension-api/runner`, `packages/core/src/extension-rpc.ts`). Without it,
nothing changes. This page is what steps 5–8 build to.

The source of truth is [`packages/extension-api/protocol.ts`](../packages/extension-api/protocol.ts), imported as
`@kothar/extension-api/protocol`. It holds the message types, the method tables and a small validator, imports nothing
but the API's own types, and is MIT like the rest of the API package, so an extension (or a port to another language)
can use it without the core. Where this page and the file disagree, the file wins.

## 1. Transport

- **One process per extension**, started by the core through the `Machine` (design rule 6), on demand.
- **A local socket.** The core listens on a Unix domain socket (a named pipe on Windows) made for that one process, in
  a folder only the user can open, and passes its path as `KOTHAR_EXTENSION_SOCKET`; the process connects to it, and
  the core takes no other connection. It also passes `KOTHAR_EXTENSION_MAIN` (the extension's main file) and
  `KOTHAR_EXTENSION_MANIFEST` (the approved manifest's `id`, `version`, `api`, `uses` and `background`, as JSON).
  stdout and stderr are the process's log: the core logs them tagged with the extension's id. An extension that can't
  load ends its stderr with `KOTHAR_LOAD_ERROR {"message", "code"?}`, which Settings shows as its load error. (A
  stdin/stdout transport for runners that can't open sockets is planned, not built.)
- **Framing: newline-delimited JSON.** One JSON-RPC message per line, UTF-8, ending in `\n`. `encodeMessage` escapes
  U+2028 and U+2029 (which `JSON.stringify` leaves raw), so every line is one line to every reader; readers still use
  `onJsonLines`. A line longer than `MAX_LINE_LENGTH` (32 Mi code units) is a ParseError and the connection carries on.
- **Not gRPC, not REST, no broker.** Why: plan §1. Replies stream, so not REST; gRPC's codegen and build step are
  friction for authors and buy nothing at ~1 µs per message; a broker is a second daemon that would keep running.

## 2. Messages

JSON-RPC 2.0, with these narrowings (`validateMessage` enforces them):

| | |
|---|---|
| Request | `{ jsonrpc: '2.0', id, method, params? }`, answered by exactly one response with the same `id`. |
| Notification | `{ jsonrpc: '2.0', method, params? }`, no `id`, never answered. |
| Response | `{ jsonrpc: '2.0', id, result }` or `{ jsonrpc: '2.0', id, error: { code, message, data? } }`. |
| `id` | A non-empty string or a safe integer. `null` only on an error answering a line that couldn't be read. |
| `params` | **Always an object of named values**, never a positional array, named as in the method tables. Missing names are optional arguments left out. |
| Batches | Not used. A JSON array is an InvalidRequest. |
| Extra members | Refused (InvalidRequest), so a typo doesn't pass silently. |

Both sides send requests: the extension calls the host, the core calls hooks. Each side numbers its own ids.

**Values.** Everything is plain JSON (`ExtensionJson`). A `Date` travels as an ISO string (`host.now` answers one; the
runner turns it back into a `Date`). `undefined` is a member left out, or `result: null` for a call that returned
nothing. Functions never travel: see `Described` and the bridges below.

## 3. Lifecycle

```
core                                   extension process
 │  start via Machine (socket path in env)
 │ ◀──────────── kothar.hello { protocol, manifest, extension, runtime }   (request, id 1)
 │ ──────────▶  result { protocol, granted, values, storageDir, home?, now, debug }
 │ ──────────▶  kothar.snapshot { chats?, globalInstructions?, home? }   (notification)
 │ ──────────▶  extension.onStart (every start), then held calls, in order
 │ ◀─────────▶  host.* requests / extension.* requests, $/progress, $/cancelRequest
 │ ──────────▶  extension.onStop (the user turned it off, or it's stopped for idling)
 │ ──────────▶  kothar.shutdown            ◀──────────── result null
 │  closes the connection; the process exits (stopped after a grace if not)
```

- **The hello comes first.** Until the core has answered it, either side answers any other request with NotReady.
  After `kothar.shutdown` is answered, the same.
- **The core holds calls while a process starts.** The first call that needs a stopped extension (a tool call, an
  event it has a hook for, a panel opening) waits in the core until the hello is answered, then goes first. The caller
  only sees a slower first call.
- **Idle shutdown**: no call in flight, none held and not `background` for 60 s → the core sends `extension.onStop`,
  then `kothar.shutdown`. The next call starts it again, with `extension.onStart`. (Step 2 builds this; open panels
  keeping it awake come with step 5.)
- **A crash** (the process exits or the connection drops without a shutdown) fails every request in flight on both
  sides with InternalError; the core marks the extension errored and restarts it on the next call, up to a crash-loop
  cap.

## 4. Handshake

`kothar.hello` (extension → core), `HelloParams`:

| Field | |
|---|---|
| `protocol` | `PROTOCOL_VERSION`, now 1. It moves with the manifest's `api`. |
| `manifest` | `{ id, version, api: 1, uses, background? }`: what the process was built as. The core checks it against what the user approved: same id and version, `uses` no wider. |
| `manifest.background` | Exempt from idle shutdown (a watcher or poller): `ExtensionManifest.background`. The install and turn-on confirms show it as a "Runs in background" tag. |
| `extension` | The default export as data, `Described<Extension>`: every function replaced by `true`. The core learns the settings, panels, tools and which hooks and callbacks exist without running anything, and keeps the last one per installed version so it knows what a stopped process should wake for. |
| `runtime` | `{ name, version? }`, such as `{ name: 'node', version: '26.1.0' }`, for logs. |

Answer, `HelloResult`: `protocol`; `granted` (the uses the core lets it have and enforces: the manifest's, plus
`chatFiles` for an older manifest that lists `memory`); `values` (global settings, defaults filled in); `storageDir`
(`host.storage.dir`); `home` (only when `files` is granted); `now` (the core's clock, ISO); `debug` (Debug mode is on).

Refusals: `ProtocolMismatch` with `data: { supported: [1] }` for a protocol or api the core doesn't speak;
`InvalidParams` for a malformed hello (`validateHello`); `PermissionDenied` for a manifest wider than approved (the
user must turn it on again, now seeing the new tags).

## 5. Host methods (extension → core)

`HOST_METHODS` has one entry per `ExtensionHost` member: its wire params, whether the in-process call is `sync`,
`async` or `either`, and the use it needs (`null`: any extension). The wire method is `host.<member>`:
`host.send(chatId, text)` is `host.send { chatId, text }`. A runner (step 2) builds a `host` proxy of the same shape
from this table, so extension code doesn't change.

Members that aren't plain calls:

| Member | On the wire |
|---|---|
| `storage` | `host.storage.read { name }`, `.write { name, text, options }`, `.append`, `.remove`, `.list { folder }`. `dir` comes in the hello. |
| `chatStorage(chatId)` | The same methods under `host.chatStorage.*` with `chatId` first, plus `host.chatStorage.dir { chatId }`. |
| `everyChatStorage()` | `host.everyChatStorage` answers `[{ chatId, dir }]`; the runner builds each storage on `host.chatStorage.*`. |
| `home` | A value: `HelloResult.home`, present only when `files` is granted. |
| `time` | `host.time.ago { at, now }`, `.moment { at, options }`, … one per `TimeWords` method, worded by the core in the user's locale. |
| `now()` | `host.now` answers an ISO string. |
| `run(…, { onStdout })` | `host.run { command, args, options, stdout: true }`; each chunk comes as `$/progress { id, value }` before the result. |
| `spawn(…)` | Answers `{ process }`, a handle. Output and exit come as notifications `host.process.output { process, chunk }` and `host.process.exit { process, code, stderrTail }`; `host.process.stop { process }` stops it. |
| `provide(name, api)` | `host.provide { name, methods }`: the API's function names. |
| `use(name)` | Answers `{ methods }` or `null`; the runner makes an object whose methods call `host.use.call { name, method, args }`, which the core routes to the provider as `extension.provided.call`. |

**Permissions.** The core answers a host method whose use isn't granted with PermissionDenied,
`data: { method, use }`, and a method that isn't in the table with MethodNotFound. `hostWireMethods()` lists every
wire method with its use. The uses are exactly today's `HOST_USES` and `FREE_HOST_CALLS` (`extension-uses.ts`); a test
keeps them equal. The core likewise never calls a hook whose field the grant doesn't cover.

## 6. Hooks and callbacks (core → extension)

`EXTENSION_METHODS` has one entry for every function an `Extension` can hold, found through its fields, arrays and
nested objects. The wire method is the path: `extension.onTurnCompleted`, `extension.tools.run`,
`extension.tools.frame.render`, `extension.messageActions.naming.save`, `extension.setup.description`.

- **Which item.** A callback of something in an array (tools, panels, commands, message actions and details, note
  views, composer toggles, upgrades) is sent with `item`: the tool's `name`, the panel's `id`, the upgrade's
  `version` and so on (`HookEntry.item`). `extension.panels.render { item: 'main', chat, context }`.
- **Context.** An `ExtensionContext` travels as `context: { values }`; the runner adds its `host`. A tool's `call`
  travels as `{ caller, values }` (plus `approved` for a frame's request).
- **Local params.** A param named in `local` doesn't travel: setup's `run` is the runner's `host.run`; install's
  `report` and an upgrade's `progress` are sent as `$/progress { id, value }` on the core's request.
- **Results** are the hook's return value as JSON (`null` for none). A hook that throws answers with Failed.
- **`paramsOf(method)`** gives the wire params of any host or extension method; `validateParams` refuses a method the
  tables don't define (MethodNotFound) or a param it doesn't name (InvalidParams).

## 7. Panels, settings views and other UI data

Nothing about the UI changes: it already receives views as data. A panel, settings view, note card, message detail or
Marketplace pane is an `ExtensionView` tree that `extension.<field>.render` returns as its result; the core forwards it
to the window over the existing WebSocket (`extension.panel`, `settingsView`, …) exactly as now. A click comes back
from the window to the core and on to the extension as `extension.<field>.onAction { item?, action, … }` with the
`ExtensionAction` (`{ name, value? }`). `host.refresh { chatId? }` tells the core to re-ask for open views. When a
process starts, restarts or is replaced by new code, the core re-asks it to render whatever is open and rebroadcasts,
so the window never reloads (step 3). The window never talks to an extension process, and never runs its code.

## 8. Errors

| Code | Name | When |
|---|---|---|
| −32700 | ParseError | A line that isn't JSON or is too long. `id: null`. |
| −32600 | InvalidRequest | JSON that isn't a valid message (§2). |
| −32601 | MethodNotFound | A method the tables don't define, or a hook the extension doesn't have. |
| −32602 | InvalidParams | Params the method doesn't take; a malformed hello. |
| −32603 | InternalError | The other side broke: a crash, a dropped connection. |
| −32000 | Failed | The call ran and threw. `message` is the error's own, written for the user; `data: { kind }` keeps its kind (a `CompletionErrorKind`, an engine error's kind) so the runner rethrows it labelled the same. |
| −32001 | PermissionDenied | A host method outside the grant, `data: { method, use }`; or a manifest wider than approved. |
| −32002 | NotReady | Any call before the hello is answered or after shutdown. |
| −32003 | ProtocolMismatch | A protocol or api this side doesn't speak, `data: { supported }`. |
| −32800 | Cancelled | The request was cancelled (§9). |

## 9. Cancellation and progress

- **`$/cancelRequest { id }`**, either way, as in LSP: stop working on request `id`. The receiver answers it with
  Cancelled (or with its result, if it had already finished). The core cancels when the turn a call belongs to stops,
  a panel closes mid-render, the extension is turned off, or shutdown begins; the runner cancels host calls whose
  caller gave up, such as a long `host.complete` or `host.whenOnline`.
- **`$/progress { id, value }`**, either way: part of request `id`'s answer, before the response. Used for `host.run`'s
  stdout, `setup.install`'s report and an upgrade's progress. A progress after the response is dropped.

## 10. Synchronous calls

The in-process API has synchronous members in both directions, and a socket can't answer synchronously. The tables
mark each one (`returns: 'sync'`), and typecheck keeps the marks true.

- **Host methods (extension → core)**: most reads (`chats`, `chat`, `read`, `space`, `messages`, `spaceValues`,
  `toggled`, `prompt`, `extensionEnabled`, `estimateTokens`, `now`, `time.*`, `storage.*`) and every fire-and-forget
  call (`send`, `note`, `refresh`, `error`, …) return at once today.
- **Hooks (core → extension)**: everything the core asks while drawing or starting a session expects an answer at once:
  `toolsFor`, `tools.offered`, `instructions`, `contextInstructions`, `mcpServers`, `memory.view`, `turnOptions`,
  `transformMessage`, `transformOutput`, `statusLine`, `needs`, every `shown`, `marked`, `migrateSettings`,
  `marketplace.items`, `settingsView.render`. The event hooks that return nothing (`onEvent`, `onUsage`,
  `onActivity`, `onTurnSent`, `onLimitReached`, `onProcessesChanged`) can simply be sent as notifications.

How each side bridges them (decided for step 2):

- **Host reads.** The core keeps the runner's **snapshot** up to date with `kothar.snapshot` (a notification, only the
  fields that changed, each only with its use: `chats` with `readChats`, `globalInstructions` with `memory`, `home`
  with `files`): after the hello, before any call into the extension when something changed (checked at most once per
  turn of the core's event loop), and after the extension's own writes. The runner answers those reads from it. Any
  other synchronous read is a request that must be answered before it returns: at once over the in-process pipe, and in
  the Node runner's own process (`@kothar/extension-api/node-runner`) by **blocking**: a thread of its own does the
  socket's work, and the extension's thread waits (`Atomics.wait`) for the answer, up to `SYNC_ANSWER_MS` (5 s). No
  other line runs during the wait; what arrives meanwhile is delivered after it, in order. If no answer comes in time
  the read throws a clear error ("Kothar didn't answer host.chat in time"), never hangs, and a late answer is handled
  as an ordinary line. A runner in another language may block the same way, or answer only from the snapshot and throw
  for the rest. `now()` falls back to the hello's clock offset.
- **Host writes.** The synchronous calls that return nothing (`ONE_WAY_HOST_METHODS`: `send`, `note`, `refresh`, …)
  go as **notifications** and are never waited on. One that fails is reported by the core as a background error
  (`host.error` with `retrying`): Debug mode only, unless it needs the user.
- **Refusals.** A host call outside `granted` throws in the runner at once, as the in-process guard does, and the core
  refuses it anyway.
- **Hooks.** The core asks; an answer that comes at once is used. Otherwise a synchronous hook returns its last answer
  for the same arguments (undefined the first time) and is asked again; when the new answer differs the core redraws
  (`host.refresh`). `whenAnswered(extension, timeoutMs)` waits for those, for the session-start path. A tool's `run` is
  typed `unknown` but may return a promise, so it's treated as `either`.

## 11. Keeping it in step with the API

- `HOST_METHODS` is typed `{ [K in keyof ExtensionHost]: … }` and `EXTENSION_METHODS` by every function path in
  `Extension`. Adding a host member, hook or callback to `index.ts` without an entry, giving one the wrong number of
  arguments, or changing whether it returns a promise, fails `npm run typecheck`.
- `packages/core/src/extension-protocol.test.ts` builds a real host and fails if any member has no entry, and checks the
  tables' uses against `HOST_USES`, `FREE_HOST_CALLS` and `FIELD_USES`.
- `packages/extension-api/protocol.test.ts` round-trips one of each kind of message through a line and checks the
  validator refuses malformed ones with the right code.

## 12. A short session

```jsonc
// extension → core
{"jsonrpc":"2.0","id":1,"method":"kothar.hello","params":{"protocol":1,"manifest":{"id":"weather","version":"1.2.0","api":1,"uses":["tools","network"]},"extension":{"id":"weather","name":"Weather","description":"…","enabledByDefault":false,"tools":[{"name":"forecast","description":"…","inputSchema":{"type":"object"},"offered":true,"run":true}]}}}
// core → extension
{"jsonrpc":"2.0","id":1,"result":{"protocol":1,"granted":["tools","network"],"values":{},"storageDir":"/…/extensions/weather","now":"2026-12-19T10:00:00.000Z","debug":false}}
{"jsonrpc":"2.0","id":"c1","method":"extension.tools.run","params":{"item":"forecast","input":{"city":"Oslo"},"call":{"caller":{"id":"a","name":"A","engine":"claude-code"},"values":{}}}}
// extension → core: a call outside its grant
{"jsonrpc":"2.0","id":2,"method":"host.send","params":{"chatId":"a","text":"Snowing"}}
{"jsonrpc":"2.0","id":2,"error":{"code":-32001,"message":"Weather needs an update: it sends messages without asking to…","data":{"method":"host.send","use":"sendMessages"}}}
// extension → core: the tool's answer
{"jsonrpc":"2.0","id":"c1","result":"Snow, −4 °C"}
```

## Decided for step 2

The open questions step 1 left, as Bill answered them ([the plan](plans/out-of-process-extensions.md#decided-for-step-2)):

1. **Synchronous members:** a snapshot for host reads and an awaited session-start path (§10).
2. **Errors from void calls:** not awaited; reported later as a background error, Debug mode only unless it needs the
   user.
3. **`onStart`/`onStop`:** every start gets `onStart`; a stop for idling gets `onStop`.
4. **`provide`/`use` across processes:** async and JSON-only. Accepted.
5. **`toolsPending`, `contextInstructions`, `needs`:** keep working without a use. Requiring one is a later, versioned
   change.
6. **Event subscriptions:** from the hello, cached per installed version; no manifest field.
7. **Large values:** 32 Mi code units per line stays.
