# Decisions

Short records of why things are the way they are. One line each; link to a plan or PR for the detail.

- **Core is what nearly everyone needs, or what others build on.** This replaces "small core, when in doubt make it
  an extension" (design rule 1 in CONTRIBUTING.md). A feature is core if about 99% of AI users would want it (Browser,
  MCP servers, Memory, Plan, Skills) or if extensions and Marketplace items build on it (Skills, MCP servers,
  Processes, subagents); everything else is a community extension (Artifacts, Bookmarks, Notes, Research). Browser
  stays core under this test: most people want their agent to browse, and only Kothar's own reviewed code should drive
  a signed-in Chrome. A core feature still costs nothing until it's used and stays lean, so size alone is no longer a
  reason to move something out.
- **Only Kothar's own parts are core.** Home (since back, below), Skills, Plan, MCP servers, Memory, Processes and Reconnect stay in
  `extensions/`, with usage limits (meter, `/usage`, warnings) in the core and app. Home, Artifacts, Browser, Research,
  Inspector, Podcast, Second opinion and Account switching (Usage limits' automatic switching), then Bookmarks, moved
  to their own MIT repos and the Marketplace, as Git and Notes did; `moved-out.ts` rounds 2 and 3 offer each to an
  older install that had it on. Their install-time settings migrations were dropped in their repos (Research's Quick default, Account
  switching's old switch), since on a Marketplace install they'd run as if for an old garage.
- **Home came back into Kothar.** Home is the user's assistant and Kothar's help, the place a new user lands, so it
  can't be optional: it's core again (`extensions/home`, `alwaysOn`), with a guide (`extensions/home/guide.md`)
  that ships with each version and that Home reads through its `kothar_guide` tool when asked how Kothar works.
  `MOVED_BACK` in `moved-out.ts` stops it being offered from the Marketplace and uninstalls a Marketplace copy at
  startup, before it loads, so Kothar's own takes over `chats/main` and its settings by the same id; no notice.
- **Browser came back into Kothar.** Agents browsing is a basic ability, like Plan and MCP support, and its safety
  rules (only Kothar's tab group, never the user's other tabs, the user signs in themselves) belong in Kothar, not a
  community extension. It's core again (`extensions/browser`), off on a new install until the user turns it on
  and connects Chrome once, then on in every space. `MOVED_BACK` uninstalls a Marketplace copy at startup; round 4 of
  `moved-out.ts` keeps it on for an install that had it on. The Chrome extension's folder stays where the Marketplace
  copy wrote it (`<garage>/extensions/browser/chrome-extension/`), so a Chrome that loaded it keeps it.
- **Browser has a Settings page of its own, never a row on Extensions.** To the user it's a core feature, not an
  extension to find and switch on, so Settings → Browser sits in the nav under Features, and the Installed
  list, its search entries and the Marketplace never list it. Under the hood it's still the `browser` extension: the
  page is its extension page (switch, Connect Chrome and pairing, the out-of-date notice, options), with its settings,
  anchors and data unchanged. `OWN_PAGES` in `settings/search.ts` names it; `pageOf` sends old
  `kothar:settings/extension:browser` links, and links to its old row, to the new page. A community copy with the same
  id stays an ordinary extension. No side panel: Settings → Browser is its only place.
- **Every part of Kothar left the Extensions tab.** Plan, Memory, Skills, MCP servers and Browser have pages of their
  own under Features (`OWN_PAGES`, `SETTINGS_GROUPS` in `settings/page-list.ts`); Reconnect and any later one are
  sections of Agents, and their prompts (with Processes' and Home's) sit in Agents › Prompts (`placeOf`). There is no
  Extensions tab now: each extension installed from the Marketplace or a folder is its own row under Installed (see
  CONTRIBUTING.md's Decisions). The old Built-in and Community tabs, and their setup dialog, are gone. Install dates
  come from `installed.json`: its `installedAt` is the latest write, and `firstInstalledAt` is kept across updates.
- **Browser reads a page once it's usable, not once it's idle.** `browser_open` waits for the document to be ready
  (DOMContentLoaded), then at most 1.5s for the requests the content needs (document, scripts, styles, fetches) to go
  quiet. Pictures, fonts, beacons and streams don't count, a request open over a second (a long poll) stops counting,
  and a new document drops the old one's requests. Before, a page that polled or held a request open cost 30s per open
  and 3–10s per action for the rest of the tab's life. Measured with `extensions/browser/bench/speed.ts`.
- **First-run setup asks only for an engine.** Setup is Pick your AI, then Where do you want to start? only when
  there's something to import. Extensions aren't a setup step: they come from the Marketplace when wanted.
- **A chat whose extension isn't here waits for it.** A chat.json naming an extension that no loaded extension
  declares (Home, uninstalled or off as a community extension) isn't loaded: it stays in the garage untouched and
  unshown, with every subagent below it, until the extension declares it again. Before, it loaded as an ordinary space
  and its cut-off subagents were reported to it or removed. Its folder still counts in `everyChatStorage`, so Memory's
  storage totals don't change. The notice for extensions that left Kothar asks once for all of them (**Install all**)
  past two, so it never grows a row of buttons.
- **No core rewrite for now.** The backend stays TypeScript; we do not rewrite the core in Rust/C. The core's
  per-message work is already sub-millisecond and dwarfed by model/engine waits, so there's no CPU hot spot to chase.
  Revisit per [docs/plans/core-architecture.md](plans/core-architecture.md): move a piece to native only if it ever
  proves to be a real hot spot, and separately plan out-of-process extensions over a streaming protocol.
- **Memory points agents past summaries for exact details.** The zoom instructions say summary lines drop exact
  paths, numbers, names, wording and reasons, to zoom down to the message for them, and to say it isn't sure rather
  than answer from a summary; a zoom result holding a summary ends with the same pointer. It lives only in the fixed
  instructions and in zoom results, never in the memory view, so the cached view stays byte for byte the same.
- **Agents look before they state an exact detail; the summarizer's wording stays as it was.** The hard-recall
  bench's worst miss wasn't a lost fact but a reworded one ("Saturday is stocktake" became "weekend counts
  unreliable"), which the agent trusted every run. The zoom instructions now call a line a lead, not an answer: search
  for the message (one call, not a level at a time) or zoom(id, 1) before stating one, else say it isn't sure.
  A summarizer rule to copy such details word for word or drop them with a pointer ("(reason given)") was tried twice
  on the bench and not kept: it ended rewording, but summaries dropped more facts outright, so fewer were in view at
  the end (18 and 13 of 26, against 21). See bench/RESULTS.md. Making coarse lines longer or starting with more fine
  ones was also rejected: it raises every message's cost to fix what one search already fixes.
- **The memory benchmark is public and lives in this repo.** [bench/](../bench/) replays recorded chats against
  plain Claude Code with Kothar's own memory code from the repo, so a change that makes memory dearer or forgetful shows
  up in review, and anyone can rerun it for free. It's its own npm project (not a workspace); its tests run in CI and
  never call a model. Results are published with where Kothar loses ([bench/RESULTS.md](../bench/RESULTS.md)).
- **Agents can pick a subagent's model, off by default.** Settings → Agents → Subagents → **Agents pick models**
  adds `model` (and `engine`, when a model id is on more than one engine) to `spawn_subagent`, listing only models of
  engines that are on and signed in. It's off by default because the user's model lists already say what subagents
  cost; an agent choosing a pricier model on its own would spend the user's limits without them deciding it. A named
  model wins over `role`, and an unavailable one is refused with the valid choices rather than falling back, so the
  agent never believes a subagent runs on something it doesn't. Off, the schema has no `model`, so the tool is exactly
  as before.
- **Open files with is a short list of rows, not a row per file type.** Settings → General → **Open files with**:
  **Code and text** (the same `editor` / `editorCommand` keys as before, so an earlier pick carries over, for files
  `isCodeFile` in `editors.ts` counts as code or text, and folders), then **PDFs**, **Pictures** and **Everything
  else** (`settings.openWith`, each an `.app` path, absent for the default app), then rows the user adds for one file
  type (`openWith.types`, `.md` → an app). A file takes, in order: a row added for its type, Code and text, its kind's
  row (`openWithFor` in `open-with.ts`). Four rows plus additions give per-type control without a long list. Each
  row's picker lists only the apps LaunchServices says open that type (`NSWorkspace
  URLsForApplicationsToOpenContentType` through `osascript -l JavaScript`, one call, kept 10 minutes, nothing over the
  network); **Other app…** is macOS's own `choose application`, from the core, so it works in a browser tab too. An
  app that's an editor Kothar knows still opens at the line through the tool inside that app. Added types take apps
  only (no Terminal or command): those stay on Code and text.
- **What launch doesn't draw loads late.** The window's code was one 2.26 MB file. KaTeX loads the first time a text
  has math (a formula holds its place as an empty span until then, never its TeX as code); the Notes editor
  (CodeMirror) and Settings load once the window is idle after launch, or on first need (`late.ts`). Not React.lazy
  with Suspense: a lazy view suspends on its first draw even when its file is in, and React holds Suspense content
  back up to 300 ms after a fallback, so a late view draws at once when its code is in and shows no spinner before.
  React has a file of its own (`vite.config.ts`). The Marketplace, Import from your setup, the work-folder dialog and
  the folders panel's rows load the same way, and so do extension panels (`extension-viewer.tsx`) and the changes
  line's diff view; what the launch path needs from them lives in small files beside them (`market-shared.tsx`,
  `setup-store.ts`, `setup-session.ts`, `context-parts.tsx`, `extension-links.ts`, `diff-paint.ts`), so import from those, never the
  late file, or it comes back into launch code. The setup screen stays in launch code: it holds the intro, which plays
  on every launch, and loading it as its own file added a long task to the intro. Motion's engine (`domAnimation`)
  stays too: waiting for it as its own file held the first frame back into the intro the same way, and Motion's async
  form lets an early animation jump. Anything the first frame needs stays in launch code.
- **Syntax highlighting loads late too.** The Lezer parsers behind code and diff views (`highlight.ts`, ~260 kB) load once the
  window is idle after launch, or at once when a code view first needs them (`code-colours.ts`, which also holds the
  language names, so knowing whether a file colours costs nothing). Until then a view draws its text plain in the same
  font, size and boxes, so only colours change; with a code view as the first thing on screen, it stayed plain 0 ms at
  the median (at most 20 ms) on kothar-ci, as the idle fetch usually lands first.
- **Code blocks in chat get syntax highlighting the same way.** A fenced block in Markdown (`markdown.tsx`) uses the
  same late parsers, no second highlighter or loader. Its runs are spans inside the block's own `<code>`, so text and
  boxes match the plain draw. Blocks over 8,000 characters stay plain: parsing is cheap (about 0.5 ms per 1,000), but
  each token is a span, and a reply arriving with ~3,000 of them (10,000 characters) dropped frames on kothar-ci. A
  streaming reply's last block waits until the reply moves past it, so an open fence isn't parsed every frame. Runs
  are kept per block (200), so a row loaded again on scroll isn't parsed again.
