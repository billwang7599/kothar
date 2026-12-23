# Contributing

How to run, test and change Kothar. What it does for users is in [README.md](README.md); the website's design system
is in [website/DESIGN.md](website/DESIGN.md). The app's look and taste are in
[packages/ui/DESIGN.md](packages/ui/DESIGN.md), and how its views are laid out, with the checklist every UI PR runs, in
[packages/ui/PATTERNS.md](packages/ui/PATTERNS.md).

## Running from source

Needs **Node 26+** and macOS for the full app (core and UI also run on Linux, as in CI; sandboxing is macOS-only).

```sh
npm ci
npm run dev       # core on ws://127.0.0.1:4317, UI on http://localhost:4318, in a browser tab
npm run desktop   # builds the UI, then opens the Electron app
```

`npm run dev` uses your real main folder (`~/Library/Application Support/Kothar/`). Keep it apart with
`KOTHAR_GARAGE=/tmp/k/main KOTHAR_WORK=/tmp/k/work npm run dev`. The desktop app uses the same ports, so quit Kothar
or move the dev copy with `KOTHAR_PORT`, `KOTHAR_UI_PORT`, `KOTHAR_UI_ORIGIN` and `VITE_KOTHAR_CORE_URL`. Other
variables are read in `packages/core/src/main.ts`. The fake engine (scripted replies, no model) appears only with
`KOTHAR_DEV` (set by `npm run dev`) or `KOTHAR_ENGINE=fake`.

Building the Mac app: [packages/desktop/README.md](packages/desktop/README.md).

## Checks

CI (`.github/workflows/ci.yml`) runs these on Linux for every PR. Run them before you push:

```sh
npm run lint        # oxlint
npm run typecheck   # tsc for core, cli, ui, desktop, extensions and the website's worker
npm run check:doc-samples      # the extension docs' TypeScript samples compile, and every page has a wiki description
npm run check:settings-names   # every Settings path the docs name exists in the app
npm run check:test-waits       # no test sleeps for a fixed time (see below)
npm test            # vitest, every package and extension
npx vitest run packages/core/src/memory.test.ts   # one file
```

- **Tests never call real models or engines.** Use the fake adapter (`adapters/fake.ts`) and fake machine
  (`adapters/test-machine.ts`). Adapter tests replay recorded output from `adapters/fixtures/<engine>/`.
- **Tests don't depend on their order.** CI runs the suite a second time shuffled, with a new seed each run, and
  prints it. To replay a failure: `npx vitest run --sequence.shuffle --sequence.seed=<seed>`. A test that leaves
  shared state behind (a module-level store, a timer, `localStorage`) resets it in `afterEach`.
- **Memory has a budget** (`extensions/memory/budget.test.ts`): on a fixed 400-turn chat, the view's size per turn
  and in total, and early facts still in view or one zoom away. If a change trips it, memory got worse; raise a limit
  only on purpose. Comparisons with plain Claude Code, with real summaries, live in [bench/](bench/).
- About 19 core tests need to run outside a sandbox (they apply the macOS sandbox, run `ps` or write `/tmp`). Inside
  one, such as when a Kothar agent runs them, `needs()` in `packages/core/src/test-env.ts` skips them with a reason; on
  CI they fail instead of skipping.
- **Performance only gets better** ([Performance](#performance)). Every PR gets a **Perf** check that runs the whole
  suite on kothar-ci and fails on any slowdown; run `npm run perf:check` there first to find out sooner.
- UI tests run in jsdom, as `*.test.tsx` beside the components.
- **Accessibility holds** (`bench/a11y/check.ts`, CI's **a11y** job): headless Chromium opens every main surface
  (setup, a space, a streamed reply, plan card, subagent, ⌘O, ⌘P, ⌘K, Settings, Marketplace and its install confirm,
  Memory, Inbox, dialogs, toasts, tooltips), light and dark, and runs axe-core on each, then walks the keyboard paths
  (Tab stays in each popup, Esc closes it from any button, focus goes back, focus shows on every Tab stop). Any new
  violation fails; known ones are listed in its `KNOWN` with why. Run `npm run a11y:check` (add `-- --shots <folder>`
  for a screenshot of each). axe is loaded into the page by the check, never bundled.
- **Scrolling holds** in a real browser, two checks run by hand on kothar-ci (Playwright isn't a repo dependency; each
  file's header says how to run it). `scripts/check-scroll-erratic.mjs` scrolls a long chat the way people do (flicks,
  pauses, reversals, keys, a resize) and fails if the view moves by itself or shows loading or blank space after a
  pause. `scripts/check-scroll-up.mjs` scrolls up every way a person can while a reply streams and fails if the line
  being read moves. Run both after any change to the chat's scrolling.
- **A job on kothar-ci cleans up after itself** (`scripts/ci-job.mjs`). Copy the code into
  `node scripts/ci-job.mjs path <job>`'s folder (`~/jobs/<job>/repo`), wrap each command in
  `node scripts/ci-job.mjs run <job> -- <command>` (its temp files land in the job folder, and whatever it leaves
  running is stopped when it ends), and finish with `node scripts/ci-job.mjs end <job>`. A daily sweep there ends jobs
  idle for a day and clears old temp files, but never deletes a git checkout with unsaved work or a job with a `KEEP` file.
- **Tests never sleep for a fixed time.** Wait for the thing itself (an awaited event, a child's "ready" line,
  `until()` from `@kothar/core/test-wait`, `vi.waitFor()` in the UI) or use fake timers. `npm run check:test-waits`
  rejects new sleeps; a test that truly needs the clock (a real kill grace, "nothing happens for a while") says why
  with `// real-time: <why>` on or above that line. Older sleeps are counted per file in the script.
- **Avoid `useEffect` and `useLayoutEffect` in the UI.** Derive values during render, do work in event handlers, use
  keys and ref callbacks, and `useSyncExternalStore` for subscriptions ([packages/ui/DESIGN.md](packages/ui/DESIGN.md#effects)).
  Lint rejects new ones; the older ones are grandfathered and counted by `effects-baseline.test.ts`.

## Performance

`bench/perf/` measures the window in headless Chromium with the CPU slowed 4×, against a throwaway main folder (a
2,000-message chat with code, diffs and shell steps, plus smaller spaces) and the fake engine. It never calls a real
engine or model. Every metric is lower-is-better, and `bench/perf/baseline.json` holds the best each has been.

| Scenario | What it measures |
|---|---|
| `scroll` | Erratic scrolling in the long chat (flicks, momentum, pauses mid-scroll, reversals, older pages loading): frame times, dropped and long frames, long tasks, layouts and style recalcs, frames with loading dots while paused, frames with no message in view, and drift (px the message under the eye moves in the 5 s after scrolling stops away from the bottom) |
| `stream` | A fake reply streaming (`stream.*`), and scrolling up through it as it streams (`scrollWhileStreaming.*`, with drift) |
| `typing` | Keypress to paint in the message box of the long chat |
| `startup` / `intro` | Time to a usable workspace for a set-up user, intro skipped; the intro's frames on its own |
| `open` | Key to paint for ⌘O, ⌘K, Settings, and moving to the next space and back |
| `idle` | Main-thread work per second with nothing happening (CPU not slowed), heap after GC, elements on the page |
| `bundle` | The window's launch JS and CSS, raw and gzipped (no browser) |
| `extensions` | An extension in a process of its own (no browser, CPU not slowed): first use, its idle process's size (resident and its own) and CPU, a call with and without an instant read, and how many of three used once are still running after their idle time (must be 0) |

```sh
npm ci && (cd bench && npm ci)   # bench/ installs Playwright 1.65.2; kothar-ci has its Chromium
npm run perf:check               # builds the UI, runs 5 rounds (~6 min), compares medians, exits 1 on a regression
npm run perf:update              # the same, then lowers each number that improved past its margin; never raises one
cd bench && node perf/check.ts --only scroll,open   # some scenarios only
cd bench && node perf/check.ts --base ~/kothar-base # streaming frame counts against a built checkout of the base, as CI does
```

Run it on kothar-ci, where the baseline was recorded; another machine's timings don't compare (bytes do). Timings
only compare on a quiet machine, so before each scenario the suite waits until at least 85% of the CPU is idle
(`PERF_QUIET_IDLE`), and after 20 minutes (`PERF_QUIET_WAIT`) stops with "machine too busy" rather than a false
regression. The timed run also holds kothar-ci's browser lock alone (`scripts/ci-lock.mjs`): headless browser work
waits while it runs, so wrap any audit or screenshot run there in `node scripts/ci-lock.mjs browser -- <command>`
(the repo's browser scripts take it themselves). Each metric
may be over its baseline by a margin sized from the spread of repeated runs there (`MARGINS` in `bench/perf/check.ts`,
each with its reason).

The streaming frame counts are the exception (`stream.*` and `scrollWhileStreaming.*` dropped and long frames, frame
p50 and p95, long tasks and their time; `bench/perf/paired.ts`). While a reply streams the window's main thread is saturated, so these swing with
the machine, not the code: one job's rounds of the same code read 53 to 212 dropped frames. With `--base <dir>` (a
built checkout of the commit to compare with) the stream scenario runs for that base and for your code alternately,
6 rounds each, and one of these metrics fails only when your median is over the base's median by its margin **and** a
rank test puts your rounds above the base's (p ≤ 0.01). Without `--base` they're shown against `baseline.json` as
"noisy" and don't fail. The CPU time behind them (`scriptMs`, `layoutMs`, `styleMs`, steady within a few percent) keeps
its fixed baseline, so slow creep across many changes still fails there. When a change improves a number, run `perf:update` and commit the new baseline with the change.
If a change truly has to cost something, raise that one number by hand in `baseline.json`, in its own commit, and say
why in the PR.

**On every PR.** The **Perf / perf-timing** check runs the suite (5 rounds) on kothar-ci through a self-hosted runner
labelled `kothar-perf`, one PR at a time; others queue. It also builds the PR's base commit in a worktree beside it and
passes it as `--base`, which adds about 7 minutes. Its summary has a table of every number against its baseline
and limit. It fails on a slowdown; it passes without measuring when only docs changed; and when the machine stays too
busy for 20 minutes it passes with a "Perf not measured" warning, since that isn't a slowdown: re-run the job later.
It runs only for branches in this repo, never for forks. If kothar-ci is down it never blocks: a small job on GitHub's
runners first asks whether the `kothar-perf` runner is online (20 s cap) and, when it isn't, the check passes with
"speed check skipped: test server down" in its summary. A run that loses kothar-ci mid-way passes the same way ("test
server dropped mid-run"); only a measured slowdown, or a step that broke with the server still up, fails. Seeing the
runner needs the `PERF_RUNNER_TOKEN` secret (a fine-grained token with Administration: read on this repo); without it
the check runs as before and waits in the queue while kothar-ci is down. Re-run the workflow once it's back.

## Repo map

```
packages/
  core/            one Node process that drives engines and owns chats (@kothar/core)
    src/main.ts          startup: environment, main folder, adapters, extensions
    src/core.ts          wires the core together from the modules beside it
    src/shared.ts        what core and UI share: adapter interface, UI protocol, common types
    src/machine.ts       runs processes, locally and sandboxed
    src/adapters/        one file per engine (claude-code, codex, opencode, antigravity, pi (hidden), acp-agent,
                         fake) and helpers
    src/kothar-mcp.ts    the MCP server every agent gets (zoom, date, search, spawn_subagent, ...)
  ui/              React app (Tailwind, Radix, Motion) over a WebSocket (@kothar/ui)
  desktop/         Electron shell: runs the core, serves the built UI (@kothar/desktop)
  cli/             the kothar command, a WebSocket client of a running core (@kothar/cli)
  extension-api/   public extension types, MIT, types only (@kothar/extension-api)
extensions/<id>/   core extensions, each default-exporting an Extension from index.ts
extension-documentation/   docs for extension authors
website/           kothar.sh (Astro + Starlight), its own npm project
```

The core loads every `extensions/<id>/index.ts` at startup; the folder name must match the
extension's `id`. Code changes need a restart; on/off and settings apply from the next message.

## Words

| Word | Meaning |
|---|---|
| Engine | A coding-agent CLI Kothar drives: Claude Code, Codex, OpenCode, Antigravity, or an ACP agent. |
| Adapter | Translates one engine's headless protocol into Kothar's common events. |
| Session | One run of an engine. Every message starts a fresh one; nothing resumes. |
| Chat | An endless conversation owned by Kothar, backed by a series of sessions. |
| Space | A top-level chat with its own folders, files and `AGENTS.md`. Its agent is the **lead**. |
| Subagent | A child chat for one task (`spawn_subagent`, or `host.createChat({ parentId })`). Its final reply wakes the lead. Core, not an extension. |
| Home | The main chat (id `main`): the user's assistant and Kothar's help, a core feature (`extensions/home`, which ships `guide.md`). Home, Skills, Plan, MCP servers, Processes and Reconnect are parts of Kothar (`alwaysOn`), with no switch; only the other extensions have one. |
| Extension | Adds features through the public API. **Core** ones in `extensions/`; **community** ones from the Marketplace. |
| Setup | A saved engine, model, thinking level, extensions to leave out and instructions. |
| Main folder | Kothar's folder of plain files: settings, accounts, every chat. The code and `KOTHAR_GARAGE` still call it the garage. |
| Machine | Where processes run. Only the local machine exists today. |

A **tool** is something an agent calls. Never call an extension a tool.

## Design rules

1. **Core is what nearly everyone needs, or what others build on.** A feature is core if about 99% of AI users would
   want it (Browser, MCP servers, Memory, Plan, Skills), or if extensions and Marketplace items build on it (Skills, MCP
   servers, Processes, subagents). Everything else is a community extension (Artifacts, Bookmarks, Notes, Research).
   A core feature still costs nothing until it's used (Browser stays off until Chrome is connected once) and stays lean.
2. **Core extensions use only the public API.** If it lacks something, add a small generic API change in its own
   PR first, never a private hook.
3. **Extensions never import the core at runtime.** `@kothar/core` may only be a test `devDependency`.
4. **Engines are black boxes, always headless.** Drive them only through their headless protocol and the inputs every
   engine takes (prompt, instructions, MCP servers). Sessions start clean, without the user's plugins or MCP servers.
5. **Engine-specific code stays in its adapter.** Shared types get no engine-only fields.
6. **Adapters never start processes themselves.** They go through a `Machine`.
7. **Kothar owns the context.** Each session sees only what Kothar gives it.
8. **State is plain files** in the main folder, not a database.
9. **Pass dependencies in.** Core modules take home folder, environment, clock and machine as arguments; only startup
   reads `os.homedir()`, `process.env` or `Date.now()`.
10. **Checkouts are made in code**, never by agent instructions: for a git folder set to **On a separate branch**
    (Settings → General → Where agents edit, or the folder's own pick), the core makes a worktree in the space's work
    folder before the session starts. A folder edited **In the folder** gets none for its lead, but a subagent with its
    own copy gets a worktree made from the folder's last commit. The core says which, not the agent.

## Decisions

Choices the next contributor might otherwise undo. Add one line when you make such a choice.

- **kothar-ci's cleanup deletes only direct children of the jobs folder or of /tmp** (`scripts/ci-job.mjs`), resolved
  and checked before each delete, with job names limited to letters, digits, `.`, `_` and `-`. An empty shell variable
  once turned a scoped `rm` into one that wiped the server's home folder; don't replace it with a shell script.
- **An idle extension's own memory is its anonymous pages, not its private ones** (`bench/perf/extension-process.ts`):
  a page of Node's binary counts as private whenever no other process has it mapped, which once moved the number from
  19.9 to 42.7 MB with the same resident size. Don't go back to `Private_Clean + Private_Dirty`.
- **An extension's `host.callTool` calls fold under the agent's call that ran them** (`activity-steps.ts`): one
  Activity event per agent call, sent when it ends, so a page read through Browser is one step, not six with an
  18,000-character script in view. Don't go back to one event per call; a call outside any agent call still gets one.
- **Streaming frame counts gate against the base commit run in the same job, not a fixed number** (`bench/perf/paired.ts`):
  on a saturated main thread they swing 4× on unchanged code, so a fixed limit failed good PRs at random. Don't move
  them back to `baseline.json`; their CPU time (`scriptMs`, `layoutMs`, `styleMs`) still has a fixed baseline for creep.
- **The speed check skips, never blocks, when kothar-ci is down** (`bench/perf/gate.ts`): a down or dropped test
  server says nothing about speed, so the check passes as skipped; only a measured slowdown fails.
- **Where a space's reply went is kept in its folder** (`space-replies.json`, `space-messages.ts`): a restart hands a
  reply only to senders it never reached, so one the user removed from the queue or deleted from the log stays gone.
  Don't go back to guessing from the sender's log and queue; that guess is kept only for spaces from before the file.
- **A reply to an archived space waits in its queue and runs once it's unarchived**, never dropped and never run while
  archived (`space-messages.ts` `hold`, core.ts `archiveChat`), the same at once and after a restart.
- **The chat's view has one owner** (`put` and `holder()` in chat.tsx, `chat/view-owner.ts` for code elsewhere):
  every move of the transcript's scroll goes through it, and `holder()` alone says who holds the view (a jump, a glide,
  a revealed row, the sent message, following the bottom, or the reader). Don't call `scrollTop`, `scrollTo` or
  `scrollIntoView` on the transcript directly: a move the follower didn't know of read as the user's, and following
  cut a smooth one short. The list doesn't anchor its scroll (`overflow-anchor: none`); `keepEye` keeps the row being
  read in place when a row above it changes size instead.
- **A row already marked takes a new height at once** (`keepHeight` in `chat/row-heights.ts`); only a row's first
  mark waits for the next frame. Left for the next frame, the browser skipped a row off screen at its old height after
  the observers had run, and the text in view jumped for one frame on a flick into a page that was loading.
- **Let-go ranges never join** (`withGone` in `chat/transcript-window.ts`): each keeps its own measured height. Joined,
  their heights were averaged, so letting go of turns below the view changed the space above it and the text jumped
  hundreds of pixels against a fast flick back as a window formed.
- **One page of history on its way each way** (`pageAsked` in chat.tsx, `paged` in state.ts): the next page before
  or after (a jump included) is asked for only once the last one in that way is in what's drawn. Pages are drawn as a
  transition, which a fling's scrolling puts off, so what's drawn still showed the empty space; a fast fling down asked
  16–23 times a few rows apart, each answer put the draw off again, and ~45 frames showed no message.
- **Chat: rows coming or going are followed after the browser's next layout** (chat.tsx): the content is watched
  again, so the ResizeObserver reports, never straight from the MutationObserver, so a commit never forces style and
  layout on the spot.
- **What's core is decided by need, not size** (design rule 1, [docs/decisions.md](docs/decisions.md)): core if about
  99% of AI users want it or other extensions build on it, else a community extension. Browser stays core under it.
- **A usage limit hides Try again until its known reset** (`useFailedTurn` in chat.tsx): before then it only meets the
  limit again. It comes back at the reset, after the engine's account changes, or once Use a reset opened the page.
  Reconnect's Resume now stays, since it's how a used reset or a switched account carries the paused turn on.
- **A plan written back to still waits.** Writing back ends Plan's wait so the message goes to the agent, but if that turn
  ends with the plan still proposed, the wait comes back: the card, the Inbox and the sidebar must agree it waits.
- **Extensions combine through the agent, not code.** Shared building blocks (chats, subagents, memory, permissions) go
  in the core. Otherwise give each extension clear tools and let the agent combine them. Use code dependencies
  (`optionalDependencies`, `requires`, `provides`/`host.use`, `host.callTool` with a fallback) only when one extension
  changes another, and never import another extension's files.
- **Ask about capabilities, not owners or ids.** Never check `chat.extension` to decide what a chat can do (that's how
  Home lost the Research chip, #376). Use `chat.keepsContext`, `chat.worker`/`chat.parentId` or the space's
  folders, and name shared APIs for what they do (`search`), so a community extension can provide them.
- **Extensions name capabilities, never engine tools** (`replaces: ['background-shell']`). Each adapter maps its own
  tool names (`Adapter.tools`), so engine names stay in adapters.
- **Kothar ships no community extensions.** Git, Notes, Bookmarks, Artifacts, Research, Inspector,
  Podcast, Second opinion and Account switching live in their own MIT repos and install from the Marketplace like any
  other; Kothar never downloads one on its own. An older install that had them on keeps their settings
  (`settings.extensions.<id>`) and files (`<garage>/extensions/<id>/`, `chats/<space>/…`), which the installed one reads
  by the same id, and is offered them once (`moved-out.ts`). A chat one owns waits, hidden, until it's back.
- **Home and Browser left and came back.** They're core again (`MOVED_BACK` in `moved-out.ts`): never offered
  from the Marketplace, and a copy installed from there is uninstalled at startup before it can load, so Kothar's
  own takes over its chat, settings and files by the same id. Browser starts off on a new install (it reaches into the
  user's own Chrome); an install that had it on keeps it on.
- **A few UI defaults know extensions by id** (a gap in the extension API): Home's chat gets the house icon in the
  sidebar and Home's starter questions when it's empty (`chat.extension === 'home'`), and Inspector's Activity icon
  starts hidden (`icon-visibility.ts`). No extension field can say them yet.
- **A chat that can't be saved keeps going.** A full disk, lost permission or read-only drive never throws out of a
  turn: what couldn't be written waits in memory (`Chat.unwritten`, `infoUnsaved`, core.ts `append`), the user is told
  once in plain words, and the next save that works writes it first. Only a chat whose folder is gone stops
  (`lostChat`).
- **Subagents are core** (`chat-lifecycle.ts`, `workers.ts`), so any agent or extension can rely on them. One limit
  counts every running child; over it, `spawn_subagent` fails but an extension's subagent waits for a slot.
  With **Agents pick models** on (`workers.pickModels`, off by default), `spawn_subagent` also takes `model` (and
  `engine`, for a model id more than one engine lists), listing the models of engines that are on, installed and
  signed in (`subagentModels` in `models.ts`); the subagent then owns that pick as if chosen in its composer, over any
  `role`. An unknown model is a tool error naming the choices, never a fallback. Off, neither is in the schema.
- **A finished subagent waits for its own subagents** (`finishWith`/`settleAwaiting` in `turn.ts`,
  `Chat.awaitingChildren`). Agents are told not to wait on subagents, so a middle one ends its turn right after
  starting one; removing it with its family then deleted the deeper one mid-work and nobody got its report. It now
  stays idle until each child has reported: a report wakes it, as a lead is woken, and that reply goes to its own
  lead, so the result travels up. Waking it beats handing the children to its lead, because the middle one knows why it
  started them. Only a chat whose folder is gone (`lostChat`) hands them to its lead, since it can't run again. A Stop
  (the user, `stop_chat`, an extension) still takes its subagents down with it.
- **Git folders are edited in place** (`gitMode`, folder-modes.ts), as Claude Code does; worktrees are a setting,
  since a separate branch per space is a workflow some people want and others don't. Older installs moved once
  (`git-mode-migration.ts`, `gitModeVersion`), with a notice, because a space's panel showing a stale copy while the
  user worked in the real folder was confusing. A space whose old checkout still held work keeps a per-folder pick, so
  nothing is stranded, and nothing is deleted. In place, the lead works in the folder but each subagent still gets its own worktree from the
  folder's last commit, merged back into whatever branch the folder has checked out, because subagents sharing the
  user's folder clashed with each other and with the user. The merge never touches the user's own uncommitted edits:
  it refuses while any are staged or in a file the subagent changed.
- **Subagents get their own worktrees** (`worker-checkouts.ts`) on `kothar-subagent/<space>/<id>-<task>` (`kothar-worker/…` before 0.6.0), in folders on a
  separate branch, because shared checkouts clashed. Not `kothar/<space>/…`: git can't hold that and `kothar/<space>` at once. Nothing deletes work
  silently: Merge, Squash and Discard are the user's call, and a failed merge is aborted.
- **A usage limit pauses the chat until it resets, then it continues by itself** (Reconnect's `holdForLimit`,
  `ExtensionWait.goesOn`/`keep`, `held-store.ts`). Only the reset time the engine reported counts, plus a minute
  (`LIMIT_MARGIN_MS`); Kothar never asks a service. Unknown, it tries after 15 min, doubling to 2 h, 8 tries in all. The
  timer re-reads the clock at least every minute (`CLOCK_CHECK_MS`), because Node's timers stop while the Mac sleeps.
  The hold outlives a restart, so a paused subagent isn't reported cut off to its lead. An extension that takes the
  chat past the limit (Account switching's retry or continue) ends the hold. It lives in Reconnect, not Account
  switching, because that one is a community extension and a user without it still needs the wake.
- **The main folder's lock names its process's start time, not only its pid** (`garage-lock.ts`). A lock written
  before the computer last started, or whose pid now runs a process that started at another time, is stale: after a
  crash and a restart the old pid often belongs to something else, and Kothar refused to open for good.
- **A restart picks up where Kothar stopped.** A cut-off subagent stays idle and its lead is told; queues (`queue.json`)
  run after startup. Leftover processes from an earlier core are stopped only when pid start time and command match
  (`process-records.ts`), so a reused pid is never killed.
- **A reply's streamed text is saved as it comes** (`streamed-text.ts`, `streaming.txt` in the chat's folder): only the
  new text is appended, at most every 500 ms, and the file goes once the text is logged. A start after a crash logs it
  as the cut-off turn's partial reply, before "Kothar quit during this turn". Don't log deltas instead: the log would
  grow by every chunk and Memory would read each as a reply.
- **Deleting a message leaves an `entry.removed` marker** (`message-edits.ts`), so log indexes, which extensions keep
  as keys, never move. Memory ids skip markers and close up; extensions hear `onMessagesRemoved`.
- **`forget` is asked of the user alone** (`userOnly` in `turn.ts`), since an agent that could erase its own history
  could hide mistakes. Only Allow all answers it, as it already allows deleting files.
- **Allow all is a full bypass that folds the other switches** rather than resetting them, so turning it off restores
  them. Read-only folders and read-only turns still hold.
- **Accounts switch any time, even mid-reply** (`accounts.use`). Each session reads the account as it starts, so a
  running reply keeps its own and the next message uses the new one. Requiring idle left the header's account button
  dead, looking unchanged, whenever a chat on that engine was replying.
- **Setup's state lives in settings.json, not the window's storage** (`setup.note`, `WorkFolder.setup`). Kept in the
  browser, a window that had seen setup once skipped it for any main folder, even an empty one.
- **A turn's thinking stays when the turn ends** (`turn.completed` in `ui/src/state.ts`), folded as "Thought for 12s":
  dropping it moved the whole reply up under the reader. It's still never logged, so a reloaded chat has none.
- **Allowed SSH hosts trust one server and key, not ssh** (`ssh-hosts.ts`). Lists add up across chat, space and
  Settings. The check fails closed on anything it can't read.
- **Every engine tool can be switched off, but core tools default on** (`engine-tools.ts`): engines' models are trained
  on them, and Kothar already sees every call. Tools Kothar replaces or can't see default off.
- **A space's files live in its own folder**, `chats/<space id>/` in the main folder: its chats' logs, uploads,
  pictures, artifacts and every extension's per-space data (`host.chatStorage(spaceId)`, under a subfolder named for
  the extension, such as `artifacts/` or `processes/`). Folders are keyed by id, never name, so renaming a space breaks
  nothing and names needn't be unique, and deleting a space deletes everything it owned. Only data shared across spaces
  (notes, skills, MCP servers, sort choices) lives in the extension's own `extensions/<id>/`. Processes and Research
  moved their per-space files in once on startup, keeping the old folders under `moved-to-space-folders/`.
- **Usage lives in `usage.jsonl`, not the log**, so deleting messages never drops what they cost. Costs are the
  engines' own figures; Kothar keeps no price list.
- **pi is hidden for now** (`HIDDEN_ENGINES` in `main.ts`): it can't say who's signed in, and Claude Code, Codex and
  OpenCode cover its models. Its adapter and tests stay so it can come back in one line; its chats and settings moved to
  Claude Code (`retired-engines.ts`).
- **Podcast's voices are installed on first use, not shipped** (kothar-podcast's `src/voices.ts`): Kokoro needs ONNX
  Runtime's native code, which the app would have to sign and notarize, so it's installed with npm into the extension's
  folder (about 330 MB with the model); without npm, the Mac's own `say` reads the episode. Gaps it hit in the
  extension API: no audio view (the player is an html view holding the sound as a data: URL), `host.complete` always
  runs on the summaries model, and no progress bar view.
- **Extensions' one-off upgrades are offered, never run on their own** (`extension-upgrades.ts`, `Extension.upgrades`),
  like the app's updates: a notice in the extension's tab with Update and Not now (which mutes that version), and an
  Update in its Settings until done. Kothar sends nothing the user didn't ask for, and an upgrade may call a model.
  Done versions are plain files: the extension's folder, and `chats/<space id>/<id>/` per space.
- **Extensions will talk to the core by newline-delimited JSON-RPC over a local socket, not gRPC, one process per
  extension started on demand** ([docs/extension-protocol.md](docs/extension-protocol.md), `@kothar/extension-api/protocol`):
  no codegen or build step for authors in any language, and no shared host whose crash takes every extension down.
- **A runner answers synchronous host reads from a snapshot the core pushes (chats, global instructions, home), sends
  writes that return nothing without waiting, and a stopped-for-idle extension gets `onStop` and then `onStart` when
  woken** (`extension-rpc.ts`, `@kothar/extension-api/runner`; off unless `KOTHAR_EXTENSION_RPC=1`): no API 2 with
  async reads, and a failed write is a background error (Debug mode only) rather than a wait on every write.
- **Only a community extension with panels, commands, tools and settings (no events, turn or session hooks, chats,
  `migrateSettings` or `background`) starts, updates and stops without a restart** (`extension-hot-swap.ts`, off unless
  `KOTHAR_EXTENSION_RPC=1`): swapping one that hears turns could drop or double an event; those keep the restart notice
  until each runs in its own process.
- **A community extension's synchronous host reads block its own process's thread** (`@kothar/extension-api/node-runner`,
  up to 5 s, then a clear error) instead of a wider snapshot: one rule answers every read, never stale, with no copy of
  chats to keep fresh; only the extension's own process waits, never Kothar's.
- **The runner's plain-JavaScript folder in /tmp is named per user, and the speed check refuses to measure the
  TypeScript fallback** (`extension-process.ts` `makeRunnerScript`, `bench/perf/extension-process.ts`): with one
  name per runner version, whoever ran Kothar first on a machine owned it and every other user silently started
  extensions from TypeScript (+28 MB, +33 ms each). That's how the perf runner's user (gha-perf) read 89.6 MB against
  kothar-ci's 61.2 MB baseline. One baseline still serves both, so don't add a per-machine baseline or loosen the
  extension margins for this.
- **An open panel keeps its extension's process awake, per window** (`panel-holds.ts`): asking for a panel's view holds
  it, `extension.panel.close` or the window's socket closing lets go, so a window that vanishes can't leak a hold. A
  dock hidden but still mounted counts as open: it keeps its view and scroll, and shows again at once. Held per place
  in the window (`place`: right or left sidebar, dock, popup, header), since a dock panel is a sidebar tab too and can
  show in both; closing one place leaves the other's hold. An open
  settings view holds it the same way (`extension.settingsView.close`), per place (its Settings page, a Marketplace tab
  it fills); a page with only plain settings holds nothing, as drawing and saving them calls nothing in its process.
- **`background` lives in the extension's manifest, never in the Marketplace catalog** (`ExtensionManifest.background`):
  the listing reads it from the release's `manifest.json`, as it does `uses`, so the catalog stays pointers and older
  Kothars, whose catalog check refuses unknown fields, keep reading it. An older Kothar refuses a manifest that sets it.
- **An extension decides on a subagent's changes through `host.reviewSubagent`, behind a use of its own,
  `reviewSubagents`** (`extension-host.ts`), not `sendMessages` or `run`: it changes the user's branches, so it's a tag
  of its own, amber. It calls the same core review as the buttons under the report, with the same guards and note, and
  shows no card, since it follows the user's click as those buttons do; the lead's `review_subagent` keeps its card.
- **A community extension that runs Browser's tools lists `browser` in its uses, and `host.callTool` refuses it
  otherwise** (`TOOL_USES` in `extensions.ts`), not just a warning: Browser acts as the user in their signed-in Chrome,
  so the confirm they agreed to must name it (an amber **Browser** tag). It costs the maker one word, and the refusal
  says which. Another core feature that acts as the user outside Kothar gets its own use and `TOOL_USES` entry the same way.
- **A space that messages another always hears back** (`space-messages.ts` `UNANSWERED`): if the other space is
  deleted or archived with the message still queued, the user removes it from the queue, Spaces can see each other goes
  off, or Kothar quits mid-answer, the sender gets a reply saying why. Turned off mid-answer, the answer itself stays in
  its space and only the reason goes back, since off means spaces no longer see each other.
- **Model role ids aren't namespaced** (`model-roles.ts`), so saved `models.<id>` lists need no migration.
- **The CLI's token is taken only on sockets with no `Origin`** (`cli-access.ts`), which browsers always send.
- **The browser is the user's own Chrome**, through the Kothar Chrome extension. A separate Chrome failed Google
  sign-in and meant signing in twice. Don't bring back a second browser mode.
- **The browser tools are Kothar's own, not Playwright MCP.** Measured on 13 November 2026 (Playwright MCP 0.0.84,
  Chrome 157, tokens as characters / 3.57): Playwright's tool list cost ~5,899 tokens per session (25 tools), Kothar's
  ~813 (7 tools). A page's snapshot was 36–69% of Playwright's size (an article 69%, a form 36%, a 50-row list 56%, a
  sign-in iframe 38%), the less prose the bigger the saving; and Playwright's actions linked the snapshot as a file the
  agent then read again. The benchmark went with Playwright; these numbers are what's left of it.
- **A page is ready at DOMContentLoaded plus a quiet network, and a request open half a second stops counting**
  (`LONG_REQUEST_MS` 500, was 1,000). A document still streaming in is read 3 s after it arrived (`READY_CAP_MS`), not
  at the 30 s timeout. Chosen on 18 December 2026 for pages with long polls and streams; the cost is that an API call
  slower than half a second can land after the snapshot. The 200 ms quiet window stays, so normal pages aren't slower.
- **After an action, and once a loaded page's network is quiet, the page itself says when it's done; no fixed quiet**
  (`IDLE` in `tools.ts`, settle's `idle` in `client.ts`). It answers once two turns of its own task queue in a row came
  round at once with no change to the DOM, so a framework's render or a response's handler has run, and a request it
  starts meanwhile goes back to waiting on the network. This replaced 120 ms of quiet after every action and 60 ms after
  a load: on `extensions/browser/bench/speed.ts` a click went from 124 to 12 ms, typing 125 to 16, opening a plain page
  68 to 13; in `bench/browser` every action's effect still showed (7/7) with no extra reads. Its turns are MessageChannel
  messages, not timers: Chrome runs a background tab's timers once a second. Before the load event the 200 ms quiet
  stays. Undo only with a page it reads too early; what a page starts on a timer later (a debounced search) was never
  waited for, by either.
- **A heavy page's tree is kept between reads, and only what changed is read again** (`AXCache` in `snapshot.ts`,
  `TRACK` in `tools.ts`). Chrome's whole tree is 12-15 MB on a long thread or docs page and most of every read and every
  action's "what changed". A watcher in Kothar's isolated world says which nodes changed (the DOM's changes, every
  element's checkVisibility for what style shows or hides, fields' values, focus) and how to read each (whole, its node
  and new children, or its node alone, plus whatever its name comes from); the rest is reused. On kothar-ci Hacker News
  went from 569 to 45 ms a re-read and typing there from 694 to 79 ms, with 4 KB crossing instead of 930 KB; checked
  against a fresh whole read after 29 tricky changes (hover menus, focus-within, radios, labels, moved nodes, a modal).
  It reads whole when it can't be sure: the first read, a page under 1,500 nodes, a modal dialog, the text changing
  with nothing to show for it, half the page changing, or a result that doesn't hold together. Don't drop a fallback
  without a page that shows it's safe. Each frame's document (same-site or cross-site) is kept and watched the same
  way, from its second read (most frames are small ads, and a world made in each on the first read would hold it up).
  Open shadow roots are watched like the document; a change to a host's children, a slot or a shadow tree's own
  children reads the host whole, since slots decide where children show. Closed shadow roots can't be watched from
  Kothar's world and aren't. `extensions/browser/bench/reads.ts` checks every re-read against a whole read on pages
  with frames and shadow roots: run it after changing `TRACK` (`track.ts`) or `AXCache`. Watching costs the first read
  nothing: what's shown and the page's text are noted just after the tree is read (TRACK 'base'; a DOM change in
  between makes the next read whole), and the kept tree is indexed when first used, not on the open.
- **A re-read never waits long on `Accessibility.queryAXTree`** (`QUERY_MS`, `tools.ts`). Chrome answers it only once it
  next draws the document, which it doesn't for a tab behind another, a window out of sight or a cross-site frame off
  screen (on kothar-ci those waited the call's full 30 s). After 200 ms the document is read whole, and parts that need
  the query are read whole at once until Chrome answers the one it held. `getPartialAXTree` and `getFullAXTree`
  answer at once, so parts read alone still are. No cheap call makes Chrome answer sooner (partial and depth-1 trees,
  layout metrics: tried).
- **The Chrome extension trims Kothar's own tree reads before sending them** (`trimTree` in `agent.js`, asked for with
  `kotharTrim`). A heavy page's tree is 12-15 MB from Chrome, most of it name sources, Chrome's internal roles and
  the InlineTextBoxes under every text, none of which Kothar reads; trimmed it's about a third (14.6 to 5.1 MB on a
  37,000-node thread). It builds new objects rather than deleting from Chrome's, which made the trim cost more than it
  saved. An agent's own browser_cdp call never sends the parameter and gets Chrome's answer as it is. Anything
  `render` or `AXCache` starts reading must be kept by `trimTree` too; the snapshot test compares the two.
- **The Chrome extension gives up a connection try after 10 seconds** (`CONNECT_TIMEOUT_MS` and `keepAlarm` in
  `agent.js`). A try that never opened used to block every later one, alarm included, until the extension was
  reloaded. The reconnect alarm runs every half minute and is only made when missing, since retry timers die with a
  stopped service worker. Don't drop the limit or create the alarm on every wake.
- **The direct route's connection to Chrome isn't compressed** (`NoOriginSocket`, `direct.ts`). It never leaves the
  computer, and Chrome deflating a heavy page's tree cost 60-90 ms a whole read.
- **browser_console and browser_network record nothing until an agent first asks on a tab** (`logs.ts`). Then Chrome
  hands over the console so far, the page's timing list gives the earlier requests (no method or body), and the extra
  events are passed on for that tab only (`Kothar.watchEvents`). Don't record every tab from the start: busy pages send
  a lot, and nobody asked.
- **A pop-up window an agent's tab opens (a sign-in) stays its space's outside the tab group** (`popups` in agent.js):
  Chrome can't group a pop-up window's tab, and leaving it lost the agent the sign-in.
- **Space groups are core sidebar code** because spaces' order is core and the API can't reorder the list.
- **Fresh installs start with Memory on and Browser off** (Browser waits for the user to connect Chrome). The Marketplace has its own switch, on by default. Community extensions start off, with their switch in setup's Pick your AI and in Settings → Marketplace.
- **Each installed extension is its own row under Installed in Settings' list,** as Obsidian lists community plugins, sorted by name, with no Extensions list page, Category or Sort by. Off ones stay, muted; an update waiting adds a dot. Marketplace comes first under Installed (with nothing installed, the Installed heading doesn't show and Marketplace stands alone below Features): a page with the Marketplace's switch and Browse… at the very top, then the Community extensions switch.
- **A release tag must match `packages/desktop/package.json`'s version.** The workflow never writes it, so what ships
  is a reviewed commit.
- **Surfaces come in four heights** (packages/ui/DESIGN.md → Surfaces): desk (`--panel`), page (`--bg`), lifted
  (`--elevated`, worked out from the theme's tokens) and floating (`material`). A card on the canvas is lifted, never
  `bg-panel` or `bg-bg`: on the light canvas the panel is darker than the page, so a card read as pressed in.
- **Sidebars dock only while the chat keeps 440 px** (`CHAT_BESIDE_PANELS_PX`, `layout.ts`). Narrower, they fold away and
  open over the chat from their button or shortcut, then dock again as the user left them. Keep it at or under 440: a
  1024 px window must still dock both at their default widths.
- **Install turns a community extension on, everywhere.** The Marketplace's Install asks once and then installs and
  turns it on, as setup's suggestions do. Only an update turns it off until the user turns it on again.
- **Every Marketplace item is one model and one card** (`MarketItem`, `ItemCard`, `ITEM_TYPES` in market-item.tsx); a
  type differs only in its `ITEM_TYPES` row. Don't add a card per type: give the new type a row. Installing any of
  them asks the same short confirmation first (`installConfirm`: name, type, publisher, uses in one line), themes
  included; a section item names its pane's installing action (`install.action`) so the Marketplace can ask.
- **Marketplace cards label only what's unusual** (Community, Included, Installed, Update, Local, Off), never
  Official: a word on every card is noise. Cards without an icon of their own get a first-letter tile tinted from the
  name, never a fetched picture. The add action and an import offer sit above the list, never as a card.
- **The catalog's developer examples (Hello) are listed only in Debug mode** (`EXAMPLE_EXTENSIONS`), so everyone else
  sees only extensions meant for use.
- **No Hotrod-rename migrations.** Kothar never shipped as Hotrod. Don't add them back.
- **Renamed agent tools keep their old name as an alias** (`TOOL_ALIASES` in `kothar-mcp.ts`): `spawn_worker` and
  `review_worker` still answer a call, renamed as it arrives, but are never listed: a listed tool costs every session
  context, and the agent reads the new name in the list. Old chats' memory and users' edited prompts still name them.
  Don't drop an alias without a migration for those.
- **Updates are offered, never installed without asking:** electron-updater with GitHub Releases
  (`packages/desktop/src/updates.ts`), packaged app only, `autoDownload` and `autoInstallOnAppQuit` off until the user
  clicks Update. Nothing checks by itself unless the user turns on Check for updates automatically (off by default).
  The notice shows at most once per version, and never again after Not now. Every release must be signed
  with the same Developer ID and carry the zip and `latest-mac.yml`; Squirrel.Mac refuses anything else.
- **Losing Kothar floats, it doesn't push.** "Lost connection to Kothar. Reconnecting…" is a pill over the transcript
  (`LostConnection`), not a banner in the flow: a dropped connection can come and go many times, and each one used to
  shift the whole chat 32 px.
- **Saved files are written whole or not at all** (`writeFileAtomic` in `util.ts`): settings.json, chat.json and
  accounts files go to a file beside them, flushed, then renamed over, because a crash mid-write once left Kothar
  unable to start. A damaged chat is left out and left as it is; a damaged settings.json or accounts file stops the
  core with an error naming it, never falls back to defaults that the next save would write over it.
- **Sidebar row names truncate, with the full name on hover** (`Hint whenCut`), instead of wrapping like other names:
  the sidebar's reorder slide, fold and drag all assume one-line rows. Revisit only with those animations.
- **An animation that unclips when done names `overflow: 'hidden'` in its open state too** (`MOTION.collapse`,
  `SidePanel`), though the start already has it: Motion paints a `transitionEnd` value only if it already tracks it, so
  without it every toast kept a cut-off shadow (a grey band) until something redrew it.
- **The transcript is one Tab stop** (`tabPastFeed`, `chat/feed.ts`): Tab lands on one message, walks only its part,
  then leaves for the message box; ↑↓ move between messages. Don't make every message's buttons Tab stops again: in a
  70-turn chat that was ~127 presses from the header to the box. The handler sits on the chat pane, not the feed,
  because Tab coming in starts outside it.
- **The ↓ button's lane fades the transcript, it doesn't push it** (`data-jump-lane`, styles.css): a mask over the
  bottom `JUMP_LANE_PX`, not padding or an in-flow lane, which would move the view each time the button came and went.
- **A message sent while the computer is offline waits in the window, not the socket** (`chat/outbox.ts`). An open
  socket doesn't mean it delivers: the message could sit unseen in it until the network was back. Held, it shows as a
  queued row with ×, and the socket sends it (connection.ts) once open and online. Don't send it straight to the socket.
  It's kept across a reload: in sessionStorage, and when a pasted picture makes it too big for that (about 5 MB), its
  inline files in IndexedDB. If neither can keep it, the user is told at once (`NOT_KEPT`), and a file gone after a
  reload leaves its message held and marked lost, never sent without it. Nothing held is ever dropped without a word.
- **An extension waiting on the user shows Send, not Stop** (`composer.tsx` `yourTurn`). Nothing is working while a
  plan waits for approval, so a red Stop and "…after this turn" read wrong. Esc still stops, and the hint says so.
- **A subagent's report keeps its whole task** (`WorkerReport.task`, only when its name cuts the task short), because
  its chat, the only other copy, goes once it reports. The heading shows it on one line, cut at the card's edge; the
  lead's agent still reads only the short name. Its ⋯ has Open subagent chat, disabled with why once the chat is gone.
- **Esc closes a popup at any depth; it never goes up a level** (`goesUp` in `extension-breadcrumb.tsx`). Backspace,
  ⌘↑ and the ← button go up. Esc going up in Memory's history meant several presses to leave, unlike every other popup.
- **No engine ready blocks Send in the box, not in the core** (`EngineBlockContext`, `engine-state.tsx`): while the
  chat's engine is on but not installed or not signed in, the box says why and Enter only toasts it, so a turn never
  starts into an unrelated error. The core still starts what it's sent, since detection can be stale; the banner's
  Check again looks again. The banners over the chat show one at a time (`TopBanners`), most urgent first.
- **The sandbox refusal's "Allow all…" is a UI toast action, not a protocol field.** The refusal texts live in
  `shared.ts` and the app knows them; the button only opens the shield's confirm for the refused chat
  (`chat/allow-all-request.ts`), so no message type grows a sandbox-only field.
- **Search previews start at a word and join blocks with " · "** (`snippetStart`, `BLOCK_JOIN` in core `search.ts`),
  only in ⌘O's previews: Find in this chat still counts over plain spaces, as the transcript reads. A single word
  longer than the 40 characters kept before a match is skipped, so the match stays in view.
- **Memory's search leaves out the turn running it** (`runningTurnStart` in `extensions/memory/search.ts`): the call
  is saved before it runs, so the agent's own message and call matched every word and ranked first. The turn is
  spotted from the chat ending on a search call with the same query, not from the caller, so a subagent reading its
  parent's memory keeps the parent's last turn. A `to` reaching into the turn searches it.
- **A user's Stop is announced as "Reply stopped", not as an error** (`turn-announcement.ts`): it goes by the error's
  `errorKind: 'interrupted'` (bare "Interrupted" for logs from before it), the same test the transcript uses.
- **Spaces see each other, on by default** (`reach.ts`, `space-messages.ts`, Settings → Permissions, saved only when off
  as `spacesSeeEachOther: false`): a space's lead lists, reads, searches (`search_chats`) and messages the other
  spaces, never their subagents, never Home, and never stops one. A space is a top-level chat no extension owns
  (`isSpace`), the one place reach looks at `extension`, since Home's own rule (`seesAll`) already covers it. Off, the
  rule and every tool list and description are exactly as before.
- **A message between spaces rides a `worker.report` with `space`**, not a user message: it's drawn as "From <space>",
  never as the user's words, and it wakes the space as a subagent's report wakes its lead. It never steers in; it waits
  for the running turn, so the turn it starts is one turn, whose final reply goes back to the sender as "Reply from
  <space>" (`turnEnded`, from `finishWith`), shown in both chats.
- **A chain of space-to-space messages stops at 3** (`MAX_SPACE_HOPS` in `shared.ts`). Each message counts one hop more
  than the turn it's sent from; a reply carries the hops of the message it answers and never counts on its own, so it
  always gets back. At the cap, send_message fails with words that tell the agent to stop and tell the user. Raising it
  lets two spaces wake each other longer on the user's usage.
- **Only the user's own words start a chain between spaces afresh** (`turnHops` in `space-messages.ts`). A turn that a
  subagent's report, an extension's report or an extension's message (`host.send`, logged as a `user.message` with
  `from`) starts carries on the hops of the turn before it; plan approval and reconnect continue a turn, so keep its.
  Counting those from 0 let a space restart a chain by starting a subagent or a process, so two spaces could wake each
  other for ever.
- **A list row's switch stays at the row's end in a narrow list** (`List` in `extension-view.tsx`): only a prose row's
  buttons and links go under its text there. A switch alone on a line read as a row of its own and tripled every
  plan step in Choose steps. Its state is the switch; a word ("Sent back") is for the exception only.
- **An edit step's diff comes from the engine's own events** (`EditDiff` on `tool.started` and `tool.completed`, built in
  each adapter with `adapters/edit-diff.ts`), never from reading the file or running git: the step shows what the agent
  sent, even for a file since changed again, and nothing on disk is touched to draw a chat. The result's diff replaces
  the start's (Claude Code numbers its lines only in the result). Each event carries at most 1,000 lines per file
  (`DIFF_MAX_LINES`, the rest counted in `omitted`) and the step draws at most 400, so a huge write stays cheap in the
  log and the window.
- **A returning user opens into the workspace, even signed out** (`opensWorkspace`, setup-parts.tsx): with a space of
  their own or setup gone through, and an engine on, the window skips setup whether or not that engine is signed in or
  installed; the engine banner over the chat signs in or shows the install command in place. Setup kept their spaces
  out of reach behind one expired login. New users, and anyone with every engine off, still get setup.
  `setUpDone` (an engine ready too) still decides Settings → Engines' Setup.
- **The intro asks for a key only when setup is next** (`Intro`, setup-screen.tsx): a returning user sees the K settle
  and the welcome, and ~0.5 s after the light has passed (`INTRO_TIMES.go`) it goes into the workspace by itself, with
  no "Press any key to continue". A key goes on sooner. A new user (or engines not known yet) still gets the prompt and
  the wait, so setup never starts before they've read the welcome. Reduced motion follows the same rule.
- **The intro's frames come first while it moves** (`idle-gate.ts`, `intro-field.ts`): a frame reads no sizes, boxes or
  styles (measured once, again on a resize), the travelling dots are a dozen fills (one per step of faintness), the
  light fills only the K's box, and the window's idle loads (Settings, the Markdown editor, syntax highlighting) and the
  workspace's first draw (as a transition) wait or slice around it. On a CPU slowed 4x the light's pass went from ~20
  to ~55–60 frames a second. Don't read layout in `drawForming` or fill the whole canvas per frame.
- **Empty chats are the message box and little else** (`chat/empty-chat.tsx`, PATTERNS.md → Empty chats): Home is a
  greeting, a few quiet starters and, for a new user, one faint line of extensions to try; a space is one line and the
  palette's key. Don't add an Add a folder or New space button back: the header's folder button and the sidebar have
  them, and the second copy is what made the screens crowded.
- **A running turn shows one Working… row at its foot from start to end** (`WorkingRow`, chat/working-row.tsx), not
  dots only while nothing streams: the dots went as text began and came back between steps, and the reply's foot
  jumped 21 px each time. It's `--working-row` tall (16 px by default) so that, with the feed's gap, it's the 26 px a finished reply keeps at
  its end (`--reply-end-room`). Both grow with the text size: a fixed 16 px let a larger size's words spill 5 px out.
- **The window draws from a quiet copy of its state; only the open chat reads the live one** (`Window`, `OpenChat`,
  main.tsx): the window gets the chats as the sidebar has them (quiet.ts) and draws only when something but messages
  changes, and the open chat subscribes to its own chat in the state store (`useSyncExternalStore`). Handing the window
  `state.chats` again, or reading messages in it, redraws the banners, toasts, sidebar and popups on every streamed
  chunk (about 600 times a reply); its callbacks read messages through `latest()` instead. Don't hand the live chats
  down in a context: a context value that changes every chunk makes React walk the whole window to find its reader,
  which cost more than the redraws it saved (about 2.9 s of script per streaming run).
- **A streaming reply draws nothing that changes shape with the next characters** (`withoutUndecided`,
  markdown-blocks.ts): a line that's only a block's mark waits for its first word, and a code fence shows once it
  closes or its second line begins, so a one-line block is drawn compact once rather than growing a label line.
- **The chat column defaults to 560 px** (`COLUMN_PX`, layout.ts), 80ch of reply text, not 760, where a line of prose
  ran to about 130 characters. Chat width is one slider, 480–960 in steps of 20, not preset choices: the old Narrow,
  Default and Wide (480, 560, 760) carry over, and any saved number is clamped into range. It's a most, never a fixed
  width, and the open chat follows a drag at once (`previewColumnPx`) but eases to a key or Reset (`@property --column`).
- **Tests get 30 s each, not Vitest's 5 s** (`vitest.config.ts`). Under load (the full suite beside other runs) honest
  tests passed 5 s and failed. The limit only catches a hung test; a test about speed or timing uses a fake clock, and
  a test waits for the thing itself (`until`, `vi.waitFor`), never a fixed sleep, however long it may take.

- **The Inbox is one short row per card, opened in place** (`InboxRow`, inbox-popup.tsx): whole cards stacked in a
  long column read as a wall, and three of them filled the popup. A row opens to the card itself, so answering still
  needs no trip to the chat. Its line is cut between words by `line-clamp-1`, not `truncate`, which cuts inside one.
- **⌘O groups matches by chat** (`paletteResults`): the same chat's matches came apart, interleaved by time, and each
  row repeated its chat's name. The heading isn't a row, so ↑↓ still walk only what opens something. A chat whose name
  matches keeps its own row over its matches, never turns into their heading: the row under the user's Enter turned
  into an old message when the core's answer came in, so typing a space's name opened it scrolled back to that message.
- **A popup that closes with its opener gone hands focus to the message box** (`focusOpenComposer`, composer-focus.ts),
  and so does the window opening into the workspace (main.tsx `closeSetupScreen`, the first chat list). Settings opened
  from ⌘P, or ⌘P over ⌘O, used to leave focus on the page, where typing went nowhere.
- **⌘K is one key for Actions: the popup's or dock's where focus is, else the open chat's** (`chat/chat-actions.tsx`).
  The chat's list is its sidebar row's entries (`space-menu.ts`) plus its own, so the two never disagree. Don't give
  the chat a second key, or the sidebar row its own copy of the entries.
- **The Kothar Chrome extension is Browser's main way in; no extension is the fallback** (`extensions/browser/index.ts`
  `savedRoute`). The extension is set up once and Chrome never asks again; Chrome 144's Remote debugging switch
  (`direct.ts`, found through its `DevToolsActivePort` file, one connection Kothar holds) asks Allow at every Chrome
  start, so it can't be one-time. New installs start on the extension; one that connected straight before stays
  straight, and its Settings page offers the extension open. Straight to Chrome, an agent waits 15 s for the Allow,
  then hears why and gets on, with one notice only if Chrome is still asking after 1.5 s. Kothar connects only when the
  user clicks Connect Chrome or an agent needs Chrome, never in the background.
- **Agents never bring Chrome forward** (measured on Chrome 159, macOS, with another app in front): no
  `Target.activateTarget` or `Page.bringToFront` for an agent (browser_tabs switch only changes the chat's tab;
  browser_cdp refuses `bringToFront`; both relays refuse `activateTarget`), and a hand-off puts one notice in Kothar
  and brings the tab forward only when the user clicks **Show tab**. Straight to Chrome, each tab gets a background
  window of its own (`Target.createTarget` with `newWindow`, `background`, `focus: false`): opening a tab from a Kothar
  tab's page (`window.open`, even a command-click) made Chrome the front app, and CDP can't name the window a plain
  new tab goes to. Don't go back to one shared window without measuring focus.
- **A tab is kept quiet on its own session, never browser-wide** (`extensions/browser/quiet.ts`). The browser is the
  user's own Chrome, so `Browser.grantPermissions` or `Browser.setDownloadBehavior` (Playwright's way, in a browser of
  its own) would grant their own tabs too and send their own downloads to a space. Instead each agent tab gets focus
  emulation, the file chooser intercepted, a script at document start that turns down notifications, location,
  camera, microphone and clipboard reads and never lets a page ask "Leave site?", and `Fetch` on Document responses
  only, so a navigation that's a download is saved off its response into the space's `downloads` folder (the page's
  own files, `<a download>` and blob: links, come through the script). The one setting, **Allow downloads
  automatically**, is on by default: files land in the space's folder, never the user's, and prompts never show
  either way. The page script's binding is added again on each new page (Chrome drops it) rather than turning on the
  tab's whole Runtime domain, which would stream its console. The extension passes the events on from 1.6.0; an older
  copy gets no Fetch, since a paused download it can't pass on would hang the tab.
- **Browser's new abilities are options of its tools, not tools of their own** (`extensions/browser/tools.ts`):
  scoped reads are `browser_snapshot`'s `ref`, `selector`, `viewport` and `interactive`; batches, waits, scrolling and
  dragging are `browser_act` actions and `steps`; only `browser_eval` is new. Every tool's schema is sent in every
  session: the list grew from about 4,400 to 5,600 characters (Playwright MCP's is about 21,000, a tool per action).
  Keep new browser abilities inside these.
- **A partial snapshot never sets what `changes` counts from, and never forgets refs** (`render`'s sweep runs on
  whole reads only): a scoped read sees too little to say what's gone. "On screen" is DOMSnapshot's layout boxes: one
  call for the tab's document and its same-site frames (about 8 ms on a long article), and one more per cross-site
  frame on screen, through its own session. A frame's part on screen is where its `<iframe>` and the screen overlap,
  moved into the frame's own document by its scroll; an `<iframe>` off screen drops all in it. An element with no box,
  or in a frame that can't be placed, is kept rather than guessed at.
- **A cross-site frame is found by its `<iframe>`** (`readFrames` in `snapshot.ts`): Chrome leaves it out of its
  parent's frame tree, so each attached frame session not in that tree is placed with `DOM.getFrameOwner`, as
  Puppeteer does.
- **Waits watch in the page, not from Kothar** (`WAIT` in `tools.ts`): one `Runtime.evaluate` that resolves on a
  `MutationObserver`, with a 250 ms beat for what changes without a mutation (a style animating in), so a wait answers
  within a few milliseconds of the text showing and costs one round trip. A navigation mid-wait is waited through and
  the new page watched. The same watch runs in every frame at once (same-site ones in an isolated world, cross-site
  ones in their own session): shown means in any frame, gone means from all. A frame added after the wait starts
  isn't watched.
- **Scrolling is script, not wheel events** (`SCROLL`): it lands at once with smooth scrolling off for it, says where
  it got to, and finds the box that scrolls when the page itself doesn't. Drags with `draggable="true"` get HTML drag
  events in the page; any other drag uses the mouse with `Input.setInterceptDrags` on, since Chrome's own drag would
  be the computer's, under the user's pointer.
- **The Kothar Chrome extension gets its pairing code through native messaging** (`extensions/browser/native.ts`):
  the host is a `/bin/cat` of a message Kothar writes, so it needs no Node and answers while Kothar is closed. Only
  the extension's id may call it. Paste stays as the fallback (Windows, or no browser folder found); Unpair in the
  popup stops the extension asking until a code is pasted.

- **Performance is a ratchet** (`bench/perf/`, [Performance](#performance)): every metric must match or beat
  `baseline.json`, and `perf:update` only lowers it (by more than its noise margin, so a lucky run doesn't set the bar), so speed lost in one change can't be hidden by the next. Bundle
  bytes run on GitHub's runners; the timed scenarios' baseline is kothar-ci's, and a shared runner's timings don't compare.
- **The perf probe never reads a box at a frame's start** (`bench/perf/probe.js`): its reads wait for a ResizeObserver
  callback, after the browser's own layout. Reading in requestAnimationFrame forced 400–840 style recalcs per scenario
  that the suite counted as the app's (`styleRecalcs` fell by 25–125 when it stopped; frame numbers didn't move). The
  baseline's three `styleRecalcs` were lowered by that drop, both probes measured on one build
  (`bench/perf/probe-change.json`); `PERF_TRACE_FORCED=1` shows whose script forced what.
- **The timed perf check runs on a self-hosted runner on kothar-ci** (`.github/workflows/perf.yml`): user `gha-perf`
  (no sudo, can't read other homes), label `kothar-perf` only, one runner so one perf job at a time (no workflow-wide
  concurrency group: it would cancel queued PRs' required check). It never runs fork code: the job skips PRs from
  forks, and the repo requires approval before any outside contributor's workflow runs, so a fork can't aim its own
  workflow at the runner. "Machine too busy" (exit 75) passes with a warning instead of failing. The runner job sits
  between two GitHub-hosted jobs (`perf-gate`, `perf-timing`, the required check), so an offline runner is skipped,
  not queued for a day.
- **One flock lock for browser work on kothar-ci** (`scripts/ci-lock.mjs`, in `/run/lock/kothar-ci`, which both
  `kothar` and `gha-perf` can reach): the timed run takes it alone, browser runs share it, and a gate stops browser work
  slipping in ahead of a waiting perf run. Busy CPUs made single scroll runs read 20 to 93 dropped frames; the limits
  stay, the noise goes. A perf run that can't get it in 20 minutes is "not measured", never a pass or a fail.
- **Markdown is read with `remark-read.ts`, not remark-gfm or remark-math**: those also register a Markdown writer,
  which put ~24 kB the window never runs into its launch code. **KaTeX's CSS loads with KaTeX** (`katex.css`, imported
  by `katex-late.ts` and the Notes editor), not from `styles.css`: ~25 kB of launch CSS for math most chats never show.
  Tailwind skips `*.test.ts(x)`, so class names only tests mention make no CSS. The Notes editor's own styles
  (`markdown-editor.css`) load with it the same way. **No Motion `animate()` in the window**: it brings ~18 kB of
  timeline code into the launch code; a one-off spring is the browser's `el.animate()` with `springCss()`.
  **Never pass a Radix namespace as a value** (`kit={DropdownMenu}`): it keeps every part of that library in the app.
  menu.tsx passes the four parts its rows use, by name, which cut ~9.8 KB from the launch code.
- **A `tok-*` rule never declares a custom property** (`syntax-colours.test.ts`): a code block has thousands of spans,
  and a `--tok` on each made code rows ~50% slower to style, which the speed check saw as slower scrolling. A diff
  line sets its mixed colours once (`diff-tints.css`), kept out of `styles.css` because Tailwind writes each
  `color-mix()` there twice.
- **Light-or-dark colours key off `data-scheme` on `<html>`, never `light-dark()`** (`styles.css`, `themes.tsx`): the
  build rewrites `light-dark()` to follow the computer's `prefers-color-scheme`, so Kothar's own Light or Dark lost to
  the Mac's. Don't bring `light-dark()` back into the window's CSS (`scheme-pick.test.ts`, `bench/a11y/scheme.ts`).
- **A popover names itself** (`aria-label` on Radix `Popover.Content`, menu.tsx, actions-list.tsx): Radix gives it
  `role="dialog"`, and an unnamed dialog is read as just "dialog". A listbox holds only options: its headings and
  empty lines are `role="presentation"`, and Settings' groups aren't `role="group"` inside the tablist (each tab names
  its group with `aria-describedby`). Anything else hides the options or tabs from screen readers.
- **Esc under a tooltip goes to the popup** (controls.tsx): a tooltip is Radix's top dismissable layer, so it used to
  take the Esc and leave the popup open. The tooltips close and the same key is sent again to the same element a
  frame later.
- **A finished turn is said once, never streamed** (chat/turn-announcement.ts): the live region says "Reply finished",
  the error, or the extension's wait ("Paused for usage limit · resumes at …"), only for a turn this window saw
  running. Reading streamed text as it arrives would talk over everything.
- **Scroll bugs only a real trackpad shows are read from Debug mode's scroll recorder** (chat/scroll-recorder.ts,
  core's scroll-debug.ts), not guessed at: a Mac's momentum and its fingers at rest can't be made on Linux or through
  Chrome's synthetic input. In Debug mode the transcript keeps its wheel and scroll events, every move Kothar makes with
  why (`put`'s reason), the row being read, rows resizing and their kept heights marked, and Chrome's layout shifts (what
  moved, by how much) in `chats/<id>/scroll-debug.jsonl`. Off, a note is one flag check and nothing is sent. Try a page
  zoom that isn't 100% (⌘+) too: at 110% the browser rounds lengths a whole-pixel screen doesn't, and a 1px shake
  seen only there came from Kothar keeping a rounded height and the browser rounding it again.
- **Learned skipping a batch it couldn't check is Debug mode only** (`extensions/memory/learned.ts`, `failed`): it goes
  on with new messages by itself and the user can do nothing about it, so it's reported as retrying, not as a red
  toast. A cause the user must fix (a sign-in, a usage limit) still shows, from the first failure's own text.
- **A prompt drawn under its setting waits behind one quiet "Edit …" line** (`BelongingTo` in settings/extensions.tsx),
  a `<details>`, so search's reveal opens it: few people change Memory's What counts as a rule, and a big mono box in
  the middle of the page read as something to fill in.
- **Claude Code's models come from its own initialize reply, asked at detect time** (`initializeReply` and `modelsOf`
  in `adapters/claude-code.ts`): a short-lived headless claude with nonessential traffic off answers it with no prompt,
  no model call and no request at all (checked against a local API stand-in, Claude Code 2.1.354), then is closed. Its
  list names only each family's newest, so the fixed `MODELS` stay offered beside it (older versions still run and
  saved picks name them) and are the whole list when it gives no reply. Don't cache the list from sessions instead.
- **A file a message names outside the chat's folders is a link to Finder, never silently opened** (`check`,
  `revealFile` and `openFile`'s `outside` in core `file-links.ts`; `OutsideLink` in ui `file-links.tsx`): the core
  answers an absolute path that exists elsewhere as outside (only that path, never a listing; relative paths are looked
  for in the chat's places only), a click shows it in Finder, and Open asks first. `file.open` refuses it without
  `outside`, so an agent's link still can't make the user's apps open something anywhere on the Mac. Don't go back to
  answering not found: a file saved to Downloads read as plain text with no way to get to it.

## Pull requests

- Keep PRs small and about one thing. Run the [checks](#checks) first.
- Base your PR on `main`.
- Change an open PR with a new PR on top rather than amending it, unless it's needed to pass CI.
- [Sign off](#sign-off-dco) every commit.

## Adding an engine adapter

One file in `packages/core/src/adapters/`, implementing `Adapter` from `shared.ts`:

- `detect(machine)`: installed, signed in, and which models.
- `start(machine, options, emit)`: returns `prompt`, `interrupt`, `respond`, `close`, optionally `answer` and `steer`,
  and emits common events (`EngineEvent` in `@kothar/extension-api`). Every tool call carries a common kind (`shell`,
  `edit`, `read`, `search`, `fetch`, `mcp`, `other`).
- Optional: `complete` (one-shot calls, used by Memory) and `accounts`.
- Optional: `userSetup(machine)`, what the engine knows about the user's setup. Today only `recentFolders`, the folders
  it worked in lately, for Import projects: read only each session's working folder and time from the engine's own
  history, with `recentFoldersIn` (`adapters/history.ts`).
- Wanted: `turn.usage` before `turn.completed` with only what the engine reports, and `options.onUsage` from
  `complete`. For running totals, emit the change since the last turn (see Codex).
- Wanted: `tools`, each with a capability and group (`core`, `replaced`, `outside`), so Settings can switch them; emit
  `tools.listed` when a session starts if the engine reports its list.

Rules:

- Start processes only through the `Machine` you're given, never `child_process`.
- Read JSON lines with `onJsonLines` (`adapters/jsonl.ts`), never `readline`: JSON strings may contain U+2028/U+2029.
  Use `rpcClient` (`adapters/rpc.ts`) for JSON-RPC, and `adapters/acp.ts` for ACP engines.
- Label errors with `withKind(error, YOUR_ERRORS)` (`adapters/error-kind.ts`); extensions read the label.
- Take environment and home folder as arguments, like `createPi`.
- Record real output once into `adapters/fixtures/<engine>/*.jsonl` and replay it (see `pi.test.ts`).
- Register it in `registered` in `packages/core/src/main.ts`.

## Writing an extension

The [extension documentation](https://kothar.sh/docs/writing-an-extension/) has the guide and full API reference; the
[examples page](https://kothar.sh/docs/build/examples/) walks through four core extensions. Its pages live in
`extension-documentation/`, and the wiki loads them in place.

- A core extension is `extensions/<id>/index.ts`, default-exporting an `Extension` whose `id` is the folder name, with tests
  beside it and a `package.json` named `@kothar/extension-<id>`.
- Import only `@kothar/extension-api` at runtime.
- Reach Kothar's data through the host: `host.storage`/`chatStorage`/`everyChatStorage` for files, `host.home` and
  `host.now()` for home and time, `host.space(chatId).checkouts` and `onSpaceRemoved` for checkouts.
- The core creates and removes checkouts; a repo with no commits isn't checked out yet.
- `host.createChat({ parentId })` children share the space's checkouts when quiet; pass `checkout: 'own'` or
  `'shared'` to choose.
- If the API lacks something, add the smallest generic change to `packages/extension-api/index.ts` and the core in
  its own PR, update `extension-documentation/reference/`, then build on top.

Git ([kothar-git](https://github.com/billwang7599/kothar-git)) and Notes
([kothar-notes](https://github.com/billwang7599/kothar-notes)) are community extensions with repos of their own, MIT
licensed, installed from the Marketplace. Change one there, with its tests, and publish a release.

Themes and other community extensions live outside this repo: start from
[kothar-sample-extension](https://github.com/billwang7599/kothar-sample-extension) or
[kothar-themes](https://github.com/billwang7599/kothar-themes#make-your-own-theme), then
[submit to the catalog](https://github.com/billwang7599/kothar-marketplace#submit-a-theme-or-extension).

## Old names

Extensions were "mods", and subagents were called "workers" for a while. These places still read the old names in saved data; don't
remove them, and don't use the old names in new code.

- `chat-store.ts` `renameEntry`: old log entries `subagent.report` and `mod.note`.
- `catalog-check.ts`: catalog entries with `kind: 'mod'`.
- `memory.ts`, `message-edits.ts`, `ui/src/state.ts`: subagent reports starting `[subagent "…"]`.

## Releasing

Pushing a `v*` tag runs `.github/workflows/release.yml` on a macOS runner: it builds, signs, notarizes and staples
the app and DMG (`packages/desktop/scripts/signing.ts`), checks them with `spctl`, and publishes a GitHub Release with
`Kothar-<version>-arm64.dmg` (the website's Download link, `kothar.sh/download`, redirects to the newest) and the
update files: `Kothar-<version>-arm64-mac.zip`, its `.blockmap` and `latest-mac.yml`. Installed copies read
`latest-mac.yml` from the newest release, so a release without it (or with a wrong hash) updates no one;
`packages/desktop/scripts/release-files.ts` checks it before anything is published. A tag with a hyphen makes a
pre-release, which installed copies skip. **Actions → Release → Run workflow** is a dry run that publishes nothing.

### Secrets (one time)

Under the repo's Settings → Secrets and variables → Actions. The job names any that are missing. The repo has them all (the
certificate, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`), and a dry run on `main` passed, so a pushed
tag does the whole release.

| Secret | What it is |
|---|---|
| `MACOS_CERTIFICATE_P12` | Developer ID Application certificate and key, base64 `.p12` |
| `MACOS_CERTIFICATE_PASSWORD` | the `.p12`'s export password |
| `APPLE_API_KEY_P8` | App Store Connect API key (Developer role), base64 `.p8` |
| `APPLE_API_KEY_ID` | that key's ID |
| `APPLE_API_ISSUER` | the Issuer ID above the keys list |

Or, instead of the API key, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` (`338W2JWGTX`). Export
the `.p12` from Keychain Access (My Certificates → the Developer ID certificate with its key → Export), download the
`.p8` from App Store Connect → Users and Access → Integrations (only once), and encode each with
`base64 -i <file> | pbcopy`. Delete the local copies afterwards.

### Cutting a release

1. Bump `version` in `packages/desktop/package.json` in a PR and merge it. The tag must match it.
2. `git switch main && git pull && git tag v0.2.0 && git push origin v0.2.0`
3. Watch Actions → Release. If it fails, fix `main` and move the tag (`git tag -f`, `git push -f origin v0.2.0`) or
   bump the version.

### Releasing from your Mac (fallback)

If the workflow can't run (expired secrets, Actions down), the same release can be built locally, with the Developer ID
certificate and the `kothar-notary` profile on your Mac (`packages/desktop/README.md`):

1. Steps 1 and 2 above (bump, merge, push the tag). If the tag's workflow run fails, that's fine.
2. `npm ci && npm run package`. Its first line must say it's signed and notarized.
3. `cd packages/desktop && node scripts/release-files.ts upload v0.2.0`. It checks `latest-mac.yml` against the zip,
   then creates the release with every file (or adds them to an existing one).

## Licence of contributions

Contributions take the licence of the files they change: MIT for `packages/extension-api/`
([LICENSE](packages/extension-api/LICENSE)), FSL-1.1-ALv2 for everything else ([LICENSE.md](LICENSE.md)).

## Sign-off (DCO)

Sign off every commit (`git commit -s`) to certify the [Developer Certificate of Origin](https://developercertificate.org/).
The `Signed-off-by` line must match the commit's author.
