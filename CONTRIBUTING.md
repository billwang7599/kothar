# Contributing

How to run, test and change Kothar. What it does for users is in [README.md](README.md). The app's look and taste are
in [packages/ui/DESIGN.md](packages/ui/DESIGN.md), its layouts and the checklist every UI PR runs in
[packages/ui/PATTERNS.md](packages/ui/PATTERNS.md), and the website's design in [website/DESIGN.md](website/DESIGN.md).
Longer notes live in [docs/](docs/): [decisions](docs/decisions.md), [testing](docs/testing.md),
[performance](docs/performance.md) and [releasing](docs/releasing.md).

## Running from source

Needs **Node 26+** and macOS for the full app (core and UI also run on Linux, as in CI; Linux sandboxes with bubblewrap 0.5.0 or newer when `bwrap` is installed).

```sh
npm ci
npm run dev       # core on ws://127.0.0.1:4317, UI on http://localhost:4318, in a browser tab
npm run desktop   # builds the UI, then opens the Electron app
```

`npm run dev` uses your real main folder (`~/Library/Application Support/Kothar/`). Keep it apart with
`KOTHAR_GARAGE=/tmp/k/main KOTHAR_WORK=/tmp/k/work npm run dev`. The desktop app uses the same ports, so quit Kothar
or move the dev copy with `KOTHAR_PORT`, `KOTHAR_UI_PORT`, `KOTHAR_UI_ORIGIN` and `VITE_KOTHAR_CORE_URL`. Other
variables are read in `packages/core/src/main.ts`. The fake engine (scripted replies, no model) appears only with
`KOTHAR_DEV` (set by `npm run dev`) or `KOTHAR_ENGINE=fake`. Building the Mac app is in
[packages/desktop/README.md](packages/desktop/README.md).

## Checks

CI (`.github/workflows/ci.yml`) runs these on Linux for every PR. Run them before you push:

```sh
npm run lint                   # oxlint
npm run typecheck              # tsc for core, cli, ui, desktop, extensions and the website's worker
npm run check:doc-samples      # the extension docs' TypeScript samples compile; every page has a wiki description
npm run check:settings-names   # every Settings path the docs name exists in the app
npm run check:test-waits       # no test sleeps for a fixed time
npm test                       # vitest, every package and extension
npx vitest run packages/core/src/memory.test.ts   # one file
```

The rules behind them, with how to replay a failure, are in [docs/testing.md](docs/testing.md). In short:

- **Tests never call real models or engines.** Use the fake adapter and fake machine; adapters replay recorded output.
- **Tests never sleep for a fixed time.** Wait for the thing itself or use fake timers.
- **Tests don't depend on their order.** CI runs the suite a second time shuffled.
- **Memory has a budget** (`extensions/memory/budget.test.ts`); tripping it means memory got worse.
- **Accessibility holds:** CI's **a11y** job runs axe-core and the keyboard paths on every main surface
  (`npm run a11y:check`).
- **Scrolling holds:** after a change to the chat's scrolling, run `scripts/check-scroll-erratic.mjs` and
  `scripts/check-scroll-up.mjs` on kothar-ci.
- **A job on kothar-ci cleans up after itself:** run its commands through `scripts/ci-job.mjs`
  ([docs/testing.md](docs/testing.md#jobs-on-kothar-ci)).
- **Avoid `useEffect` and `useLayoutEffect` in the UI.** Lint rejects new ones
  ([packages/ui/DESIGN.md](packages/ui/DESIGN.md#effects)).
- **Performance only gets better.** Every PR gets a **Perf** check that fails on any slowdown against
  `bench/perf/baseline.json`; run `npm run perf:check` on kothar-ci to find out sooner. The scenarios, margins and the
  kothar-ci lock are in [docs/performance.md](docs/performance.md).

## Repo map

```
packages/
  core/            one Node process that drives engines and owns chats (@kothar/core)
    src/main.ts          startup: environment, main folder, adapters, extensions
    src/core-process.ts  the core as its own process: start-up lines, signals, restart in place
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
bench/             public benchmarks: perf, memory, browser, accessibility
docs/              decisions, testing, performance, releasing
website/           kothar.sh (Astro + Starlight), its own npm project
```

The core loads every `extensions/<id>/index.ts` at startup; the folder name must match the extension's `id`. Code
changes to these need a restart (community extensions update without one); on/off and settings apply from the next message.

## Words

| Word | Meaning |
|---|---|
| Engine | A coding-agent CLI Kothar drives: Claude Code, Codex, OpenCode, Antigravity, or an ACP agent. |
| Adapter | Translates one engine's headless protocol into Kothar's common events. |
| Session | One run of an engine. Every message starts a fresh one; nothing resumes. |
| Chat | An endless conversation owned by Kothar, backed by a series of sessions. |
| Space | A top-level chat with its own folders, files and `AGENTS.md`. Its agent is the **lead**. |
| Subagent | A child chat for one task (`spawn_subagent`, or `host.createChat({ parentId })`). Its final reply wakes the lead. |
| General | The space a new install starts with (id `main`; the Home chat until 0.6.3, `home-to-space.ts`). An ordinary space. **Home** is the screen the window opens on (the Inbox in the code). |
| Extension | Adds features through the public API. **Core** ones live in `extensions/`; **community** ones come from the Marketplace. Core ones marked `alwaysOn` (Spaces and guide, Skills, Plan, MCP servers, Processes, Reconnect) have no switch. |
| Setup | A saved engine, model, thinking level, extensions to leave out and instructions. |
| Main folder | Kothar's folder of plain files: settings, accounts, every chat. The code and `KOTHAR_GARAGE` still call it the garage. |
| Machine | Where processes run. Only the local machine exists today. |

A **tool** is something an agent calls. Never call an extension a tool.

## Design rules

1. **Core is what nearly everyone needs, or what others build on.** A feature is core if about 99% of AI users would
   want it (Browser, MCP servers, Memory, Plan, Skills), or if extensions and Marketplace items build on it (Skills, MCP
   servers, Processes, subagents). Everything else is a community extension (Git, Notes, Artifacts, Bookmarks,
   Research). A core feature costs nothing until it's used (Browser stays off until Chrome is connected once).
2. **Core extensions use only the public API.** If it lacks something, add a small generic API change in its own PR
   first, never a private hook.
3. **Extensions never import the core at runtime.** `@kothar/core` may only be a test `devDependency`.
4. **Engines are black boxes, always headless.** Drive them only through their headless protocol and the inputs every
   engine takes (prompt, instructions, MCP servers). Sessions start clean, without the user's plugins or MCP servers.
5. **Engine-specific code stays in its adapter.** Shared types get no engine-only fields.
6. **Adapters never start processes themselves.** They go through a `Machine`.
7. **Kothar owns the context.** Each session sees only what Kothar gives it.
8. **State is plain files** in the main folder, not a database.
9. **Pass dependencies in.** Core modules take home folder, environment, clock and machine as arguments; only startup
   reads `os.homedir()`, `process.env` or `Date.now()`.
10. **Worktrees are made in code**, never by agent instructions. The core decides, from Settings → General → Where
    agents edit (or the folder's own pick), whether an agent edits the folder itself or a worktree it makes before the
    session starts, and tells the agent which.

Choices the next contributor might otherwise undo are in [docs/decisions.md](docs/decisions.md). Add one line there
when you make one.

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
- Optional: `complete` (one-shot calls, used by Memory), `accounts`, and `userSetup(machine)` with `recentFolders` for
  Import projects (read only each session's folder and time, with `recentFoldersIn` in `adapters/history.ts`).
- Wanted: `turn.usage` before `turn.completed` with only what the engine reports (for running totals, the change since
  the last turn, as Codex does), `options.onUsage` from `complete`, and `tools` with a capability and group so Settings
  can switch them, plus `tools.listed` when a session starts if the engine reports its list.

Rules:

- Start processes only through the `Machine` you're given, never `child_process`.
- Read JSON lines with `onJsonLines` (`adapters/jsonl.ts`), never `readline`: JSON strings may contain U+2028/U+2029.
  Use `rpcClient` (`adapters/rpc.ts`) for JSON-RPC, and `adapters/acp.ts` for ACP engines.
- Ask a short-lived process one thing with `askOnce` (`adapters/ask-once.ts`), which always ends it, and follow a browser
  sign-in with `watchLogin` (`adapters/browser-login.ts`).
- Label errors with `withKind(error, YOUR_ERRORS)` (`adapters/error-kind.ts`); extensions read the label.
- Take environment and home folder as arguments, like `createPi`.
- Record real output once into `adapters/fixtures/<engine>/*.jsonl` and replay it (see `pi.test.ts`).
- Register it in `registeredAdapters` in `packages/core/src/main.ts`.

## Writing an extension

The [extension documentation](https://kothar.sh/docs/writing-an-extension/) has the guide and full API reference, and
[examples](https://kothar.sh/docs/build/examples/) to copy. Its pages live in `extension-documentation/`.

- A core extension is `extensions/<id>/index.ts`, default-exporting an `Extension` whose `id` is the folder name, with
  tests beside it and a `package.json` named `@kothar/extension-<id>`. It imports only `@kothar/extension-api` at
  runtime.
- Reach Kothar's data through the host: `host.storage`, `chatStorage` and `everyChatStorage` for files, `host.home` and
  `host.now()` for home and time, `host.space(chatId).checkouts` and `onSpaceRemoved` for worktrees. The core makes
  and removes them (none yet for a repo with no commits); `host.createChat({ parentId })` takes `checkout: 'own'` or
  `'shared'`.
- If the API lacks something, add the smallest generic change to `packages/extension-api/index.ts` and the core in its
  own PR, update `extension-documentation/reference/`, then build on top.

Community extensions (Git, Notes, Artifacts, Bookmarks, Research and the rest) live in MIT repos of their own,
listed in [extensions/README.md](extensions/README.md); change one there and publish a release. To make a new one,
start from [kothar-sample-extension](https://github.com/billwang7599/kothar-sample-extension) or
[kothar-themes](https://github.com/billwang7599/kothar-themes#make-your-own-theme), then
[submit it to the catalog](https://github.com/billwang7599/kothar-marketplace#submit-a-theme-or-extension).

## Old names

Extensions were "mods" and subagents were "workers" for a while. These places still read the old names in saved data;
keep them, and don't use the old names in new code: `chat-store.ts` `renameEntry` (log entries `subagent.report`,
`mod.note`), `catalog-check.ts` (`kind: 'mod'`), and `memory.ts`, `message-edits.ts` and `ui/src/state.ts` (subagent
reports starting `[subagent "…"]`).

## Releasing

Bump `version` in `packages/desktop/package.json` in a PR, merge it, then push a matching `v*` tag from `main`.
`.github/workflows/release.yml` builds, signs, notarizes and publishes the GitHub Release. The secrets, steps and the
fallback from your own Mac are in [docs/releasing.md](docs/releasing.md).

## Licence of contributions

Contributions take the licence of the files they change: MIT for `packages/extension-api/`
([LICENSE](packages/extension-api/LICENSE)), FSL-1.1-ALv2 for everything else ([LICENSE.md](LICENSE.md)).

## Sign-off (DCO)

Sign off every commit (`git commit -s`) to certify the [Developer Certificate of Origin](https://developercertificate.org/).
The `Signed-off-by` line must match the commit's author.
