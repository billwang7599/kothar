# Out-of-process extensions: a local RPC, on-demand, no restart

**Status: approved. Step 1 (the protocol spec and schema) is [extension-protocol.md](../extension-protocol.md); nothing
else is built yet.** This turns Bill's idea — the core as a local server that
extensions call, a permission handshake on enable, and no app restart on install/update/toggle — into a decided,
phased plan. It builds on [core-architecture.md](core-architecture.md) (why we don't rewrite the core in Rust, and the
high-level case for out-of-process extensions) and does not repeat it.

## The goal in one line

Each community extension runs as its own process, started only when something calls it and stopped when nothing does,
talking to the core over a small local RPC. That buys: no restart to install/update/turn on or off, crash isolation,
any-language extensions, a permission wall that is enforced and not just promised — and **~0 cost while idle**.

## What's true today (so we reuse, not reinvent)

1. **Extensions load inside the core's Node process** (`packages/core/src/extensions.ts`, `await import(main.mjs)`).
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

## Open questions (small, for during the build)

- The exact idle timeout (start at **60 s**; tune from the Phase 5 numbers).
- Whether event subscriptions are declared in the manifest or learned-and-cached from the last run (lean: declared, so
  the core can wake a stopped process deterministically).
- Crash-loop cap exact numbers.
- Whether to sandbox an isolated extension's process by default once isolation lands, or make it a per-extension tag.
