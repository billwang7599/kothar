# Out-of-process extensions: a local RPC, on-demand, no restart

**Status: approved. Step 1 (the protocol spec and schema) is [extension-protocol.md](../extension-protocol.md). Step 2
(the runner and the core's side, in-process, behind `KOTHAR_EXTENSION_RPC=1`, off by default) is built; see "Decided
for step 2" below. Step 3 (no restart for panel-only extensions, behind the same setting) is built; see "What step 3
built". Step 4 (those extensions in processes of their own, behind the same setting) is built; see "What step 4
built".** This turns Bill's idea — the core as a local server that
extensions call, a permission handshake on enable, and no app restart on install/update/toggle — into a decided,
phased plan. It builds on [core-architecture.md](core-architecture.md) (why we don't rewrite the core in Rust, and the
high-level case for out-of-process extensions) and does not repeat it.

## The goal in one line

Each community extension runs as its own process, started only when something calls it and stopped when nothing does,
talking to the core over a small local RPC. That buys: no restart to install/update/turn on or off, crash isolation,
any-language extensions, a permission wall that is enforced and not just promised — and **~0 cost while idle**.

## What's true today (so we reuse, not reinvent)

1. **Extensions load inside the core's Node process** (`packages/core/src/community-import.ts`, `await import(main.mjs)`).
   The *only* reason install / update / turn-on needs a restart is that Node caches modules: the core can't cleanly
   drop and reload code in its own process. Turning an extension *off* already stops its hooks at once
   (`extension-switches.ts`) — the code just lingers until restart.
2. **The visual surface is already data, not code.** Panels, `settingsView`, note views and message details are
   serialized `ExtensionView` trees the core sends to the UI over the WebSocket (`extension.panel`,
   `extension.marketView`, `settingsView`, …). **The UI never runs an extension's code.** So once an extension's code
   lives in its own process, the UI needs no reload — the core just re-asks the process for the view and rebroadcasts
   it.
3. **Permissions already exist.** A manifest lists `uses: ExtensionUse[]`; `guardHost` wraps the host so a call the
   manifest didn't list throws, and `nodeUsesOf` statically scans `main.mjs` before import. This is a *soft* guard in a
   shared process. Out of process it becomes a *hard* wall: the core simply refuses any RPC method outside the grant.
4. **The host surface is the contract.** `@kothar/extension-api`'s `ExtensionHost` (~70 methods) and the `Extension`
   hooks are exactly the messages we'd serialize. `HOST_USES` and `FREE_HOST_CALLS` are already the authorization
   table. We move an interface we already have across a pipe.

These four facts make the change far smaller than it sounds: we are mostly relocating existing code behind a boundary
that already has a schema and an ACL.

## 1. Transport and wire format

**Decision: newline-delimited JSON-RPC over a local socket** (Unix domain socket on macOS/Linux, named pipe on
Windows), with **stdio as the dev/fallback transport**. Not gRPC. Not REST.

| | JSON-RPC over socket/stdio (**pick**) | gRPC | REST |
|---|---|---|---|
| Author setup | none — read/write JSON lines | protoc + generated stubs + build step | none, but wrong shape |
| Any language | yes, trivially | yes, but each needs codegen | yes |
| Streaming (deltas, progress) | yes, via notifications | yes, native | no — one request/one response |
| Debuggability | human-readable on the wire | binary; needs tooling | readable |
| Already in the repo | yes — `adapters/rpc.ts`, `onJsonLines`, ACP | no | no |
| Per-call cost | ≈1.2 µs serialize + socket hop (<1 ms) | slightly less on the wire | n/a |

Reasons: our replies **stream** (text deltas, tool output, progress), so REST is out. gRPC's real wins — a typed
schema and a smaller/faster wire — don't matter here: the profile in core-architecture.md shows serialization is
~1.2 µs, nothing next to seconds of model time, and we keep calls coarse (budget **< 1 ms per host call**, stream
instead of chattering per token). gRPC's costs land exactly on the thing we most care about: `protoc`, generated stubs
and a build step are friction for extension authors and fight the "any language, minimal setup" goal. JSON-RPC is the
model MCP, LSP and our own engine adapters already use, so authors already know the shape and we already have the code
(`rpcClient`, `onJsonLines`, `adapters/acp.ts`).

**Shape of the protocol** (the serialized `@kothar/extension-api`):

- **Requests** core → extension: lifecycle hooks (`onTurnCompleted`, `onChatCreated`, `onPermissionRequested`,
  `panels[].render`, `tools[].run`, …), each a method with JSON params, returning a result or an error.
- **Requests** extension → core: host methods (`host.read`, `host.note`, `host.complete`, `host.createChat`, …).
- **Notifications** both ways for fire-and-forget and streaming (progress, `host.refresh`, event fan-out).
- **Framing**: one JSON object per line (`onJsonLines` already handles U+2028/U+2029 safely).
- **Versioning**: the manifest's existing `api: 1` is the schema version; the handshake exchanges it so a newer core
  and an older extension can still talk or fail cleanly.

**Why not a message queue / broker.** A broker is itself a process that must be running — it reintroduces the idle
cost we're trying to remove, and adds a dependency and failure surface. A queue also does **not** stop an idle
extension; a parked consumer is still a live process. The idle-cost win comes from **start-on-demand + idle-shutdown
with the core as the mailbox**, not from a queue. The core already owns every chat, the WebSocket and the engine
sessions; it is the natural router. It buffers the first call while a process boots and routes everything after. No
second daemon.

## 2. Process layout

**Decision: one process per extension, started on demand and stopped when idle.** A shared host is a *later, measured*
optimisation for the JS paved path only — not the default.

Three layouts, compared:

| Layout | Idle cost | Crash blast radius | Permission isolation | Any language |
|---|---|---|---|---|
| **Process per extension** (**pick**) | ~0 (idle ones are stopped) | one extension | per-process, hard | yes |
| One shared extension host | one live process always | **all extensions at once** | shared memory — weak | **no** — one runtime only |
| Hybrid: shared by default, isolate on request/crash | one live host + extras | all sharing the host | mixed | only JS in the host |

Why process-per-extension wins once on-demand lifecycle is in place:

- **The shared host's one advantage is memory**, but idle-shutdown removes it: a stopped extension costs **0**, not
  "shared RAM". The saving only exists when many extensions are active *at the same time*, which is rare.
- **A shared host can't host "any language."** A Node host runs only Node/JS extensions. Bill wants Python/Rust/etc.,
  so a shared host would need one host per runtime anyway — at which point it isn't really shared.
- **A shared host couples crashes and weakens the permission boundary**: one extension's bug or capability escape sits
  in the same address space as every other extension's data. Per-process makes the boundary a real security boundary,
  which is the whole point of a safe marketplace.

The "hybrid (shared by default)" that the brief raises is the right *idea* with the default flipped: we start from
**isolated**, and add an **opt-in shared Node host** for lightweight trusted JS extensions *only if* measurements
(Phase 5) show that cold-start or simultaneous-warm memory is a real problem. That keeps the simple, safe default and
earns the complexity only with evidence.

## 3. On-demand lifecycle (Bill's core concern: ~0 cost when unused)

**Nothing starts at launch.** The core starts an extension's process on the **first thing that needs it**:

- a tool call the extension provides,
- a subscribed event firing (see below),
- or one of its panels / settings views opening.

The core **holds that first call** until the process has booted and finished the handshake, then delivers it. The core
is the mailbox; the caller just waits a little longer on a cold first call.

**Stop when idle.** After an **idle timeout (propose 60 s)** with *all* of: no in-flight or queued calls, no open
panel for this extension in any window, and no live subscription that must keep it awake — the core stops the process.
A blocked-on-socket process uses ~0% CPU in the meantime, and a stopped one uses 0 memory.

**Events and waking.** `uses: 'events'` is coarse today (all events). For on-demand we need the core to know *which*
events an extension cares about **while its process is down**, so it can decide whether to wake it. So:

- The manifest/handshake declares the **event kinds the extension subscribes to**; the core persists them.
- A subscribed event wakes the process, which handles it and then idles out again. During active use, calls and events
  arrive inside the 60 s window, so the process stays naturally warm; when the user goes quiet, it shuts down.
- Subscriptions do **not**, by themselves, pin a process awake. An extension that only adds a tool and a panel never
  wakes unless its tool is called or its panel opened — **zero cost at idle**, which is exactly the goal.

**Long-running extensions.** A watcher, timer or poller that must keep running declares it in the manifest
(`background: true`, or a capability such as `"background"`). Only these are exempt from idle-shutdown, and the confirm
popup shows it as a tag: **"Runs in background."** Everything without that tag is safe to stop.

**Built-ins are unaffected.** Home, Memory, Plan, Skills, MCP, Processes, Reconnect stay in-process (they're part of
the core's trust base, some run hot on every message, and they gain nothing from isolation). The task's "built-in parts
stay as they are" holds.

**Lifecycle, crash, logs:**

- **Start through the `Machine`.** The core spawns each extension process via `Machine`, exactly as engine sessions are
  started (design rule 6). This keeps "adapters/core start processes only through a Machine" intact and leaves the door
  open to **sandboxing an untrusted extension's process** with the same macOS profile engines use. An extension's own
  `host.spawn` / `host.run` already go through the Machine.
- **Crash isolation.** If a process exits unexpectedly, the core marks the extension errored in its Settings row and
  sidebar tab, fails any in-flight calls with a clear error, and (in Debug mode only, per the Debug-mode rule) shows
  the detail; otherwise it retries silently on the next call. A **crash-loop cap** (e.g. 3 crashes in a short window)
  stops auto-restart and surfaces the error for the user.
- **Logs.** The child's stdout/stderr are captured by the core, tagged with the extension id, and surfaced in the
  Inspector's Activity / Debug view — good error forwarding from day one (the risk core-architecture.md flagged).

## 4. Permission handshake and grant model

The pieces already exist; we make them a wall and surface them as tags.

- **Declared at install/enable.** The manifest's `uses` are shown before install today. Keep that. On turn-on, Kothar
  shows the confirm popup with the asks as **short tags**, not a block of text — e.g. `Files`, `Network`, `Run
  commands`, `Read chats`, `Send messages`, `Models`, plus `Runs in background` when set. (`EXTENSION_USES` already
  maps each `use` to a human phrase for the hover/explanation.)
- **Granted at process start.** On the handshake, the core hands the process its **granted capability set**. From then
  on the process reaches the core *only* through RPC, and the core's RPC server refuses any method outside the grant —
  `HOST_USES` and `FREE_HOST_CALLS` become the server-side ACL. This is the existing `guardHost` logic, moved to the
  boundary and made hard: a gap is now caught by the core, not trusted to a static scan.
- **Enforced, not scanned.** We keep the static `nodeUsesOf` scan as a courtesy for honest TS authors, but it is no
  longer load-bearing: the real enforcement is per-call at the RPC boundary, and for an isolated process we can later
  back it with OS sandboxing (no network capability → the process can't open a socket at all).
- **Updates that ask for more.** Already handled in spirit by `communityChanged`: an update whose `uses` grew turns the
  extension off and asks the user to re-enable, now showing the **new** tags highlighted. An update whose `uses` are
  unchanged (code-only) needs **no prompt and no app restart** — the core just stops the old process and the next call
  starts the new code. That is a concrete, visible win of this whole change.
- **Runtime "ask for more" (future).** Optionally, a running extension could request a capability it didn't declare;
  the core pops a confirm and, if granted, widens the grant for that process. Not needed for v1.

## 5. UI: no restart, hot-swap by default

Because panels and settings views are already serialized `ExtensionView` data (fact 2):

- **Install / update / turn on / off applies immediately.** When a process starts, restarts or is replaced by new
  code, the core re-asks it to render any **open** panels/settings views and rebroadcasts them; the UI re-renders from
  the new data. The user sees the panel briefly show a light "reloading…" state, then the new view. **No `⌘R`, no app
  restart.**
- **`⌘R` stays as a manual fallback** (reconnect the WebSocket, refetch state), not a requirement.
- **The one thing still tied to the app:** genuinely new *view node types* or core UI widgets ship with Kothar, not
  with an extension, so adding a brand-new kind of widget still needs an app update. Unchanged and rare. The handful of
  UI defaults that know extensions by id (Home's icon, Inspector's hidden Activity icon) are app-side and unaffected.
- **Replace the "Restart Kothar to apply" path** (`restart.tsx`, `RestartNotice`, `restartState`) for community
  extensions with the immediate apply + lightweight "reloading <name>…" indicator. Keep a restart path only for the
  rare change that truly needs one.

## 6. Performance: must not regress the baseline

Per the standing performance rule, add these to the measured baseline, so a regression **fails the check**:

- **Cold-start time per extension** — first-call latency = spawn + handshake + first RPC result — measured for a **Node
  extension and one other language** (Python) to prove the contract is language-neutral.
- **Idle CPU** with N extensions enabled — expected ~0% (a process blocked on a socket does not poll); a non-zero
  reading is a regression (something is busy-waiting).
- **Memory with N extensions on** — at idle it should be ~0 added (idle ones are stopped); measure the warm footprint
  of one active extension and of a `background: true` extension that stays up.
- **Per-call round-trip overhead** — hold to the **< 1 ms** budget from core-architecture.md.

Estimated cost: per-call ≈1.2 µs serialize + socket hop (tens-to-low-hundreds µs under load) — invisible against
seconds of model time. Cold start is a one-time tens-to-low-hundreds of ms on the first call, hidden by holding that
call; show a spinner only if it exceeds a small threshold. Steady-state idle cost for every non-background extension:
**≈0 CPU, 0 memory** — which is the outcome Bill asked for.

## 7. Phased, stacked PRs (smallest useful first, each gated)

Each phase is a separate stacked PR with a go/no-go gate; we stop if a gate fails. This refines Phases 1–3 of
core-architecture.md.

1. **Protocol spec + schema (doc/types only).** Write the wire protocol: method list = serialized host API, hook list
   = core→extension requests, `HOST_USES`/`FREE_HOST_CALLS` = the RPC ACL, `api: 1` = schema version. No behaviour
   change. *Gate: review.*
2. **Host runner + in-process transport.** Build the runner and the RPC-proxy `host`, but run it in the same process
   over an in-memory pipe (no real process yet). *Gate: the full extension test suite passes unchanged and per-call
   overhead < 1 ms.*
3. **No-restart for panel-only extensions.** The first user-visible win: an extension that only adds panels / commands
   / tools (no hot events, no background) installs, enables, updates and hot-swaps its views **with no app restart**,
   because the runner loads it, not the import-cached core. *Gate: toggle and update one such extension live, views
   update, nothing else restarts.*
4. **One extension in its own OS process (behind a flag), via `Machine`.** Move one low-risk community extension out;
   add crash detection + restart and log forwarding. *Gate: kill the process → Kothar survives → it restarts; no
   latency regression; tests green.*
5. **On-demand lifecycle + idle shutdown + `background` tag + perf-baseline additions.** Start-on-first-call,
   stop-after-idle (60 s), the `background: true` manifest flag and its "Runs in background" confirm tag, and the new
   perf metrics wired into the gate. *Gate: idle CPU ~0% and idle memory ~0 with several extensions enabled; a
   background extension stays up; first-call latency within budget.*
6. **Capability hard wall + handshake grant + "update asks for more".** Enforce `uses` at the RPC boundary, show grants
   as tags, re-confirm on a `uses`-growing update, silent hot-restart on a code-only update. *Gate: a deliberately
   hostile test extension cannot exceed its declared capabilities and cannot take down the core.*
7. **Roll the rest out; retire the restart path.** Move the remaining community extensions (Git, Notes, Artifacts,
   Bookmarks, Research, Podcast, Account rotation; themes are data and need nothing), remove "Restart Kothar to apply"
   for community-extension changes, keep built-ins in-process. *Gate: every extension's existing tests pass unchanged.*
8. **(Gated / future) Any-language proof + optional shared Node host.** A minimal Python example extension speaking the
   protocol, with author docs; and the shared-Node-host optimisation **only if** Phase 5 shows warm-memory or
   cold-start is a real problem. *Gate: evidence.*

## 8. Migration and compatibility

- **Most extensions need no code change.** They keep the same `@kothar/extension-api` surface; a host runner loads
  `main.mjs` in a child process and bridges the API to RPC. The author still writes an `Extension` default export; the
  `host` it receives is an RPC proxy with the same shape.
- **The API package stays the author-facing contract.** We add the runtime (socket connect + proxy host); the types are
  unchanged, so TS stays the paved path.
- **Keep in-process loading working behind a flag** through the rollout, flipping extensions one at a time (Phase 4
  onward), so nothing breaks mid-move and each step is measured.
- **Built-ins stay in-process** unless a strong reason appears (trust base, hot per-message work, no isolation benefit).
- **Themes** are data, not code — unaffected throughout.

## Decided for step 2

Bill's answers to step 1's open questions. Not to be reopened without him.

1. **Calls that answer at once today.** The core pushes the runner a snapshot of what extensions read often
   (`kothar.snapshot`: chats, global instructions, home, each only with its use) and keeps it fresh; synchronous reads
   are answered from it. The session-start path waits for extensions' answers to synchronous hooks, with a timeout:
   `whenAnswered` (2 s) is built; step 4 calls it there, since in-process every answer comes at once.
2. **Writes that fail.** Writes that return nothing don't wait (`ONE_WAY_HOST_METHODS`, sent as notifications). One
   that fails is reported later as a background error (`host.error` with `retrying`): shown only in Debug mode,
   otherwise logged; one that needs the user still shows.
3. **Start and stop steps.** An extension woken on demand gets `onStart` each time it starts, and `onStop` when it's
   stopped for idling, as when the user turns it off.
4. **Calls between extensions** (`provide`/`use`) are async and JSON-only. Accepted.
5. **The three hooks that need no use today** (`toolsPending`, `contextInstructions`, `needs`: `FIELD_USES` skips
   them) keep working without one, so no published extension breaks. Requiring their uses is a later, versioned change
   (a new `api`), not part of step 6's wall.
6. **Events an extension wants** come from the hello (which hooks its `Described<Extension>` has), cached per installed
   version. No new manifest field.
7. **32 MiB per message** stays the cap.

What step 2 built (`packages/extension-api/rpc.ts`, `runner.ts`; `packages/core/src/extension-rpc.ts`):

- The runner serves an extension's default export: hello, a `host` of the same shape built from `HOST_METHODS`, and the
  core's calls into its hooks by wire method. The core's side is an `Extension` the rest of the core uses unchanged.
- The core checks every host call against the grant (PermissionDenied, in the in-process guard's words); the runner
  also refuses an ungranted call at once, where the extension's code expects the error.
- Start on the first call (held until the hello), stop after 60 s idle (not with `background: true`), start again on
  the next call. This is a first cut of step 5's lifecycle; open panels don't keep it awake yet.
- Over the in-memory pipe a synchronous call is answered synchronously, so any synchronous read works. Over a
  connection that answers later (step 4) only the snapshot's reads do; a synchronous hook gets its last answer for the
  same arguments and is asked again. **Before step 4, the snapshot must cover the rest of the synchronous reads** (chat,
  read, messages, spaceValues, toggled, prompt, extensionEnabled, storage, time words, estimateTokens), or a runner
  must read its own storage files.
- The snapshot is checked at most once per turn of the event loop and again after the extension's own writes; a change
  made by someone else during one of its hooks shows from its next call.
- Gate: the full suite passes with `KOTHAR_EXTENSION_RPC=1` (every community extension the tests load runs behind the
  protocol). A hook plus one host call costs ~5–8 µs in a burst; the first call of a burst with 300 chats, ~140 µs.

## What step 3 built

`packages/core/src/extension-hot-swap.ts`, wired into `extension-switches.ts`; only with `KOTHAR_EXTENSION_RPC=1`.

- **Which extensions qualify** (`swapBlocker` in `extension-rpc.ts`): from the described extension (the hello's
  `extension`) and the manifest. Its hooks may only be those under the `panels`, `commands`, `tools`, `settings` and
  `setup` uses, plus `onStart`/`onStop`. Not: any `events` hook (`onDependencyChanged` included), `readChats`,
  `permissions`, `transforms`, `instructions`, `mcpServers` or `memory` hooks, `migrateSettings` (it runs as Kothar
  loads), chats of its own, or `background: true`. Every other extension keeps the restart notice, as before.
- **Turning one on** imports its approved `main.mjs` (by file time and content hash, so new files are new code) behind
  the protocol and puts it in place of the stub. Until it's in, its Settings row says "Starting…" and the restart
  notice leaves it out. If the import fails it shows the load error; if it turns out not to qualify, it waits for a
  restart as before.
- **An update** still turns it off until the user turns the new files on (approvals are unchanged; step 6 makes a
  code-only update silent). Turning it on then stops the old instance (its stop step, spawned processes, what it
  provided, its runner), starts the new one, and draws its open panels, cards and settings view again from it. A
  reinstall of files the approval still covers replaces the running code at once.
- **Turning one off** (or the Community extensions switch) stops it and closes its runner; it no longer counts as
  loaded, so no restart waits to stop it. On again with the same version runs the code already loaded.
- **Left for later:** Node keeps every imported module, so an old version's code stays in memory (not running) until
  Kothar quits; step 4's own process ends that. The snapshot gap step 2 named isn't needed here (in-process, every
  synchronous read is answered at once); it stays a step 4 prerequisite.
- Gate: `extension-hot-swap.test.ts` turns on, updates, toggles and uninstalls a panel extension live, sees its open
  panel draw the new version, and checks no restart notice ever names anything and another extension isn't imported
  again.

## What step 4 built

`packages/core/src/extension-process.ts` and `@kothar/extension-api/node-runner`; only with `KOTHAR_EXTENSION_RPC=1`.

- **Which extensions:** the ones step 3 swaps (panels, commands, tools, settings, setup, start and stop steps), plus
  those with `background: true` (`processBlocker` in `extension-rpc.ts`). The rest (hooks on every turn, event or
  session) stay in Kothar's process behind the in-memory pipe, as in step 2, until step 7: their synchronous hooks
  would get a stale answer.
- **What it is, without running it in Kothar:** the first time a version loads, Kothar starts its process only to hear
  its hello, checks it as it checked an import (id, settings, icons, uses), and keeps the described extension in
  `<garage>/extension-hellos/<id>.json` by its files' time and contents. Later launches start nothing until something
  calls it. A load error comes back from the runner's stderr (`KOTHAR_LOAD_ERROR`), with its code, so a missing package
  still reads as one.
- **A process per start,** through the `Machine` (`process.execPath`, Electron's as Node in the desktop app): a fresh
  socket in a private folder (a named pipe on Windows), one connection only, the runner's files stripped to plain
  JavaScript once per version of the runner, in a private temp folder (TypeScript would load Node's type stripper in
  every process, ~10 MB more). It
  starts on the first call, held until the hello; stops after 60 s idle unless `background: true`; and an update, turning
  it off, or Kothar quitting (`core.close`) ends the process, so an old version's memory goes with it. A process that
  doesn't say hello within 15 s, or a stop step or shutdown that takes over 2 s, is ended anyway.
- **The instant-read gap is closed:** synchronous host reads block the extension's own thread (a second thread does the
  socket) until Kothar answers, up to 5 s, then throw a clear error. The snapshot stays as a fast path. On Kothar's
  side, a synchronous hook still gets its last answer and is asked again; an MCP request waits (up to
  `SESSION_HOOK_TIMEOUT_MS`) only for tool lists asked for the first time, so a session's first tool list has the
  extension's tools and later ones never wait.
- **Crashes:** a process that dies fails the calls in flight and starts again on the next call; three crashes in a
  minute stop that, and calls say why until the user turns it off and on.
- **Measured** (`node bench/perf/extension-process.ts`, kothar-ci, Linux x64, Node 26, three runs, the machine busy
  with other jobs): first use ~40 ms (34–52); one idle running extension ~62 MB resident, ~19 MB of its own (Node
  itself is ~45 MB resident, ~10 MB its own); a warm call ~50–70 µs, ~75–85 µs with a synchronous read, against ~5 µs
  and ~9–10 µs in Kothar's process. All well inside the < 1 ms per call budget.
- **Left for later:** idle shutdown doesn't yet wait for an open panel (step 5); logs go to Kothar's log, not yet the
  Activity view; no sandbox for the process yet; the perf gate doesn't run the measure yet (step 5).

## What step 5 built

- **An open panel keeps its extension awake** (`packages/core/src/panel-holds.ts`, `keepAwake` on the connection). A
  window holds a panel when it asks for its view (`extension.panel.get`) and lets go with `extension.panel.close`: the
  right sidebar's tab, a dock, a popup and a header popover send it as they close or show something else, each with its
  `place`, as one window can show a panel in two places (a dock panel is a sidebar tab too). Held per window and place,
  by its socket: one that closes, crashes or loses its connection lets go of everything at once, and a removed
  chat's panels are let go too. While any window shows any of its panels the idle stop doesn't run; once none does, a
  whole idle time (60 s) starts from then. Holding starts nothing: drawing the panel does. A swapped-in version hears
  what's shown on its redraw. With `KOTHAR_EXTENSION_RPC` off the window still says when it closes a panel, and nothing
  else changes.
- **The speed check measures extension processes** (`extensions` in `bench/perf/run.ts`, from
  `bench/perf/extension-process.ts`; no browser, so it adds ~5 s a round). Baseline on kothar-ci under the perf lock,
  median of three 5-round runs: first use 38.8 ms; an idle running extension 61.2 MB resident, 19.9 MB its own, 0 ms
  CPU per second; a call 52.5 µs, 70.9 µs with an instant read; of three used once, 0 still running after their idle
  time. Each has a margin in `MARGINS` (`bench/perf/check.ts`); one left running fails at once.
- **Not yet:** a Python runner for the cold-start number in another language (step 8). The two items left out here were
  built next (below).

## What step 5 finished

- **`background` is a manifest field** (`ExtensionManifest.background`, checked by `checkExtensionManifest`; only `true`
  is kept). Before this a manifest with it was refused as having an unknown field, so no installed extension could set
  it. It travels as `uses` do: the Marketplace listing reads it from the latest release's `manifest.json`
  (`MarketEntry.latest.background`), never from the catalog, whose entries stay pointers (and whose strict check in
  every released Kothar would refuse a new field); Install from folder's check carries it; the installed extension's
  info has it (`community.background`), and so does what the user approved (`Approval.background`).
- **The "Runs in background" tag** (`BACKGROUND_TAG`) shows last, after the uses, in the install confirm, Install from
  folder, the turn-on confirm, the Marketplace's detail pane and the extension's Settings page; with the accent dot when
  the version turned on before didn't have it, and "It no longer asks for Runs in background" when an update drops it.
  It shows whenever the flag is known, whatever `KOTHAR_EXTENSION_RPC` says. While the latest release can't be read
  (offline, GitHub down, no longer listed) the Marketplace falls back to the installed manifest for an installed one.
- **An open settings view keeps its extension awake**, the same way an open panel does: `extension.settingsView.get`
  holds it for the asking window and `extension.settingsView.close` lets go; a window that closes, crashes or drops lets
  go of everything. Held per place (`place: 'market'` for a Marketplace tab the extension fills, else its Settings
  page), so closing the Marketplace over the Settings page leaves the page's hold. Only a page that shows the
  extension's own `settingsView` holds: plain settings are Kothar's to draw and save, and call nothing in its process.
  With `KOTHAR_EXTENSION_RPC` off the window still sends the close, and nothing else changes.

## Open questions (small, for during the build)

- The exact idle timeout (start at **60 s**; tune from the Phase 5 numbers).
- Crash-loop cap exact numbers.
- Whether to sandbox an isolated extension's process by default once isolation lands, or make it a per-extension tag.
