# Extension protocol: core ↔ extension process

**Status: spec only (step 1 of [plans/out-of-process-extensions.md](plans/out-of-process-extensions.md)).** Nothing in
Kothar speaks this yet: extensions still load inside the core's process, and nothing here changes how the app
behaves. This page is what steps 2–8 build to.

The source of truth is [`packages/extension-api/protocol.ts`](../packages/extension-api/protocol.ts), imported as
`@kothar/extension-api/protocol`. It holds the message types, the method tables and a small validator, imports nothing
but the API's own types, and is MIT like the rest of the API package, so an extension (or a port to another language)
can use it without the core. Where this page and the file disagree, the file wins.

## 1. Transport

- **One process per extension**, started by the core through the `Machine` (design rule 6), on demand.
- **A local socket.** The core listens on a Unix domain socket (a named pipe on Windows) made for that one process and
  passes its path as `KOTHAR_EXTENSION_SOCKET`; the process connects to it. Without that variable the process speaks
  on its **stdin/stdout** instead (development, and runners that can't open sockets). Either way, stderr is the
  process's log: the core captures it, tagged with the extension's id, for the Activity and Debug views. With stdio,
  nothing but protocol lines may go to stdout.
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
 │ ──────────▶  held calls, in order (the call that woke it first)
 │ ◀─────────▶  host.* requests / extension.* requests, $/progress, $/cancelRequest
 │ ──────────▶  extension.onStop (only when the user turned it off)
 │ ──────────▶  kothar.shutdown            ◀──────────── result null
 │  closes the connection; the process exits (stopped after a grace if not)
```

- **The hello comes first.** Until the core has answered it, either side answers any other request with NotReady.
  After `kothar.shutdown` is answered, the same.
- **The core holds calls while a process starts.** The first call that needs a stopped extension (a tool call, an
  event it has a hook for, a panel opening) waits in the core until the hello is answered, then goes first. The caller
  only sees a slower first call.
- **Idle shutdown** (step 5): no call in flight, none held, no open panel and not `background` for 60 s → the core
  sends `kothar.shutdown`. This is not `onStop`; see Open questions.
- **A crash** (the process exits or the connection drops without a shutdown) fails every request in flight on both
  sides with InternalError; the core marks the extension errored and restarts it on the next call, up to a crash-loop
  cap.

## 4. Handshake

`kothar.hello` (extension → core), `HelloParams`:

| Field | |
|---|---|
| `protocol` | `PROTOCOL_VERSION`, now 1. It moves with the manifest's `api`. |
| `manifest` | `{ id, version, api: 1, uses, background? }`: what the process was built as. The core checks it against what the user approved: same id and version, `uses` no wider. |
| `manifest.background` | Exempt from idle shutdown (a watcher or poller). The confirm shows it as a "Runs in background" tag. Not yet in `ExtensionManifest`; step 5 adds it there. |
| `extension` | The default export as data, `Described<Extension>`: every function replaced by `true`. The core learns the settings, panels, tools and which hooks and callbacks exist without running anything, and keeps the last one per installed version so it knows what a stopped process should wake for. |
| `runtime` | `{ name, version? }`, such as `{ name: 'node', version: '26.1.0' }`, for logs. |

Answer, `HelloResult`: `protocol`; `granted` (the approved uses, which the core now enforces; never wider than the
manifest's); `values` (global settings, defaults filled in); `storageDir` (`host.storage.dir`); `home` (only when
`files` is granted); `now` (the core's clock, ISO); `debug` (Debug mode is on).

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
| `storage` | `host.storage.read { name }`, `.write { name, text }`, `.append`, `.remove`, `.list { folder }`. `dir` comes in the hello. |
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
wire method with its use. The uses are exactly today's `HOST_USES` and `FREE_HOST_CALLS` (`extensions.ts`); a test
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

How each side bridges these is step 2's main decision (Open questions).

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

## Open questions for step 2

1. **Synchronous members (§10).** Options: (a) the runner keeps a snapshot the core pushes (chats, values, toggles,
   prompts) and answers sync reads from it, sending sync writes as notifications; (b) a blocking bridge in the runner
   (a worker thread with `Atomics.wait`), which works only for Node; (c) API 2 makes them async. For sync hooks the
   core can't block either: it could cache each answer and refresh it asynchronously (`statusLine`, `needs`,
   `shown`), but `transformMessage`, `turnOptions`, `toolsFor` and `instructions` sit on a session's start path and
   would need that path to await. Lean: (a) for host reads plus making the session-start path await hooks; (b) only
   as a fallback for the in-process transport.
2. **Errors from void calls.** `host.send` and friends throw synchronously today (a chat that's gone). Sent without
   waiting, the error arrives later. Report it through `host.error`, or await every write?
3. **`onStart`/`onStop` versus idle shutdown.** Does a process woken on demand get `onStart` each time, and one stopped
   for idleness `onStop`? Extensions with background work in `onStart` (summaries) assume they run once per launch.
4. **`provide`/`use` across processes.** A provided API becomes a list of method names called by RPC: only JSON in
   and out, every call async. Fine for today's providers (`research`, `notes`)? Waking the provider for a `use` call
   follows the same hold-the-call rule.
5. **Uses the in-process guard doesn't check.** `toolsPending`, `contextInstructions` and `needs` need no use today
   (`FIELD_USES` skips them). The protocol puts them under `tools`, `instructions` and `setup`; enforcing that at step
   6 could refuse a published extension that has one without listing the use. Grandfather, or add them to
   `FIELD_USES` first?
6. **Event subscriptions.** This spec takes them from the hello's `Described<Extension>` (which hooks exist), cached
   per installed version, rather than a new manifest field. Before an extension's first run the core knows nothing,
   so it runs it once when turned on. Good enough, or should the manifest declare them?
7. **Large values.** Tool frames' html and chat logs can be megabytes. One line is fine up to 32 Mi code units; is
   that the right cap, or should `host.read` page?
