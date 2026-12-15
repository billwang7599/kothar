# Core architecture: where time goes, and how to evolve the core

**Status: plan for later. Nothing here is scheduled, and none of it should be built yet.** Quality-of-life work
(bugs, polish, flaky tests, speed) comes first. This is written so that when we do pick the work up, the measurements
and the decision are already on paper.

## The question

Should we rewrite Kothar's backend in Rust or C — as a REST server the UI and extensions call — so that memory and the
rest run faster?

**Short answer: no, not now.** Two findings drive that:

1. **The core is already fast.** Everything the core does per message is sub-millisecond to a few milliseconds.
   The expensive part of a turn is the model and engine work the core *waits on*, which is 1,000×–100,000× larger.
   Rewriting millisecond code in Rust saves microseconds nobody will feel.
2. **The good part of the idea is the extensions, not the language.** Running extensions out of their own process,
   talking to the core over a request/stream protocol, buys crash isolation, any-language extensions, and clearer
   permissions. That doesn't need Rust, and it fits our "small core" rule.

So: don't rewrite the core. Measure, and move only a proven hot spot to native code if one ever appears. Separately,
plan (for later) to move extensions out of process over a streaming protocol — not REST, because replies stream.

## Where time goes today (the profile)

**Method.** Measured on kothar-ci (Node v26.14, 8-core Linux x64), not on a Mac. Each number is the wall-clock median
of a real core/memory function run in process on synthetic chats built with the fake adapter — no models, no engines,
no network. Sizes are given in turns; a turn is a user message, three tool calls with output, and a reply, so a chat
of N turns has ≈8N log entries and ≈2N conversation messages. The largest case (2,000 turns, 16,000 log entries) is
about the size of a very long-lived space. The script lives outside the repo and is not committed; the numbers below
are the deliverable.

Per-message / per-operation core CPU (medians):

| What the core does | 500 turns (4k entries) | 1,000 turns (8k entries) | 2,000 turns (16k entries) |
|---|---|---|---|
| Build the memory view sent each message (summary tree) | 0.11 ms | 0.17 ms | 0.27 ms |
| Build the fallback window view (Memory extension off) | 0.08 ms | 0.10 ms | 0.08 ms |
| Number the whole log cold (`messagesOf`) | 0.49 ms | 0.70 ms | 1.70 ms |
| Parse `summaries.jsonl` on chat load (`openSummaries`) | 1.7 ms (1.1 MB) | 3.3 ms (2.2 MB) | 7.2 ms (4.3 MB) |
| History search, whole log, match found | 0.25 ms | 0.51 ms | 1.07 ms |
| History page for a normal scroll | 0.03 ms | 0.03 ms | 0.03 ms |
| History page scrolling all the way to the top (worst case) | 1.3 ms | 2.2 ms | 4.5 ms |
| `JSON.stringify` a 46 KB history-page message (WebSocket) | 0.027 ms | 0.027 ms | 0.027 ms |
| `JSON.stringify` a streaming burst of 10,000 text deltas | 1.3 ms (≈130 ns each) | — | — |

Two more, measured the same way:

- **Extension load / call overhead.** Extensions run in the core process today, so a host call is a direct function
  call: ≈0.5 nanoseconds. For comparison, serializing a call's arguments and result as JSON and parsing them back —
  the cheapest thing an *out-of-process* extension would add — is ≈1.2 microseconds, before any socket hop. In other
  words out-of-process extensions cost roughly 1,000× more per call than today, but that is still a microsecond, not a
  millisecond.
- **Diff building (git Changes).** Dominated by the `git diff --numstat` subprocess (≈10–40 ms); parsing its output
  is negligible. This is subprocess/I-O time, the same category as waiting on an engine, not core CPU.

**Core idle CPU.** The core is event-driven — "nothing polls" — so at idle, with no turn running, CPU is negligible.
The CPU that matters is spent during active turns and streaming, and earlier CORECPU work already cut the core's share
there from **12.9% to 6.1%** of one core. Scroll lag, when we chased it, was overwhelmingly UI render cost (React /
the window), not the core.

**What dwarfs all of the above.** A single background summary call is budgeted at 180,000 ms and realistically takes
1–5 seconds; an engine turn streams for seconds to minutes. So the core's per-message CPU (well under 1 ms to build
memory, a few ms to load a long chat) is 1,000×–100,000× smaller than the model and engine work it waits on. This is
the whole case against a rewrite: there is no CPU hot spot to chase.

## Today's split, and why a full rewrite isn't worth it

Kothar is **already** a front-end/back-end split, just both halves in TypeScript:

- The **core** is one long-running Node process (its own process in dev, inside Electron's main process in the desktop
  app). It owns machines, sessions, chats, the garage on disk, and the server.
- The **UI** is a React app that talks to the core over a WebSocket on `127.0.0.1:4317` (token and Origin checked). In
  dev it runs in a browser tab served by Vite on 4318.
- Extensions load inside the core and use a public API (`@kothar/extension-api`).

A full Rust/C rewrite of the core is the wrong trade right now:

- **No CPU to win.** See the profile. The core's work is already sub-millisecond per message. The cost of a turn lives
  in model calls and engine subprocesses, which a rewrite does not touch.
- **It's ~24,000 lines of core logic** (plus ~30,000 lines of extensions), all exercised by a large test suite. That
  is months of rewriting with no new product, and a second language to keep bug-for-bug compatible.
- **The UI and core share one set of TypeScript types** (`shared.ts`, `@kothar/extension-api`). A change on one side
  can't silently break the other today. A Rust core throws that away: every event, message and adapter interface would
  need a hand-kept schema on both sides.
- **Memory cost is model calls, not milliseconds.** The expensive thing about memory is the summary model calls (paid
  in tokens and seconds), not building the view. Rust makes the cheap half cheaper and leaves the expensive half
  exactly where it is.

## Hot-spot policy: move only what's proven, keep the rest TypeScript

If a native module is ever justified, it goes in by evidence, not taste.

**Threshold to move a piece to native code — all of these:**

1. It shows up as a **real** cost: ≥ ~50 ms on a realistic input (the profile's largest sizes), **or** it blocks the
   event loop long enough to stutter streaming (a single synchronous chunk > ~16 ms, one frame).
2. It is **CPU-bound**, not waiting on a model, an engine subprocess, the network or the disk. Native code cannot
   speed up a wait.
3. It is **hot** — run often enough that the saving matters (per message, per keystroke, per frame), not once per
   chat load.
4. A TypeScript fix (better data structure, caching, incremental work, moving it off the hot path) has been tried
   first and wasn't enough.

**Candidates ranked by the profile — and none clears the bar today:**

| Candidate | Cost now | Verdict |
|---|---|---|
| Build memory view per message | 0.27 ms @ 16k msgs | Stays TS. Three orders of magnitude under the threshold. |
| Parse `summaries.jsonl` on load | 7.2 ms @ 4.3 MB | Stays TS. Once per chat load, not hot. If it grows, cache the parse or store a compacted index — still TS. |
| History search | ~1 ms @ 16k | Stays TS. If multi-space search across huge histories ever gets slow, an incremental index (TS) comes before native. |
| Number the whole log | 1.7 ms cold @ 16k | Stays TS. Already incremental in production (cached per log array); only a cold load pays full price. |
| Diff building | 10–40 ms | Stays TS. It's the `git` subprocess; native JS wouldn't change it. |
| WebSocket serialization | 0.03 ms/msg | Stays TS. |

So the policy's practical answer today is: **nothing moves.** The table is the baseline to re-measure against later.

**How a native piece would plug in, if one ever qualifies:**

- **N-API module (preferred for a pure function.)** A small Rust crate compiled to a Node addon (napi-rs) that exports
  one function — e.g. `summarizeIndex(buffer) -> buffer`. The TS core calls it like any function; types stay in TS at
  the boundary. Best when the work is a self-contained, CPU-bound transform with small inputs and outputs. Cost:
  prebuilt binaries per platform, and native code in the build.
- **Sidecar process (for something long-running or isolatable.)** A separate binary the core talks to over a socket,
  the same shape as the extension host below. Best when the work should be killable, sandboxed, or crash-isolated
  (e.g. a heavy indexer), where paying IPC per call is fine. Worse for tiny, frequent calls.

**What stays TypeScript regardless:** the event stream, sessions and machines, chat and garage storage, the server,
adapters, instruction assembly, and anything that shares types with the UI. The core stays small and TS; native code,
if it ever lands, is a leaf the core calls — never the spine.

## Out-of-process extensions (the part worth doing later)

This is the genuinely good idea inside Bill's question, and it's a product/architecture change, not a speed one.
Today extensions load inside the core: a slow or crashing extension can freeze or take down Kothar, every extension
must be TypeScript, and an extension technically has the core's reach. Moving each extension (or group) into its own
process fixes all three.

**Design sketch:**

- **One host process per extension, or per trust group.** The core spawns an extension host; the extension runs there.
  Grouping several trusted stock extensions into one host trades a little isolation for fewer processes; untrusted
  aftermarket extensions each get their own.
- **Protocol over stdio or a local socket, not REST.** Replies stream (text deltas, tool output, progress), so the
  wire is a long-lived, two-way connection carrying JSON-RPC-style **requests** (call a host method, get a result) and
  **streams/notifications** (events in both directions) — the shape MCP and the VS Code extension host already use,
  and the shape our adapters already speak to engines. REST's one-request/one-response model is the wrong fit.
- **The wire is the public mod API, serialized.** The host surface (`@kothar/extension-api`) becomes the message
  schema: every host method is a request, every lifecycle hook (`onStarted`, `onTurnCompleted`, `onProcessesChanged`,
  …) is a notification. Nothing new to invent — we already have the interface; we move it across a pipe.
- **Capability-based permissions.** An extension declares what it uses (it already does: `ExtensionUse[]`, enforced by
  `guardHost`). Out of process, the host simply refuses requests outside that declaration at the boundary, so an
  extension can reach only what it asked for. This makes the existing guard a hard wall instead of a soft one.
- **Crash isolation and restart.** If an extension host dies, the core notes it, surfaces it in that extension's
  settings/sidebar, and offers restart. The core and every other extension keep running. A wedged extension can be
  killed without touching Kothar.
- **Any language.** Because the contract is a documented wire protocol, an extension can be written in Python, Rust or
  anything that can speak it — not only erasable TypeScript. TS stays the paved path with the typed API package.
- **Latency budget.** The profile sets the bar: a host round-trip adds ≈1.2 µs of serialization plus the socket hop
  (realistically tens to low-hundreds of µs under load). Budget **< 1 ms per host call** and keep calls coarse (avoid
  chatty per-token round-trips; stream instead). At that budget a turn's handful of host calls is invisible next to
  the seconds of model time.

**Migration path:**

- **Existing stock extensions** keep the same `@kothar/extension-api` surface; the move from in-process to a host
  process is behind that API, so most extensions need no code change — they're loaded by a host runner instead of
  `import`ed by the core.
- **Rollout in stages:** run the host in-process first (same code path, measured), then flip one low-risk extension to
  its own process behind a flag, measure, then the rest. Stock extensions must keep passing their existing tests
  unchanged.
- **Marketplace / aftermarket.** Out-of-process is what makes third-party extensions safe to install at all, so this
  is a prerequisite for the aftermarket, not a nice-to-have. Published extensions declare their capabilities and their
  language/runtime; the host enforces the declaration.

**How it fits the design rules:**

- **Small core.** The core gains a host-runner and a protocol; it loses the job of being every extension's sandbox.
  Net, the core stays about the same size and sheds risk.
- **Stock mods use only the public API.** Serializing that exact API is the whole mechanism, so this *enforces* the
  rule instead of trusting it. Anything a stock extension can't express over the wire is a finding for `findings.md`.
- **State is plain files.** Unchanged. An out-of-process extension still reads and writes its files in the garage
  through host storage calls; the files stay plain Markdown/JSON/JSONL.

**Open questions and risks:**

- **Shared types across the wire.** Today UI and core share TS types directly. A wire protocol needs a versioned
  schema and a compatibility story so a newer core and an older extension still talk. This is the main new cost.
- **Streaming back-pressure.** A fast-streaming extension mustn't flood the core; the protocol needs flow control.
- **Chatty APIs.** Any host method called per token or per frame must be redesigned to stream or batch, or the latency
  budget blows. Audit the current API for hot calls before moving.
- **Process cost.** Dozens of extensions shouldn't mean dozens of idle Node processes eating memory; grouping trusted
  extensions and lazy-starting hosts matter.
- **Debugging.** Crossing a process boundary makes stack traces and logs harder; the host needs good error forwarding
  from day one.
- **Permissions correctness.** The boundary is now a security boundary; the capability check has to be complete, since
  a gap is an escape rather than a bug.

## Phases, with go/no-go (nothing scheduled)

Each phase is gated on a measurement, and we stop if the gate isn't met.

- **Phase 0 — Keep the baseline honest (cheap, ongoing).** Re-run this profile when histories or memory grow, or when
  someone reports slowness. **Go to native work only if** something crosses the hot-spot threshold (§ Hot-spot policy).
  Expected result: it doesn't, and nothing moves.
- **Phase 1 — Out-of-process extension host, in-process first.** Build the host runner and wire protocol, but run the
  host inside the core process. **Go/no-go:** the full extension test suite passes unchanged, and per-call overhead
  stays under the 1 ms budget. If either fails, stop and fix the protocol before going further.
- **Phase 2 — One extension in its own process, behind a flag.** Move a single low-risk stock extension out. **Go/no-go:**
  crash isolation demonstrably works (kill the host, Kothar survives, restart works), no user-visible latency
  regression, tests green. If not, it stays in-process.
- **Phase 3 — Roll out and open the door.** Move the rest, make capability enforcement a hard wall, and only then ship
  the aftermarket marketplace on top. **Go/no-go:** a deliberately hostile test extension can't exceed its declared
  capabilities and can't take down the core.
- **Native modules — only on demand.** No phase of its own. If and when Phase 0 flags a real hot spot, add exactly one
  N-API module or sidecar for it, prebuilt per platform, and re-measure. Never pre-emptively.

## In one line

The core is already fast and already split; don't rewrite it in Rust. Keep measuring, move a piece to native only if
it ever proves to be a real CPU hot spot, and invest instead in moving extensions out of process over a streaming
protocol — which buys isolation, any-language extensions and a safe marketplace, and needs no rewrite.
