# Decisions

Short records of why things are the way they are, so the next contributor doesn't undo them. Add one when you make
such a choice: a bold line saying what was decided, then why, naming the code it lives in.

## Product and core

- **Core is what nearly everyone needs, or what others build on.** This replaces "small core, when in doubt make it
  an extension" (design rule 1 in [CONTRIBUTING.md](../CONTRIBUTING.md#design-rules)). A feature is core if about 99%
  of AI users would want it (Browser, MCP servers, Memory, Plan) or if extensions and Marketplace items build on it
  (Skills, MCP servers, Processes, subagents); everything else is a community extension (Git, Notes, Artifacts,
  Bookmarks, Research). Browser stays core under this test: most people want their agent to browse, and only Kothar's
  own reviewed code should drive a signed-in Chrome. A core feature still costs nothing until it's used and stays
  lean, so size alone is no longer a reason to move something out.
- **What's in `extensions/` is Kothar's own.** Spaces and guide (`extensions/home`), Memory, Plan, Skills, MCP servers, Processes, Reconnect and
  Browser live there; usage limits (meter, `/usage`, warnings) are in the core and app. Git, Notes, Artifacts,
  Bookmarks, Research, Inspector, Podcast, Second opinion and Account switching moved to their own MIT repos and the
  Marketplace; `moved-out.ts` offers each once to an older install that had it on. Their install-time settings
  migrations were dropped in their repos (Research's Quick default, Account switching's old switch), since on a
  Marketplace install they'd run as if for an old main folder.
- **The Home chat is an ordinary space now, General** (`home-to-space.ts`): with Home the screen, a second place called
  Home that worked unlike every space had to be explained. What only it could do every space can: make a space and read
  the guide (`create_chat`, `kothar_guide`, `extensions/home`). The extension keeps its id: `MOVED_BACK` in
  `moved-out.ts` uninstalls an old Marketplace copy by it before that could claim `chats/main`, and what the user set for
  its tools is saved under it.
- **The Home chat's upgrade has no "done" mark** (`home-to-space.ts`): 0.6.3 takes the chat back when it runs again, so a
  mark would leave it hidden from then on. What makes it Home (`extension: 'home'`) is what's looked for, as the chat is
  read, so a disk that can't be written still opens it. 0.6.3 also writes over its name, folders and files, so General
  keeps a copy of them beside its info (`asSpace` in chat.json, which 0.6.3 carries along unread): a chat the user renamed
  gets that name back, not General. The edited role goes to the space's `AGENTS.md`, which Memory makes into learned
  rules, less every sentence already there, in the role Kothar shipped, or in an `AGENTS.migrated*.md`, so a rule the
  user deleted stays deleted. It's written before chat.json says the chat is a space: a quit in between does it again,
  and finds it done.
- **A new install starts with General, only while no chat folder is on disk** (`noChatsYet`): "none loaded" would also be
  a main folder whose chats are damaged. So a General the user deleted never comes back, and the last space can't be
  deleted (`isLastSpace`): Home's message box always needs one to write to.
- **Browser came back into Kothar.** Agents browsing is a basic ability, like Plan and MCP support, and its safety
  rules (only Kothar's tab group, never the user's other tabs, the user signs in themselves) belong in Kothar, not a
  community extension. It's core again (`extensions/browser`), off on a new install until the user turns it on
  and connects Chrome once, then on in every space. `MOVED_BACK` uninstalls a Marketplace copy at startup; round 4 of
  `moved-out.ts` keeps it on for an install that had it on. The Chrome extension's folder stays where the Marketplace
  copy wrote it (`<garage>/extensions/browser/chrome-extension/`), so a Chrome that loaded it keeps it.
- **Loading the Kothar Chrome extension is a drag, not a picker.** Settings → Browser opens `chrome://extensions`
  (Mac only: Chrome on Windows and Linux drops a `chrome://` address from its command line, so there it's text to
  copy) and shows the folder in Finder; with Developer mode on, Chrome's page loads a dropped folder without a picker
  (`drop_overlay` is enabled by `inDevMode`). Load unpacked with ⌘⇧G stays folded away as the fallback. A copy that
  reloads and comes back as old was loaded from another folder; adding Kothar's replaces it (same id), so there's no
  remove step. Don't go back to the picker first: it hides Kothar's folder.
- **Browser has a Settings page of its own, never a row on Extensions.** To the user it's a core feature, not an
  extension to find and switch on, so Settings → Browser sits in the nav under Features, and the Installed
  list, its search entries and the Marketplace never list it. Under the hood it's still the `browser` extension: the
  page is its extension page (switch, Connect Chrome and pairing, the out-of-date notice, options), with its settings,
  anchors and data unchanged. `OWN_PAGES` in `settings/search.ts` names it; `pageOf` sends old
  `kothar:settings/extension:browser` links, and links to its old row, to the new page. A community copy with the same
  id stays an ordinary extension. No side panel: Settings → Browser is its only place.
- **Every part of Kothar left the Extensions tab.** Plan (under More), Memory, Skills, MCP servers and Browser have
  pages of their own under Features (`OWN_PAGES`, `SETTINGS_GROUPS` in `settings/page-list.ts`); Reconnect and any later one are
  sections of Agents, and their prompts (with Processes') sit in Agents › Prompts (`placeOf`). There is no
  Extensions tab now: each extension installed from the Marketplace or a folder is its own row under Installed (see
  below). The old Built-in and Community tabs, and their setup dialog, are gone. Install dates
  come from `installed.json`: its `installedAt` is the latest write, and `firstInstalledAt` is kept across updates.
- **Browser reads a page once it's usable, not once it's idle.** `browser_open` waits for the document to be ready
  (DOMContentLoaded), then at most 1.5s for the requests the content needs (document, scripts, styles, fetches) to go
  quiet. Pictures, fonts, beacons and streams don't count, a request open over half a second (a long poll) stops counting (see the later entry on `LONG_REQUEST_MS`),
  and a new document drops the old one's requests. Before, a page that polled or held a request open cost 30s per open
  and 3–10s per action for the rest of the tab's life. Measured with `extensions/browser/bench/speed.ts`.
- **First-run setup asks only for an engine.** Setup is Pick your AI, then Where do you want to start? only when
  there's something to import. The Community extensions switch and "Add another agent…" were on it until 0.6.3: a warning
  about code nobody reviewed, before there was an AI to talk to. They're in Settings → Marketplace and Settings → Engines.
- **Check again reads the accounts again too** (`detectEngines`, core.ts). The window goes by the account, not the engine,
  and accounts were read only at start, so a sign-in done in a terminal kept reading "Not signed in". A login a turn found
  expired still stays signed out until it's signed in again in Kothar, and an older answer never undoes a sign-in that went
  through meanwhile (`refresh`, accounts.ts).
- **A chat whose extension isn't here waits for it.** A chat.json naming an extension that no loaded extension
  declares (uninstalled, or off as a community extension) isn't loaded: it stays in the garage untouched and
  unshown, with every subagent below it, until the extension declares it again. Before, it loaded as an ordinary space
  and its cut-off subagents were reported to it or removed. Its folder still counts in `everyChatStorage`, so Memory's
  storage totals don't change. The notice for extensions that left Kothar asks once for all of them (**Install all**)
  past two, so it never grows a row of buttons.
- **No core rewrite for now.** The backend stays TypeScript; we do not rewrite the core in Rust/C. The core's
  per-message work is already sub-millisecond and dwarfed by model/engine waits, so there's no CPU hot spot to chase.
  Revisit per [docs/plans/core-architecture.md](plans/core-architecture.md): move a piece to native only if it ever
  proves to be a real hot spot.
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
  late file, or it comes back into launch code. So do an MCP app's page in a chat (`tool-frame-late.tsx`: its label
  holds its place) and Home's list (`inbox-list.tsx`; its header, and what it says to a
  screen reader, stay in launch code: `inbox-view.tsx`). The
  moved-out notice (`moved-out-late.tsx`) loads only for an install that has one to show, never while idle.
  The setup screen stays in launch code: it holds the intro, which plays on every launch, and loading it as its own file
  added a long task to the intro. Motion's engine (`domAnimation`) stays too: waiting for it as its own file held the
  first frame back into the intro the same way, and Motion's async form lets an early animation jump. Anything the
  first frame needs stays in launch code.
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
- **SQL highlighting is a copied file.** `sql-standard.js` holds just `sql()` and `standardSQL` from
  `@codemirror/legacy-modes` (MIT notice kept): the package's `mode/sql` builds eleven more dialects at load, which
  tree-shaking can't drop, and cost 32 KB of total JS. `sql-standard.test.ts` checks it colours like the package.
- **Home offers no yes to something it doesn't show.** A waiting plan's card there has Show plan alone, not Approve: its
  steps and risks are only in the chat. The API's `inbox` button stays, for answers that need nothing more shown.

## Code and behaviour

- **kothar-ci's cleanup deletes only direct children of the jobs folder or of /tmp** (`scripts/ci-job.mjs`), resolved
  and checked before each delete, with job names limited to letters, digits, `.`, `_` and `-`. An empty shell variable
  once turned a scoped `rm` into one that wiped the server's home folder; don't replace it with a shell script.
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
  A page nobody wants any more (sending, ↓ or another jump while a jump far back waits for it) is let by when it comes
  (`chat.skip`): shown, it was a window far from the view, and every page from there to the end loaded, 38 in 300 turns.
- **Chat: rows coming or going are followed after the browser's next layout** (chat.tsx): the content is watched
  again, so the ResizeObserver reports, never straight from the MutationObserver, so a commit never forces style and
  layout on the spot.
- **A usage limit hides Try again until its known reset** (`useFailedTurn` in chat.tsx): before then it only meets the
  limit again. It comes back at the reset, after the engine's account changes, or once Use a reset opened the page.
  Reconnect's Resume now stays, since it's how a used reset or a switched account carries the paused turn on.
- **A plan written back to still waits.** Writing back ends Plan's wait so the message goes to the agent, but if that turn
  ends with the plan still proposed, the wait comes back: the card, Home and the sidebar must agree it waits.
- **A message keeps its composer modes until an extension turns them off.** A mode used to end with its turn, so a Plan
  first message that Reconnect, a usage limit or an account switch carried on, or that the user tried again or edited,
  ran with no read-only rule and no plan. Now the modes are saved with the chat (`ChatInfo.turnModes`) and in the
  message's log entry (`modes`, for Edit), and what carries the message on runs in them, also after a restart. The core
  knows modes, not Plan: Plan's approve already calls `host.setToggle` off, which ends the mode for the message, so the
  work it starts can make changes. A new message replaces the saved modes with its own. One sent while a turn runs goes into it
  only if that turn started in its mode and still has it; otherwise it waits and goes as a turn of its own
  (`turn-queue.ts` `takesIn`). What a mode changes, such as read only, is settled as the session starts, so a Plan first
  message steered into a plain turn told the agent to plan while it could still edit. Refusing edits from there would
  leave work half done, and stopping the turn is the user's call.
- **What carries a message on includes its subagents and their reports.** A Plan first turn often hands its reading to
  subagents and ends; the turn that took their reports in had no mode and could edit, and so could a subagent carried on
  after its lead's turn. Now a turn of only reports runs in the saved modes (`turn-queue.ts` `modesFor`), a new message
  that goes with a report decides for both, and Plan asks about the top chat's latest message for every subagent below
  it (`host.toggled`'s `lastMessage`), rather than each subagent keeping a copy that would outlive the approval.
  Approving or cancelling the plan, or a new message without the mode, frees them all from their next turn. A question
  from another space isn't the message carried on: its turn has no mode and leaves the saved ones; a reply to one is.
  Carried on or tried again, the question still has none (`ChatInfo.asideTurn`, `turn-queue.ts` `carriedModes`), unless
  the user wrote into its turn: then it's queued again with the saved modes, which tells it from a new question. When it
  can't be told which of the two is carried on, the saved modes hold.
- **A missing project folder is said, not blocked.** With its folder moved, a space's agent started in the empty work
  folder and nobody was told. Now the window says so above the message box, and the agent's instructions name the folder
  and tell it not to take an empty one for the project. Sending still works, since much needs no folder and a drive may
  only be unplugged. Nothing watches the disk: a chat's folders are looked for as it opens, as the window gets focus and
  as a turn starts (`context.ts` `refreshMissing`). A worktree already made of the folder is left alone, never pruned:
  git works in it again once the folder is back.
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
- **A UI default knows an extension by id** (a gap in the extension API): Inspector's Activity icon starts hidden
  (`icon-visibility.ts`). No extension field can say it yet.
- **What every turn saves doesn't wait for the disk** (core `safe-save.ts` `writeFileLater`): when a space's
  last turn ended and was read (`doneAt`, `readAt` in chat.json), and Memory's rebuilt view. The text is written beside the file at once; the flush runs on
  another thread and the rename follows it, so 32 agents ending together don't freeze the core for 32 flushes. Only
  for what costs nothing to lose in a crash a moment later. Everything else (the queue, settings, keys, worktrees,
  new chats, names) keeps `writeFileAtomic`, which returns once it's on disk.
- **A chat that can't be saved keeps going.** A full disk, lost permission or read-only drive never throws out of a
  turn: what couldn't be written waits in memory (`Chat.unwritten`, `infoUnsaved`, chat-saves.ts `append`), and the next
  save that works writes it first. Every window says so in one notice until all of it is saved (`unsaved`): a toast went
  after ten seconds, and quitting then loses the work. Only a chat whose folder is gone stops (`lostChat`).
- **Subagents are core** (`chat-lifecycle.ts`, `workers.ts`), so any agent or extension can rely on them. One limit
  counts every running child; over it, `spawn_subagent` fails but an extension's subagent waits for a slot.
  One whose task can't be sent (its engine is off, a full disk) is removed again and the caller hears why
  (`start-child.ts`); one whose turn began or whose task waits in its queue is always kept.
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
- **One rule decides whether a worktree or its branch may go** (`worktree-removal.ts`), because it was written five ways
  and four of them lost work. Only Discard, and Merge once the work is in, take the only copy of anything; a branch goes
  when another branch or a remote has all its commits, and what git can't say counts as the only copy. Deleting a space
  saves uncommitted work on a branch first, without the repo's hooks or signing, never on a branch sent for review; a
  worktree that can't be saved stays, with the work folder around it. Files git ignores aren't counted.
- **A usage limit pauses the chat until it resets, then it continues by itself** (Reconnect's `holdForLimit`,
  `ExtensionWait.goesOn`/`keep`, `held-store.ts`). Only the reset time the engine reported counts, plus a minute
  (`LIMIT_MARGIN_MS`); Kothar never asks a service. Unknown, it tries after 15 min, doubling to 2 h, 8 tries in all. The
  timer re-reads the clock at least every minute (`CLOCK_CHECK_MS`), because Node's timers stop while the Mac sleeps.
  The hold outlives a restart, so a paused subagent isn't reported cut off to its lead. An extension that takes the
  chat past the limit (Account switching's retry or continue) ends the hold. One that knows another account or engine
  resets sooner moves the hold's time up through a capability Reconnect provides (`LIMIT_PAUSE`, `host.use`), so the
  line shows one time, the one the chat goes on at, and Reconnect keeps it across a restart. An extension's own wait
  beside it would show a second line with its own Cancel. It lives in Reconnect, not Account
  switching, because that one is a community extension and a user without it still needs the wake.
- **The main folder's lock names its process's start time, not only its pid** (`garage-lock.ts`). A lock written
  before the computer last started, or whose pid now runs a process that started at another time, is stale: after a
  crash and a restart the old pid often belongs to something else, and Kothar refused to open for good.
- **A restart picks up where Kothar stopped.** A cut-off subagent stays idle, its lead is told and its changes
  wait for review; a message carries it on, and Stop clears it. Until one of those, it stays through every later
  start, without a second report: its lead was told it's kept. Whether a subagent runs is asked of its chat, never of
  the state saved in `workerBranches`, which a quit leaves at `working`. Queues (`queue.json`) run after
  startup. Leftover processes from an earlier core are stopped only when pid start time and command match
  (`process-records.ts`), so a reused pid is never killed.
- **A damaged list of running processes is read for what's still whole in it** (`process-records.ts`), unlike other
  damaged files, because a record is only a hint: pid, start time and command must still match before anything is
  stopped. One that can't be read just now is checked when the next process starts or ends, not on a timer. It's saved
  without the flush `saveJson` does: it's written at every process start and end, and a power cut, the one thing a flush
  guards against, leaves nothing running.
- **A reply's streamed text is saved as it comes** (`streamed-text.ts`, `streaming.txt` in the chat's folder): only the
  new text is appended, at most every 500 ms, and the file goes once the text is logged. A start after a crash logs it
  as the cut-off turn's partial reply, before "Kothar quit during this turn". Don't log deltas instead: the log would
  grow by every chunk and Memory would read each as a reply.
- **Deleting a message leaves an `entry.removed` marker** (`message-edits.ts`), so log indexes, which extensions keep
  as keys, never move. Memory ids skip markers and close up; extensions hear `onMessagesRemoved`.
- **A message a turn runs again with is logged again, marked `again`** (Try again, `host.retry`; `turn.ts` `retry`). What
  reads the log finds each turn's input where the turn starts, and an older Kothar still opens it (it just shows both).
  The copy shows nowhere and isn't searched; memory puts one short note in its place, so ids don't move and the text
  isn't paid for each time. Deleting or forgetting the message takes its copies too, or a deleted secret would stay on
  disk unseen.
- **An edit of a log over 1 MB is written in pieces** (`log-rewrite.ts`), since one go froze Kothar for a second or more
  in a 58 MB chat. The chat's entries change only once the new log is in place, never before: until then appends go to
  the old log, so a crash loses nothing and a failed write leaves the message there to delete again. Quitting waits for
  a delete, but refuses an Edit or Undo, whose text would go with the window.
- **`forget` is asked of the user alone** (`userOnly` in `turn-asks.ts`), since an agent that could erase its own
  history could hide mistakes. Only Allow all answers it, as it already allows deleting files.
- **A space an agent makes is asked of the user alone** (`create_chat`, `extensions/home/new-space.ts`), since engines run
  Kothar's own tools without asking: a web page one read could otherwise have had an agent working in any folder. The
  card has real paths and the permissions the space will start on (`host.newSpacePermissions`), checked again after the
  yes, so what was shown is what's made. Allow all answers it, as it does
  `review_subagent`'s merges; the card offers no "always".
- **A skill an agent saves is asked of the user alone** (`create_skill`, `extensions/skills/new-skill.ts`), since every
  space's instructions list it from the next message: a web page one agent read could otherwise steer them all, those on
  Allow all too. The card shows the skill as it will read once saved, whole, and invisible characters are refused. A
  linked skill's name counts as taken, as the new one would shadow it. No "always"; Allow all answers it.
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
- **A usage percent is never kept past a newer report on the same limit** (core `accounts.ts` `mergeWindows`): a report
  that says only "close" clears it, and words show instead. Carrying it over showed 3% beside a warning at 92%. Each
  limit keeps the time it was last reported, and an older one says so. Kothar never asks an engine by itself to freshen
  one.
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
- **Extensions run in Kothar's own process; giving each its own was tried and dropped** (December 2026): it was built
  behind a switch nobody turned on, with a wire protocol and starting without a restart. It was a large, risky change
  for a problem extensions haven't caused yet. Reconsider it if they start freezing or crashing Kothar.
- **Extensions are turned on and updated without a restart** (`extension-swap.ts`), since a restart cuts off every agent
  at work. The new version loads beside the old one, waits until the old one isn't in the middle of anything
  (`extension-busy.ts`), and takes its place: `onStop`, settings, `onStart`. If it can't start, the old one runs again with
  its files, settings and approval (`kept-version.ts`); a quit at any point leaves one that works. Kothar can end all an
  extension has only if it all goes through Kothar, so one that lists `network`, `files` or `run` has to promise it stops
  cleanly, with `busy`. That's in its code, not its manifest, as Kothar 0.6.3 and older refuse a manifest with a field
  they don't know. Without the promise, or with a chat of its own, an update waits for a restart as before. Each loaded
  copy has its own host, refused once it's replaced (`extension-copy.ts`), so what an old one left behind can't act as the
  new one. Accepted: Node never unloads a module, so each update keeps 0.1 to 4 MB until Kothar restarts; and a new
  version with an endless loop freezes Kothar, as at a start, and is left off at the next one (below).
- **An update waits for what the user would lose, not for whole turns** (`extension-busy.ts`): its running calls, a
  question of its, a chat it holds, a download, unsent text, an open popup. A pause while typing isn't the end of it: in
  an editor, text counts until the cursor leaves (`unsent-text.ts`), as a note saved after a switch came out as a second
  one. Until then new calls go to the old version, and the row says what it waits for, with Restart beside it.
- **An extension that froze Kothar as it started is left off at the next start** (`extension-starting.ts`): which one is
  being imported, or is in `onStart`, is noted in `community/starting.json` and the note goes once it gives the turn
  back. One start is enough, since the next would freeze too; a message says so once, in the first window of that run, and
  turning it on again tries it again. Its row and the turn-on confirm say it until then, or until another version is
  installed: it's kept as `froze` on the approval in `community/approvals.json`, which turning on replaces and
  uninstalling removes, and which an older Kothar skips. The note isn't flushed to disk, so a power cut rarely leaves
  one, and nothing about it stops a start.
- **What the check of an extension's code found is kept between starts** (`scan-cache.ts`, `community/scans.json`), by the
  file's sha256 and Kothar's version: reading the official ones again took about 2 seconds of every start. While you
  change the check itself (`main-scan.ts`) without a new version, delete that file to see it read them again.
- **A window says when it stops showing a panel, and where** (`panel-holds.ts`): `extension.panel.close` or its socket
  closing lets go, so a panel nobody sees isn't drawn on each `host.refresh`. A dock hidden but still mounted counts as
  open: it keeps its view and scroll, and shows again at once. Kept per place in the window (`place`: right or left
  sidebar, dock, popup, header), since a dock panel is a sidebar tab too and can show in both.
- **`background` lives in the extension's manifest, never in the Marketplace catalog** (`ExtensionManifest.background`):
  the listing reads it from the release's `manifest.json`, as it does `uses`, so the catalog stays pointers and older
  Kothars, whose catalog check refuses unknown fields, keep reading it. An older Kothar refuses a manifest that sets it.
- **An extension decides on a subagent's changes through `host.reviewSubagent`, behind a use of its own,
  `reviewSubagents`** (`extension-host.ts`), not `sendMessages` or `run`: it changes the user's branches, so it's a tag
  of its own, amber. It calls the same core review as the buttons under the report, with the same guards and note, and
  shows no card, since it follows the user's click as those buttons do; the lead's `review_subagent` keeps its card.
- **A community extension that runs Browser's tools lists `browser` in its uses, and `host.callTool` refuses it
  otherwise** (`TOOL_USES` in `extension-uses.ts`), not just a warning: Browser acts as the user in their signed-in Chrome,
  so the confirm they agreed to must name it (an amber **Browser** tag). It costs the maker one word, and the refusal
  says which. Another core feature that acts as the user outside Kothar gets its own use and `TOOL_USES` entry the same way.
- **A space that messages another always hears back** (`space-messages.ts` `UNANSWERED`): if the other space is
  deleted with the message still queued, the user removes it from the queue, Spaces can see each other goes
  off, or Kothar quits mid-answer, the sender gets a reply saying why. Turned off mid-answer, the answer itself stays in
  its space and only the reason goes back, since off means spaces no longer see each other.
- **Model role ids aren't namespaced** (`model-roles.ts`), so saved `models.<id>` lists need no migration.
- **The CLI's token is taken only on sockets with no `Origin`** (`cli-access.ts`), which browsers always send.
- **The browser is the user's own Chrome**, through the Kothar Chrome extension. A separate Chrome failed Google
  sign-in and meant signing in twice. Don't bring back a second browser mode.
- **Kothar closes agents' tabs, not agents** (`tab-tidy.ts` in `extensions/browser`). Told to close their tabs, agents
  often didn't, and 25 piled up. It closes only tabs whose chat it recorded, by DevTools target id, which Chrome never
  gives twice; when unsure, the tab stays. Through the extension, a tab in front in any window counts as being looked
  at; straight to Chrome only the page with the keyboard focus does, since DevTools doesn't say more (one an agent
  clicked or typed in goes on saying it has it, so there it may never close by itself, not even as the turn ends).
- **A tab closes by how long nobody used it, never by how many there are.** Waiting for a turn to end let a long one pile
  up 15, so one a working chat moved off closes after 5 minutes, and a chat's own after 30 minutes idle (it was 12 hours).
  Closing is cheap to undo: the chat is told the address when it comes back, and Kothar never reopens a page by itself,
  which could repeat an action. Text typed and not sent is not, so it keeps a chat's own tab 12 hours (a night, to look a
  form over) and one it moved off 30 minutes. The page is asked at closing time, once, by `:user-valid` and the cursor
  rather than by comparing values, which a page's own script fills in; search boxes and comboboxes don't count.
- **Kothar lets go of a tab 20 seconds after its last use** (`let-go.ts` in `extensions/browser`), since Chrome shows its
  "started debugging this browser" bar while an extension is attached to any tab. Element ids and the page's scripts
  outlive a detach, so refs still work after it. What a detach would lose for good keeps the tab attached: an open
  dialog, a download, a setting an agent made with a raw DevTools call. Straight to Chrome the bar is there for as long
  as Kothar is connected, and connecting again asks **Allow?** again, so tabs aren't let go of there.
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
  (`IDLE` in `page-scripts.ts`, settle's `idle` in `client.ts`). It answers once two turns of its own task queue in a row came
  round at once with no change to the DOM, so a framework's render or a response's handler has run, and a request it
  starts meanwhile goes back to waiting on the network. This replaced 120 ms of quiet after every action and 60 ms after
  a load: on `extensions/browser/bench/speed.ts` a click went from 124 to 12 ms, typing 125 to 16, opening a plain page
  68 to 13; in `bench/browser` every action's effect still showed (7/7) with no extra reads. Its turns are MessageChannel
  messages, not timers: Chrome runs a background tab's timers once a second. Before the load event the 200 ms quiet
  stays. Undo only with a page it reads too early; what a page starts on a timer later (a debounced search) was never
  waited for, by either.
- **A heavy page's tree is kept between reads, and only what changed is read again** (`AXCache` in `snapshot.ts`,
  `TRACK` in `track.ts`). Chrome's whole tree is 12-15 MB on a long thread or docs page and most of every read and every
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
- **A read shows at most 60,000 nodes, and Chrome's long answers are parsed in slices** (`big-page.ts`). The core's one
  event loop is every chat's, and one read of a made-up page held it for 470 ms of CPU at 100,000 nodes and 1,400 at
  300,000 (through the relay, kothar-ci): parsing and rendering about half each. Parsed 1 MB at a time with other work let
  in between, and rendered up to the cap, that's 130 and 190 ms, and 173 to 89 at 37,000. The cap is above the heaviest
  real pages measured (36,000 to 44,000), which read as before. A cut read says so in its header; an element by `ref` or
  `selector`, and `viewport`, read the whole tree and cut after, so they reach any part. Only the first nodes are kept
  between reads, and a change to a part with children past the cut reads the page whole again.
- **A re-read never waits long on `Accessibility.queryAXTree`** (`QUERY_MS`, `page-reader.ts`). Chrome answers it only once it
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
- **The Kothar group stays folded, or open, as the user last left it** (`onGroupUpdated`, `stayBehind` in agent.js).
  Measured on Chromium 159: adding, loading or closing tabs behind never unfolds a group; a new group, and a tab a page
  opens in front, do. Chrome unfolding it always has one of its tabs in front, a click on its label never does, so that
  tells the user's choice apart.
- **A tab an agent's page opens is its space's by the new tab's own DevTools target** (`pageBehind` in agent.js). Measured
  on Chromium 159: Chrome's `openerTabId` names the tab in front (the user's, or another space's), and nothing is heard of
  one a cross-site frame opens, so don't go by `Page.windowOpen` either. The target's `openerId` names the page's tab, for
  noopener links too. A tab the user opens comes with its `pendingUrl`, a page's never does, so theirs is never taken, even
  from an agent's tab. When the opener can't be known, the tab stays nobody's.
- **After Chrome restarts, agents' new tabs join the Kothar group it restored** (`leftGroup` in agent.js). Chrome gives
  restored groups and tabs new ids (measured on Chromium 159), so each restart used to add another Kothar group. The
  group is found by its title and colour, never in an incognito window. Several groups are never merged.
- **Restored tabs are agents' again only when the whole group matches** (`takeBack` in agent.js). Left to the user, they
  were never closed and grew with each restart. The extension writes down the group's tabs in order, each address as a
  salted hash without its query, and takes them back only if exactly one Kothar group holds that same row of tabs within 5
  minutes of Chrome starting; Kothar then knows each by its old target id. Anything else stays the user's, as do all
  restored windows straight to Chrome: there's no group there, so nothing tells an agent's window from the user's own.
- **Spaces sort themselves, by when the user last wrote to them** (`space-order.ts`, `bySidebar` in core `shared.ts`):
  Pinned, Today, Last 7 days, Last 30 days, Older. Groups and Archive went: most lists were never tidied by hand, and
  search finds an old space anyway. Agents, subagents and other spaces never move a row, or the list would shift while
  nobody touched it. The date is read from the log's end and the queue (`wrote-at.ts`), never saved, so it's right for
  spaces from before it and after a turn on 0.6.3. The core sends the date; the window sorts, since midnight and "not
  under the pointer" are the window's to know.
- **0.6.3's groups and archived spaces stay on disk as it left them** (`put-away.ts`), so going back shows them again:
  `groups.json` is never opened, and a space keeps its `group` and `archived` until the user writes to it or pins it.
  In Kothar it's an ordinary space, except that a queue left from when it was archived waits until the user writes there,
  whatever they pin, move or rename, and whatever else runs there (`untilWritten`). While one waits, a pinned space stays
  archived on disk, with the pin beside it (`herePinned`): 0.6.3 sends what waits in any space that isn't archived as it starts.
- **Fresh installs start with Memory on and Browser off** (Browser waits for the user to connect Chrome). The Marketplace has its own switch, on by default. Community extensions start off, with their switch in Settings → Marketplace.
- **Picking a permission profile sets it.** Settings → Permissions used to show a picked profile without using it, until **Make default** in a second card. Now the list is **New spaces start on**: a click sets it for new spaces and any space the user hasn't set, with Undo, and Allow all still asks first. A space with its own pick never changes. Looking is separate: **Customize** opens the switches and never picks.
- **Engines shows one model list,** Chat's. The other lists (Subagents, Planning, Summaries, extensions') and Add ACP agent are under More, and any list with models of its own is named in view, since it costs usage. The Subagents list was on Agents too; that row now links to it.
- **Settings' list ends in More, shut:** Shortcuts, Plan, and Tools and context, which few people open, so a new person meets 12 pages, not 15. Page ids, links, search, ⌘P and ⌘/ reach them as before and open it for that visit only.
- **Each installed extension is its own row under Installed in Settings' list,** as Obsidian lists community plugins, sorted by name, with no Extensions list page, Category or Sort by. Off ones stay, muted; an update waiting adds a dot. Marketplace comes first under Installed (with nothing installed, the Installed heading doesn't show and Marketplace stands alone below Features): a page with Browse… at the very top, then Updates and the Community extensions switch, and whether Kothar contacts the Marketplace at all under More (at the top while off, since Browse… is greyed then).
- **A release tag must match `packages/desktop/package.json`'s version.** The workflow never writes it, so what ships
  is a reviewed commit.
- **Surfaces come in four heights** (packages/ui/DESIGN.md → Surfaces): desk (`--panel`), page (`--bg`), lifted
  (`--elevated`, worked out from the theme's tokens) and floating (`material`). A card on the canvas is lifted, never
  `bg-panel` or `bg-bg`: on the light canvas the panel is darker than the page, so a card read as pressed in.
- **Sidebars dock only while the chat keeps 440 px** (`CHAT_BESIDE_PANELS_PX`, `layout.ts`). Narrower, they fold away and
  open over the chat from their button or shortcut, then dock again as the user left them. Keep it at or under 440: a
  1024 px window must still dock both at their default widths.
- **Install turns a community extension on, everywhere.** The Marketplace's Install asks once and then installs and
  turns it on.
- **An extension only ever has what the user said yes to, decided in one place** (`asksBeyond`, extension-asks.ts, for the
  core and the window alike). A version's asks (its uses and running in the background) are compared with what the user
  approved, never with what's installed, which may be an update they never turned on. What the user was shown travels with
  their yes: an install that turns on (`market.install`'s `asks`, the moved-out notice's) and
  turning one on (`extension.setEnabled`) are refused if the files ask for more, and an install from outside the
  Marketplace looks its asks up first, to show them. Chat files still come with memory, so naming them is nothing new.
- **A confirmed update keeps an extension on, held to what was shown.** Update and Update all ask once, with versions and
  new uses. The core (`coversUpdate`, approvals.ts) then approves the files on disk only if they're that release, tag and
  `main.mjs` sha256, from the repo approved before, asking for nothing beyond the old approval plus what was shown as new.
  Anything else turns it off until it's turned on again, as every update did before; one that was off stays off.
- **Settings keeps what most people set in view and the rest under More** (`rows.tsx` `Advanced`, still that name in the
  code, in localStorage and in the extension API's `advanced: true`). A row that moves keeps its key and value. Two switches
  leave the fold when they matter: Let Kothar contact the Marketplace while off, and a part of Agents that needs the user.
- **Settings → Marketplace never checks by itself.** Opening it reads the last check from disk (`marketplace.list` with
  `saved`); only Check now or opening the Marketplace asks the network.
- **An extension's new version is told in its sidebar tab too** (`tab-update.tsx`), from the last check on disk, never a
  new one: one line with Update and Not now, after its one-off update. The question, what's under way (`market-sent.ts`)
  and Not now (`mutedUpdates`) are the ones Settings uses, so the two never disagree; Settings keeps Update after Not now.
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
- **What looks like a key is written once in the MCP servers extension** (`TOKENS`, extensions/mcp/masking.ts) for what
  it shows, records and shares, and once in the core (`setup-detect.ts`), since an extension can't import it.
  `masked-line-cases.ts` holds the two equal: add a new shape's case there first. `npm_`, `hf_`, `lin_api_` and `sk_`,
  `pk_`, `rk_` need a long unbroken run after them, or `npm_config_registry` would be masked; Share leaves out more.
- **A damaged MCP servers or keys file is moved aside, never written over** (`saved-files.ts` in extensions/mcp), and the
  user is told where in the chat of their next message and in Settings. A damaged servers file takes the keys file with
  it, so a new server that gets an old one's id is never sent its keys. A file Kothar isn't allowed to read right now
  counts as unread, not damaged: the last good copy is used and saving is refused. What the JSON parser says is never
  shown, since it quotes the file.
- **An MCP server and its keys are saved together or not at all** (`saveWithKeys` in extensions/mcp/store.ts): the list must
  be readable first, then the keys go, then the list, and the old keys go back if the list can't be saved. A new server's
  keys replace any left under its id, never join them: those were another server's.
- **Memory keeps a damaged state or Messages in full file aside too** (`saved-json.ts` in extensions/memory), and writes
  nothing over one it can't read just now. Left as they were, on purpose: a damaged rolling summary is still deleted, not
  kept, since it can't be used and may quote messages the user deleted; a view, Tidy preview or list order is made again.
- **A remote MCP server's sign-in is refreshed once at a time** (`refresh` in extensions/mcp/oauth.ts), so its
  connections get `RemoteAuth`, not the SDK's `OAuthClientProvider`: with that, each refused call refreshes by itself,
  and where a refresh token works once the second refresh signs the user out.
- **Two Learned rules are the same when their words are, in any script** (`normalized` in extensions/memory/learned.ts):
  letters with their marks, digits, and the `+` or `#` that ends a name (C++, C#). Keeping only a to z and 0 to 9 made
  every rule in Chinese or Russian the same one, and all but one were deleted. Plain Latin text must keep comparing as it
  did, so nobody's list or forgotten rules change; `learned.test.ts` lists the cases.
- **Updates are offered, never installed without asking:** electron-updater with GitHub Releases
  (`packages/desktop/src/updates.ts`), packaged app only, `autoDownload` and `autoInstallOnAppQuit` off until the user
  clicks Update. Nothing checks by itself unless the user turns on Check for updates automatically (off by default).
  The notice shows at most once per version, and never again after Not now. Every release must be signed
  with the same Developer ID and carry the zip and `latest-mac.yml`; Squirrel.Mac refuses anything else.
- **Losing Kothar floats, it doesn't push.** "Lost connection to Kothar. Reconnecting…" is a pill over the transcript
  (`LostConnection`), not a banner in the flow: a dropped connection can come and go many times, and each one used to
  shift the whole chat 32 px. It's drawn in the chat's own pane (`chat.tsx`), not over the column that holds the pane and
  the right sidebar: that centres it over the chat while a sidebar opens, closes or is dragged, with nothing measured.
- **A stuck Kothar says "Kothar is busy…" in the same place, calmly** (ui `core-busy.ts`): the socket stays open, so
  nothing else would. A window in front that has heard nothing for 20 s sends one `access.ping`; 8 s without an answer
  shows it, and anything the core says takes it away. It asks once, not again while waiting, and never while hidden.
  The 8 s are counted in 1 s steps, and a step that ends a second late starts the count over: then the window itself was
  held (the Mac slept, a long chat was drawing), which isn't the core's doing. A phone replaces its socket instead.
- **Saved files are written whole or not at all** (`writeFileAtomic` in `util.ts`): settings.json, chat.json and
  accounts files go to a file beside them, flushed, then renamed over, because a crash mid-write once left Kothar
  unable to start. A damaged chat is left out and left as it is; a damaged settings.json or accounts file stops the
  core with an error naming it, never falls back to defaults that the next save would write over it.
- **A damaged small file is moved aside, one that can't be read is left alone** (core `damaged-file.ts`): a chat's queue,
  hold and space replies, a space's folder copies, tailscale.json, devices-seen.json and saved usage limits. They used to
  read as empty and be written over by the next save. The chat says so only where the user would miss something (queued
  messages, a pause, copies with changes in them). "Can't be read just now" is not damage: the file may be whole, so it's
  never written over while Kothar runs. An extension's `upgrades.json` is one of them: with what's done unknown, an
  upgrade is offered again only if its own `pending` says there's something to do, since nothing makes a second run safe
  (its backup would be written over, and Undo with it). A new store of this kind reads with `readSavedJson`, never its
  own try and catch.
- **A lost list of approved extensions approves nothing** (`readApprovals`): a missing `community/approvals.json` means a
  first start, which approves whatever is on, so a damaged one moved aside mustn't look like that. The old file beside it
  is the proof, not a separate note, so a crash can't fall between the two. While the list can't be read, switches stay on
  and nothing starts; a damaged one turns them off, and each is turned on again. An update installed meanwhile, confirmed
  or not, leaves the switch on too, and its new files wait: the version that runs goes on, and one in a process of its
  own refuses to start again from files that changed (`launchOf`, community-import.ts).
- **Stop reaches the tools at once, not when the engine has wound down** (`tool-calls.ts`): a tool's `signal` aborts as
  the chat goes to stopping, since an engine can take up to a minute to end and a call sent meanwhile does what the user
  no longer wants. A call the engine gave up on stops too, so allowing its card later sends nothing. Over the extension
  protocol the signal isn't passed on yet.
- **A global AGENTS.md that can't be read never counts as empty** (`context.ts`): every write to it is refused, Settings
  says so instead of showing an empty box, and agents get one line saying they work without it. Extensions still get `''`
  from `host.globalInstructions()`: Memory only leaves out what the instructions already say, so without them it keeps a
  few repeats and loses nothing. A project's own instruction file and an attached file get such a line too, but only
  when the file is known to be there: in a folder Kothar can't look in, nothing says one exists.
- **Only git's status code says a file a command changed is new** (`turn-files.ts`): git failing to show how it was (a
  timeout) says nothing about it, so it's listed as changed, with no counts, not as new with every line added.
- **What only Kothar writes is moved, not left, when it can't be read and its place is about to be reused or deleted**: a
  cut-off reply's text goes to `streaming.txt.unread-<time>`, and the chat says where (added later it would land after
  other messages), and a removed subagent's usage goes to its lead's `usage-kept/`, counted once it reads.
- **Sidebar row names truncate, with the full name on hover** (`Hint whenCut`), instead of wrapping like other names:
  the sidebar's slide, fold and drag all assume one-line rows. Revisit only with those animations.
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
  It's kept in localStorage, and a big picture's bytes in IndexedDB. If neither can keep it, the user is told at once
  (`NOT_KEPT`), and a file gone by the time it's read back leaves its message held and marked lost, never sent without
  it. Nothing held is ever dropped without a word.
- **What a window holds outlives it, and only one window ever sends it** (`chat/held-box.ts`, `chat/outbox-adopt.ts`). It
  was in sessionStorage, which ends with the window: a message sent on a plane was gone if the user closed Kothar
  before landing. Now each page has its own box in localStorage, and a window takes over a box only once its page is gone. A Web
  Lock says that for certain, crashed or frozen alike. Plain http has no locks (a paired device without https), so
  there windows ask each other and a closing one marks its box; silence without a mark isn't proof, so that message shows
  and waits for the user rather than risk going twice. So does one more than a day old: work asked for on Friday
  shouldn't start by surprise on Monday. No setting for how long. Kothar 0.6.3 leaves the boxes alone, and what it kept in
  sessionStorage is still picked up. The Mac app's page has the same address on every launch, so its boxes are there.
- **A message counts as sent only once the core says it has it** (`chat.send` `id`, `chat.accepted`). A socket that took
  it proves nothing: it can die with the message half sent. The window keeps each one until the answer (`chat/outbox.ts`),
  in memory only, so an ordinary send writes nothing; a picture unanswered for 0.1 s is parked early, since a page that's
  going has no time to. If the socket closes first, the message goes again under the same id, and the core never runs an
  id twice (`sends.ts`): the id is saved on the queued or logged message, not in a file of its own. The first send goes in
  the mode picked as it arrives, as always; one sent again names the mode the user saw picked, so Plan first never runs
  as an edit. Nothing goes ahead of a socket's snapshot, whose `accepts` tells an older core apart: that one gets each
  message once, as before.
- **A turn's agent waits for extensions still busy in `onTurnStarted`, for half a second at most** (`turn-start-wait.ts`):
  Git counts a turn's files against how they were at its start, and an agent quicker than git made the count wrong. The
  wait runs beside the worktrees' making, and only a returned promise starts it: with none, the session still opens in
  the same step as the send. A message sent meanwhile queues, as it does while a worktree is made. Don't make it longer
  to fit a slow extension, or count a turn as started only after it.
- **An extension waiting on the user shows Send, not Stop** (`composer.tsx` `yourTurn`). Nothing is working while a
  plan waits for approval, so a red Stop and "…after this turn" read wrong. Esc still stops, and the hint says so.
- **A tab with nothing in it stays out of the sidebar** (`ExtensionPanel.empty`, `icon-visibility.ts` `inRow`): two of
  three tabs said only "No plan yet" and "No MCP servers yet". The extension says when it's empty, since only it knows,
  and it's apart from `shown`: a tab that isn't shown can't be opened at all, while an empty one still opens from ⌘P and
  keeps its icon while it's open. A last-chosen tab from another space doesn't open here while it's empty here.
- **Memory's tab starts with what was learned and the way into the history.** The Messages in full slider and the map are
  one fold, How memory works, closed until the user opens it; that choice counts in every chat, as whoever wants the map
  wants it everywhere.
- **The message box has one +, at every width** (`chat/mode-picker.tsx`): files and modes in one menu. A paperclip and a
  sliders icon side by side made a two-item menu look like a settings page. A picked mode is a chip with its name and an
  ×, so what the next message goes in is read, not remembered. While a turn can take a message in, the box says only
  "Type to add something": the line above it already says "Working… 12s".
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
  spaces, General included, never their subagents, and never stops one. A space is a top-level chat no extension owns
  (`isSpace`), the one place reach looks at `extension`, since such a chat's own rule (`seesAll`) already covers it. Off, the
  rule and every tool list and description are exactly as before.
- **A chat's messages to spaces are marked as its own, never sent as the user's** (`send_message` in `kothar-mcp.ts`): what
  it reads (a web page) could otherwise speak to any space in the user's name, and start its hop count again. They
  wait, count hops and are answered like a message between spaces. An extension's chat with `seesAll` reaches spaces with the switch off too, so
  turning it off never drops its messages or their replies (`open` in `space-messages.ts`).
- **A chat's message to a space on Allow all is asked of the user alone, and checked again as it's delivered**
  (`send-consent.ts`): what the sender reads (a web page) may be what wrote it, and nothing else would stop that space. On
  Allow all is what the space would run with (`allowsAll` over `switchesOf`), inherited or its own. A space switched to
  it while an unasked message waits never gets that message (`delivers` in `space-messages.ts`, run by `sendQueue`):
  the sender hears so and can send again, which asks. No card opens then, as it may have no turn to ask in. Its own
  Allow all answers it, as it does `create_chat`. A message that reached the space before is not asked about when its
  turn is tried again or continued. Every space asks (`asksFirst`): else one could go through another that nobody is asked about. A space's own subagents aren't asked about.
- **Always allow on that card covers one sender and one space, by id** (`mayMessage` in the sender's `chat.json`), never
  a name, another sender or the way back. Only `permission.respond` on the card adds one, so no agent can. A message
  sent under it isn't marked as approved, so taking it back (the sender's shield menu) also stops what still waits in a
  queue; one the user read on a card and approved still goes. A field that isn't a list of ids counts as none, deleting
  either space forgets it, and a waiting message whose sender is gone isn't delivered to a space on Allow all.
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
  plan step in Choose steps. Its state is the switch; a word ("Sent back") is for the exception only. Plan's steps are
  now rows of Markdown (`extensions/plan/steps-view.ts`), which keep what's at their end on the first line at any width.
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
- **What's typed under the intro goes into the message box** (`early-keys.ts`), after any draft and never sent: nothing
  there can take keys until the app shows, so they're kept and handed over with the cursor. A letter that moves the intro
  on or jumps to its end is kept only when more typing follows, in the intro or within a second (`SAME_WORDS_MS`) in the
  box: "hello world" arrives whole, and a letter pressed just to skip leaves nothing. Space, Enter and Esc used that way
  never add anything.
- **The intro asks for a key only when setup is next** (`Intro`, setup-screen.tsx): a returning user sees the K settle
  and the welcome, and ~0.5 s after the light has passed (`INTRO_TIMES.go`) it goes into the workspace by itself, with
  no "Press any key to continue". A key goes on sooner. A new user (or engines not known yet) still gets the prompt and
  the wait, so setup never starts before they've read the welcome. Reduced motion follows the same rule.
- **The app's window opens before its core** (desktop `main.ts`, `start-page.ts`, `appearance.ts`): in the
  colour and accent it had last, with the intro's ring already gathering on it. "Opening Kothar…" is there for screen
  readers only. The core waits up to 0.3 s for that page, since opening it holds the process and would hold
  the page back with it. Shown once the page is drawn, not sooner, or it flashes the system's grey. A quit meanwhile
  doesn't ask: nothing is at work yet.
- **A start opens on what engines answered last time** (`engines-seen.ts`, `engines.json`; `askEngines` in core.ts):
  asking takes as long as the slowest engine (1.3–1.9 s for Antigravity on a Mac), and the answers are nearly always
  the same. Each engine that's on is still asked at every start; one that's off is asked when it's turned on. A window
  waits for one it can't go by the last answer of: never met, or on but not installed or signed out then, so neither
  shows and is taken back a second later; and for all of them while none is on, as setup comes next. Extensions start
  (`onStart`) before the window, as before; queued messages wait for this run's answers. An answer cut off by a quit
  is never kept.
- **The chats' logs are read before the core opens, in small pieces** (`logs-ahead.ts`): openCore reading 257 MB of them
  at once held the process for 0.8 s, and the start page's frames with it. They're read under the main folder's lock, and
  while the login shell is still asked for its PATH, which nothing before the extensions needs. A log with anything wrong
  in it is left to `readLog`, the one place that mends or reports one. Between a start's other long steps the event loop
  gets a turn (`nextEventLoopTurn`), for the same frames.
- **Waiting and the intro are one animation** (`intro-ring.ts`): the dots gather into a turning ring at once, and it breaks
  up into the K when the core has listed its engines (5 s at most, `RING_WAIT_MS`) and it has been seen (`RING.least`). A
  page can't hand a canvas to the next, so three draw the same ring in turn: the desktop's start page, `index.html` before
  the app's code runs (`intro-page.ts`), and the intro. Where a dot is follows from the computer's clock, the window's size
  and a fixed seed, and the ring's start goes from page to page (`ringStarted`/`ringStart` in the preload), so it never
  jumps. `drawRing` goes into the first two as text: it may use nothing from outside itself. The new page isn't shown
  until its ring is drawn (`<link rel="expect" blocking="render">`), or the window blinks. Once formed, the ring is turned
  by a browser animation, not by frames of ours, so loading the app's code doesn't hold it up.
- **The intro's frames come first while it moves** (`idle-gate.ts`, `intro-field.ts`): a frame reads no sizes, boxes or
  styles (measured once, again on a resize), the travelling dots are a dozen fills (one per step of faintness), the
  light fills only the K's box, and the window's idle loads (Settings, the Markdown editor, syntax highlighting) wait.
  On a CPU slowed 4x the light's pass went from ~20 to ~55–60 frames a second. Don't read layout in `drawForming` or
  fill the whole canvas per frame.
- **Home's sphere is the one exception to "particles only at startup"** (`sphere-field.ts`, `inbox-sphere.tsx`;
  packages/ui/DESIGN.md → Home's sphere): each space is a dot on one ball, so Home feels like one mind without an
  agent in charge. It stays an exception: Home only, decorative (the rows and a line of text say the same), still
  unless a space runs, and droppable on its own. It never speaks, or it would read as an assistant; Home's message
  box is apart from it and names the space it writes to.
  It shares no code with the startup dots, which are written into two pages as text and must stay as they are.
  Which space is pointed at is kept outside React's tree (`inbox-face.tsx`), so going over the rows never draws the whole
  list again. The row focused as Home opens doesn't light its dot, or the ball would never turn for keyboard users.
- **The workspace is laid out while the K stands still** (`intro-news.ts`): under the flying dots it's only made ready,
  in a hidden `Activity` (main.tsx), which React does between frames; laying it out, and all the core says after its
  first snapshot, wait for the half second between the light's pass and the hand-off, then for the hand-off's end. As a
  transition alone, the first message after the snapshot made React draw it all at once under the dots, and subagents
  starting again after a quit sent dozens. Only the window waits: the core starts them at once. At most 5 s
  (`INTRO_NEWS_MS`), and not at all in a hidden window or with Reduce Motion. `bench/perf/intro.ts` measures it.
- **Late code is read as ordinary state, not through `useSyncExternalStore`** (`late.ts` `useRead`): that hook makes
  React throw away a draw made in slices when its value changes meanwhile, and make it again in one go. Code the draw
  itself asks for (syntax highlighting, math) arrives just then, so the hidden workspace was drawn whole under the dots.
- **Empty chats are the message box and little else** (`chat/empty-chat.tsx`, PATTERNS.md → Empty chats): one line and the
  palette's key. The greeting and a few quiet starters are on Home until General has a message (`inbox-welcome.tsx`), since that's where
  the window opens. Up to 0.6.3 a line of extensions to try was there too: names that mean nothing yet to someone who hasn't
  sent a message. Don't add an Add a folder or New space button back: the header's folder button and the sidebar have
  them, and the second copy is what made the screens crowded.
- **A running turn shows one Working… row at its foot from start to end** (`WorkingRow`, chat/working-row.tsx), not
  dots only while nothing streams: the dots went as text began and came back between steps, and the reply's foot
  jumped 21 px each time. It's `--working-row` tall (16 px by default) so that, with the feed's gap, it's the 26 px a finished reply keeps at
  its end (`--reply-end-room`). Both grow with the text size: a fixed 16 px let a larger size's words spill 5 px out.
- **After you answer a card, the next one comes into view; nothing else moves a reader** (`nextComes`, chat.tsx):
  pressing Approve is a press on the transcript, which lets go of the view, so the next card landed behind the message
  box, most often in Safari. The answer now says so (`cardAnswered`, chat/view-owner.ts), and the next card is brought
  into view until the user presses in the transcript again or scrolls up, which also keeps the keyboard where it is.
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
- **Home is a view in the main area, not a popup** (called the Inbox in the code; `inbox-view.tsx`, `inbox-shown.ts`): it's
  how people catch up with their spaces and answer them, and a popup made it feel like an extension. The open chat stays
  selected and mounted behind it, in a hidden `Activity`, so coming back finds its draft and place as they were left.
  But it isn't being looked at: `viewed` in main.tsx is the chat in view (none on Home), and unread, notifications, keys
  and commands go by it, never by `selected`, which only says where to come back to. An agent's panel or new space never
  takes the user off it.
- **Users see "Home", the code says Inbox**: it was an inbox until it became where the window opens. Its id (`inbox`), stored
  keys and the extension API's `inbox` keep their names, so a saved sidebar order, shortcuts and extensions go on working,
  and the palette still finds it by "inbox".
- **The window opens on Home** (`inbox-shown.ts`): with an Inbox and a main chat, people had two places to go first. What's
  kept for the window's life (sessionStorage) is being in a chat, so a reload returns to the chat and a launch, with
  nothing kept, opens here. Esc no longer leaves it, as the place the app starts has nothing behind it: it only steps
  out of a field, and never takes away what's being typed. What its list shows while the user has it in view makes no
  notification (`Notice.listed`, notifications.ts): with every launch here, they'd hear of each card they're looking at.
- **A card on Home is one short row, opened in place** (`InboxRow`, inbox-list.tsx): whole cards stacked in a
  long column read as a wall, and three of them filled the view. A row opens to the card itself, so answering still
  needs no trip to the chat. Its line is cut between words by `line-clamp-1`, not `truncate`, which cuts inside one.
- **Home's replies are read off the chat, not stored or written by a model** (core `last-turn.ts`): what was asked
  and the start of the answer come from the log each time an unread chat is sent to the window. A stored copy would miss
  chats left unread before the update and outlive messages the user made Kothar forget; a written summary would spend
  usage on every finished turn. Replies are never counted, so a number on Home always means an agent is stuck. The
  screen has no agent of its own: each reply goes to its space's chat, which is what remembers it.
- **Home has a message box, and it always writes to a named space** (`inbox-compose.tsx`, `inbox-to.ts`): it had
  none at first, so nobody would take the sphere for an assistant, but then it could only answer what was already there.
  So it carries words to a space's chat as if typed there, and says whose by name in its picker and label. It starts on
  General every time (`defaultSpace`), not the space last written to: a stray question must not land in "taxes"
  because that's where the user was last. It stands over the rows and never folds or steps aside: what's under it would
  shift. With another space's reply open, the cursor starts in that reply's box instead: people read the answer and
  typed, and General got it. Which space it is holds from the first letter, saved with the text (localStorage), so neither a message sent
  elsewhere nor a space that goes away can send it to another. Its draft is its own (`INBOX_TARGET`), never the chat's:
  two half-written messages must not mix. A message's id starts with `inbox-`, so one the core refuses comes back to
  this box, after a reload too. Text only: files, modes and commands belong to a chat, one press away.
- **What was asked from Home shows as working until its answer is in** (`inbox-asked.ts`): a message that left the
  box and showed nowhere read as lost. The window keeps each space's latest one (sessionStorage), by the id it was sent
  with, and works out from the space whether it's still going, so the core knows nothing of it and a reply that never
  comes can't leave it hanging after a reload. Only the latest: a list of everything asked would be a second chat, and
  those stay in the space. A reply sent from a row leaves once Kothar has it: the user is going through them, and the
  next one opens. Until then the row stays, and the answer isn't read: a refused reply used to say "Sent" and lose its row.
- **One answer never has two boxes to reply in** (`answers`, `boxed` in inbox-list.tsx): General's answer open under a
  message box that writes to General had one each, for the same chat. The one over the rows is always there, so it's the
  one that stays, pinned while the answer scrolls. But the row's own box holds that chat's draft, so it's there whenever
  there's one: two half-written messages still never mix, and none is hidden.
- **One answer, one row: a turn that only answered another space doesn't make its space unread** (`answersElsewhere`,
  core `turn-inputs.ts`): when General (or any space) asks Payments something, the user asked General, and hears it there. Two
  rows for one answer were clutter, so Payments' `doneAt` stays as it was, and the sidebar, Home and notifications,
  which all go by that turn, agree. An answer it had that the user hasn't seen stays its unseen one. A failure goes to the
  one that asked too, which is told why and says so. It still counts as the user's when they wrote in that turn, when it
  also took in a subagent's report, or when the one that asked is deleted or cut off by the switch, since then
  nobody passes it on. What waits on the user always shows: that goes by the wait, not the turn.
- **An extension's extra download is a card on Home, with one question when it's turned on** (core
  `setup-notices.ts`). The question comes after the extension loads and is checked, since Kothar can't know sooner; it's a
  toast with two answers, not a second dialog. Several turned on together ask nothing, as Home lists them. A card is made
  only from a finished check, so none flashes at start.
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
- **A browser call opens a closed Chrome, with no window** (`extensions/browser/launch.ts`, measured on Chrome 159,
  macOS). `open -g`, with or without `-j`, still put Chrome in front for one to four seconds; `open -n -g … --args
  --no-startup-window` never did, connected in under half a second, and also reloads the profile of a Chrome left
  running with no window (without `-n`, `open` drops the arguments and opens a window). Not the "background" extension
  permission: Chrome shows no warning for it, but then starts at login and stays after its last window closes. Only a
  call opens Chrome, never Kothar starting, a timer or a view; one opening serves every call waiting, and after one in
  vain there's none for five minutes. Straight to Chrome, Kothar doesn't open it: with no window Chrome refuses the
  connection at once, and its Allow prompt brings it to the front.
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
- **What needs the user's yes in Browser is decided in `safety.ts`, by what a call carries, not which tool sends it**
  (`extensions/browser/safety.ts`): a file or the user's clipboard going to a page, an address that isn't the web's
  (`file:`, `chrome:`, `javascript:`, also under `view-source:`), and any DevTools method not known to be a plain read or
  page action. A page in the space's own folders opens without asking (agents open what they just built), judged by where
  the file really is and by its type, so a `.env` there still asks. That's safe only because `quiet.ts` has Chrome pause
  every `file:` request of the tab: a local page may load any file on the disk (measured on Chrome 159: a frame of one
  showed a file outside the folder), and an agent reads what the tab shows. A pop-up runs before Kothar can pause
  anything (the relays never hold one), so a local one is loaded again before it's read; a blank one a local page can
  write to asks. Where Kothar can't pause them (an older Chrome
  extension, a tab whose requests the agent intercepts, a frame of a web page), every file asks. Both ways to Chrome
  (`relay.ts`, `direct.ts`) serve one endpoint (`cdp-endpoint.ts`), which refuses by the same lists (`endpointRefuses`)
  and decides who may connect: keep those checks there, so neither way misses a fix. The tests' fake browser turns down
  what it would, so a wider refusal can't break a call Kothar makes itself.
- **"Ask before each browser action" gives one card a call, with what the call would ask about by itself on it**
  (`checkCall` in `safety.ts`, `createAsks` in `permission.ts`). An upload used to ask as "browser_act upload e5" and then
  again as the upload. What a call carries is worked out before it starts, connecting to nothing and opening nothing, and
  the card takes the more serious wording with the whole call as its detail; a batch's card names each such thing in it.
  A yes covers exactly those cards, each once: if the page went elsewhere while the card was up, or the tab turns out to
  show a local file, that's a card of its own. What no agent may do is refused before any card. Don't widen the match.
- **Browser's files are saved whole, and a damaged one never reads as "not paired"** (`saved.ts`): a save goes beside
  the file and is moved into place, a damaged file is moved aside first, and one that can't be read just now is never
  written over. The native host's message is a second copy of the pairing code, so a damaged `chrome-extension.json`
  takes it from there and Chrome reconnects as before. With the file unreadable and no copy, the relay waits rather than
  start with a new token: Chrome, refused with its old code, forgets it.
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
- **Waits watch in the page, not from Kothar** (`WAIT` in `page-scripts.ts`): one `Runtime.evaluate` that resolves on a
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
- **Performance is a ratchet** (`bench/perf/`, [performance.md](performance.md)): every metric must match or beat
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
- **Markdown runs its few steps itself, not through react-markdown, unified and the remark plugins** (`markdown-read.ts`,
  `markdown-draw.ts`, `parseShown` in `markdown.tsx`): remark-gfm and remark-math also register a Markdown writer
  (~24 kB), and the pipeline, its file objects and the MDX half of hast-util-to-jsx-runtime are ~14 kB more that the
  window never needs at launch. `markdown-processor.test.tsx` compares every kind of Markdown and math with
  react-markdown's own output. **KaTeX's CSS loads with KaTeX** (`katex.css`, imported
  by `katex-late.ts` and the Notes editor), not from `styles.css`: ~25 kB of launch CSS for math most chats never show.
  `katex-late.ts` also does rehype-katex's step itself, without its general HTML readers and writers (~8 kB); its test
  compares the two.
  Tailwind skips `*.test.ts(x)`, so class names only tests mention make no CSS. The Notes editor's own styles
  (`markdown-editor.css`) load with it the same way. **No Motion `animate()` in the window**: it brings ~18 kB of
  timeline code into the launch code; a one-off spring is the browser's `el.animate()` with `springCss()`.
  **Never pass a Radix namespace as a value** (`kit={DropdownMenu}`): it keeps every part of that library in the app.
  menu.tsx passes the four parts its rows use, by name, which cut ~9.8 KB from the launch code.
- **The build gives Markdown the few attribute names it uses, not all of them** (`attribute-names.ts`): the whole tables
  are ~20 kB of launch code. Markdown's nodes already carry React's names, raw HTML is shown as text, and the only SVGs
  are KaTeX's, so only `class`, `stroke-width`, `aria…` and `data…` need a rule. `attribute-names.test.ts` draws Markdown
  and every kind of KaTeX SVG with both and compares. If Markdown ever draws raw HTML, add the names it needs or drop it.
- **The build packs KaTeX's table of letter sizes** (`katex-metrics.ts`): 58 kB of code as KaTeX writes it, 22 kB packed, and
  unpacked to the same numbers the first time math is drawn. A KaTeX that keeps the table elsewhere fails the build.
- **A long list still streaming is drawn item by item** (`markdown-list.ts`, loaded late), as tables are by row: only the
  item being typed is parsed each frame. It takes only the plain case and hands anything else back to be parsed whole;
  `markdown-list-stream.test.tsx` checks it draws the same as that, at every character and for lists made at random.
  Script time for a 500-item list streaming in Chromium fell by two thirds.
- **Font rules launch doesn't need load once the window is idle** (`fonts-late.css`, `fonts.ts`): Inter's, Atkinson's and
  IBM Plex Mono's beyond Latin, ~7 kB of launch CSS. A saved Inter or Atkinson asks for them before the first draw. The
  Plex rules are written out in `fonts-mono.css` and `fonts-late.css` because the package has them only all together or,
  one alphabet at a time, without the ranges that keep a file from loading until its letters show.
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
- **Memory calls the model through one function that says why there's no reply** (`callModel` in
  `extensions/memory/model-call.ts`): slept through, offline or failed, so each job must decide about all three. Each
  caught errors itself before, and the check of a learned rule forgot offline. A queue is handed its instructions; it
  never compares prompt texts to tell its calls apart, since rewording one would silently drop the user's own edit.
- **Learned skipping a batch it couldn't check is Debug mode only** (`extensions/memory/learned-queue.ts`, `failed`): it
  goes on with new messages by itself and the user can do nothing about it, so it's reported as retrying, not as a red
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
  `revealFile` and `openFile`'s `outside` in core `file-links.ts`; `FileLink`'s `outside` in ui `file-links.tsx`): the core
  answers an absolute path that exists elsewhere as outside (only that path, never a listing; relative paths are looked
  for in the chat's places only), a click shows it in Finder, and Open asks first. `file.open` refuses it without
  `outside`, so an agent's link still can't make the user's apps open something anywhere on the Mac. Don't go back to
  answering not found: a file saved to Downloads read as plain text with no way to get to it.
- **An extension hides only files in its own folder from agents** (`Extension.keepFromAgents`, core
  `extension-secrets.ts`, kept-paths.ts `keepListFromSandbox`): it names them relative to `host.storage.dir`, and a name
  that leaves the folder is dropped, so no extension can hide what agents work on. The list is read again each time a
  sandbox starts, so it covers an extension that's off (a key still valid once it's turned on) and one installed since.
- **A message with nowhere else to go waits in its chat's queue when a turn can't start** (`keep` in core
  `turn-queue.ts` `sendQueue` and `enqueue`; `deliver` in `turn.ts`; `unblockSoon` in `core.ts`): a subagent's report,
  another space's reply and an accepted Edit stay queued, saved, while the engine is off, signed out, has no model that
  runs or the sandbox refuses, and go once an engine, account, model list, chat or permission change lets the chat
  start; the user hears why once. The user's own send is refused instead and comes back as `chat.refused`, and Edit
  and Try again check first and change nothing when refused. Don't keep every failed send: a caller told it failed
  would send it a second time.
- **A queued message open to edit holds the whole queue, with no time limit** (core `turn-queue.ts` `editQueued`): the
  queue goes as one turn, so sending the rest without it would change the order, and letting go when the user opens
  another chat would send the wording they were changing. The hold is saved with the queue, so a restart keeps it, and
  the sidebar marks an idle chat held this way as waiting on you (`dotStatus`), so it's never silently stuck.
- **× gives the user's own waiting message back, never deletes it** (core `take-back.ts`, ui `chat/take-back.ts`): the
  core answers `chat.takenBack` to the window that asked, once the message is really out of the queue, so a steer the
  engine took in first is never both sent and in the box. The answer carries the files, since the core's copies go once
  the window has them (below). Don't fill the box as × is pressed, and don't merge into what's typed as Undo does: it's set aside instead,
  with its modes, which are on again once it's back in the box, so a Plan first message is never sent without it. If the
  connection drops before the answer, only an entry logged after × was pressed, with the same words and files, means it
  was sent. When that can't be told, the words come back: said twice is better than lost. The window saves what it asked
  for until the answer, so that holds after a quit too, and while the space is missing (damaged, or its extension
  off): up to 30 days, or until it's deleted. A file that can't be read just now stays, and the window says where (only
  ENOENT and ENOTDIR mean gone).
  Undo does merge into what's typed, and turns the mode it was sent in on for the whole. A message can have run in more
  than one, taken into a turn that had others: all of them are on again together (`extension.toggle` with `also`), though
  the picker allows one. The core knows modes, not which of them makes a turn read only, so leaving any out could let it edit.
- **What × or Undo gave back stays with the core until the window says it's saved** (core `hand-backs.ts`, ui
  `chat/handed-back.ts`): the words and files are written to the chat's `handed-back.json` before the message leaves the
  queue or the log, and go on `chat.handedBack`, which the window sends once they're in its own storage (or in its
  message box, when that's full). Don't delete once the socket took the bytes: a paired device dropping its connection
  halfway lost files that way, and an undone message's words. `ChatState.handedBack` names what waits, so the window that
  asked, and only it, asks again as it connects; nothing is polled or resent unasked. It says "saved" again on its next
  connection, in case that was lost too. A window that never answers (an older one, one that's gone) leaves its files for
  30 days, as `uploads.ts` does; an older one's words aren't kept, since it can't ask for them and undone text should
  leave the disk. A steered message's files also wait for its turn to end, as the turn may still say it took it in.
- **What's unsent in a chat goes only when the chat is deleted, not when it's missing** (ui `away-chats.ts`): the draft,
  its quote cards, stashed drafts, waiting files and the space's open tab. A space whose files couldn't be read, or whose
  extension is off, isn't in the window's list either, and may be back. So the core says which it is: `chat.removed` has
  `away` when the chat was only left out. A chat missing for any other reason, such as one deleted while this window was
  closed, can't be told from those, so its things wait up to 30 days from when the window first missed it. A message
  held while offline and refused because its space is missing waits there as its draft. Big files wait in the
  core instead (`uploads.ts`), so it sweeps what no message took after 30 days too, counted from when each was staged.
- **A steered message is edited only once the engine gave it back** (core `turn-queue.ts` `editQueued`, `steerAgain`):
  `Session.unsteer` answers `steer.returned` after the engine confirms, never on asking, because the message goes in
  again, edited, and an early answer would let the agent read both. The steers after it are taken back too and follow
  it in, to keep their order. Codex has no way to withdraw a `turn/steer`, so its messages can't be edited. Don't
  interrupt or restart the turn to fake it.
- **Linux sandboxes with bubblewrap, by mounts, or not at all** (`bwrap.ts`, machine.ts `canSandbox`): the whole
  file system read-only, writable paths bound over it, read-only ones over those, a new process namespace with its own
  /proc, and the user's runtime folder (the session D-Bus, through which systemd would run anything outside) hidden.
  Without a bwrap that works, sends are refused as before unless the chat uses Allow all; never a half sandbox. Mounts
  can't match names that don't exist yet, so a prefix rule (`auth.json*`) opens its folder with everything else in it
  pinned read-only: new files with other names can appear there, existing ones can't change. A folder holding a symlink
  isn't opened (a symlink can't be pinned). Each such gap is printed once. Not `--die-with-parent`: it SIGKILLs the
  engine as soon as bwrap gets SIGTERM.
- **What counts as a login or key is written once** (`secret-names.ts`): the check of a path (`isSecret`) and the check
  of a command's text (`mentionsSecret`) had a list each and disagreed (`.env.production.local`, Codex's and OpenCode's
  logins). A new name goes there, and `secret-names.test.ts` runs every one through both. A name with a wildcard
  asks by the text before it (`globNamesSecret`: `.env*`, `id_rsa*`, not `id*`), whether or not such a file is there, and
  so does one in a login's own path from its last name's first letter (`globStartsSecret`: `~/.codex/a*`, `~/.s*`, not
  `~/.codex/*` or `~/.*`); a quoted one given to `find` still counts as only reading, since find just lists names. Codex's, OpenCode's and Gemini
  CLI's logins ask but aren't made read only when their folder is edited in place (`lockedPathsOf`), nor are sessions'
  keys: the engine writes there in the same sandbox, and a refreshed login that can't be saved signs the user out.
- **A login linked into an engine's run folder asks like the real file** (`secret-names.ts` `RUN_LOGINS`): an agent's
  command could read it by the link (`$KOTHAR_OPENCODE_DIR/data/opencode/auth.json`) or a variable (`$CODEX_HOME`,
  `$CLAUDE_CONFIG_DIR`), and the text check follows no links. By name rather than the whole folder, since OpenCode saves
  long tool output there for the agent to read. An adapter that links another login in adds it to that list.
- **What Kothar keeps from sandboxed agents is one list, read once for every platform** (`kept-paths.ts`, machine.ts
  `sandboxed`): 0.6.0 read it in the macOS branch only, so on Linux it did nothing. Both planners now take it as an
  argument they can't leave out. Tested with a real bwrap: a mount over a file goes as soon as that file is replaced
  outside, and one over a folder when it's deleted, and the running sandbox reads what comes next. So Linux never relies
  on a mount over something replaceable:
  - The core's own secrets live in `private/` in the main folder (`private-folder.ts`: the CLI's token, the freeze log),
    which is never deleted, nor is `session-keys/` (emptied instead). An empty tmpfs over each hides whatever comes later.
    `cli.json` in the main folder is a link into it, so 0.6.0's `kothar` command still finds it and going back to 0.6.0
    works. Don't move it out again, and don't delete either folder.
  - What an extension names inside its folder may be replaced any time, so the folder around it is covered and every other
    entry bound back. The cost: beside a kept file, a running agent sees other files as they were when its turn started,
    and can't write there. Folders beside it are live, so an extension with files agents read keeps its secrets in a
    folder of their own.
  - Said as a gap, with what's there now hidden: a kept file directly in home, one beside more than 300 others (binding
    each back costs more the more there are), and the file a kept symlink leads to.
  - A session's own key folder is bound back writable, as on macOS. Before, it was read-only on Linux, where Codex makes
    its `CODEX_HOME` in it.
- **Signing out another computer changes memory first, then the file** (`remote-access.ts` `revoke`,
  device-sockets.ts `signedOut`). The token stops working and the device's sockets stop being heard at once, before devices.json is
  written, so a full disk can't keep a stolen device connected. If the save fails, the reply's `warning` says the
  device is out until a restart and must be signed out again if one comes first; the save is tried again as devices
  are seen, and every later write carries it. A signed-out socket is cut 1 s after its close frame rather than ws's
  30 s, since ws keeps handing on what a client sends until it answers the close. The device is dropped from the file,
  not kept marked. devices.json is flushed to disk before its rename (an empty one would lock every device out);
  when each device was last seen goes to devices-seen.json instead, written once a minute without a flush, and read
  as no hint at all when damaged.
- **A server's core reaches the user's tailnet only through `tailscale serve`, and Kothar only ever reads or changes its
  own Serve entry** (core `tailscale.ts`): it runs `status` and `serve` (`--bg --https=<port> http://127.0.0.1:<core>`
  to publish, `--https=<port> --set-path=/ off` to take down), never `up`, `login`, `set`, `funnel` or `serve reset`.
  It reads `serve status --json` first and won't share a port with anything else, a foreground serve included, and it
  believes a publish only once that config shows it, since with HTTPS off `serve` can print an enable link and exit 0,
  or wait for a person (so every call has a time limit). Tailscale's own output is never shown or logged (it can hold
  `tskey-` keys and sign-in links); failures are typed with Kothar's sentence, passing on only a link of the exact
  login.tailscale.com shape. Tailscale's identity headers are never trusted: pairing still guards the front door.
- **Sharing on Tailscale is one policy for the window and the CLI** (core `share-on-tailscale.ts`): each runs
  `tailscale` in its own process, and the core saves the result. A failed share takes down only the entry that attempt
  put up. There's no lock between the two, since a CLI killed halfway would hold it: a change names the state it
  started from, and the core refuses it when another landed in between, so the steps run again from the new state.
- **Pairing tries are counted per tailnet address, under a cap for the whole core** (remote-access.ts `spend`,
  pair-route.ts `pairingClient`): 5 a minute from one address, 20 a minute from all of them. With one shared count of 5, anyone on
  the same tailnet could keep pairing blocked for everyone. The address is the one Serve writes into X-Forwarded-For
  itself, replacing what the device sent (ipn/ipnlocal/serve.go `addProxyForwardedHeaders`), so a tailnet peer can't
  pose as another; a program on this computer can, but the shared cap still holds it, so it can't do more than it could
  with one count. Anything without a single address there (an SSH tunnel) counts as one caller. A refused try counts
  toward nothing, so a caller hammering past its limit never uses up the others' room.
- **A Kothar server is the CLI's `kothar server run`; the desktop app opens no front door unless it's paired** (core
  `main.ts` `openAccess`). The front door (remote-access.ts) opens on a server, or once devices.json exists in the main
  folder; otherwise it isn't opened (one missing-file check), so a desktop with nothing paired starts and behaves as before. The CLI asks the
  running core for codes, tokens, devices and addresses, never writing devices.json itself. No token is printed: the
  window's link isn't shown on a server or under a service manager (systemd's journal keeps output), and a device token
  goes out only on stdout of `pair --issue --json`, for the Mac's SSH pipe. Tailscale is run by the CLI (`expose
  --tailscale`), which then tells the core the address; the core port it published with is kept in tailscale.json
  (written by the core alone, share-state.ts), so a changed KOTHAR_PORT takes the old Serve entry down (at the next
  server start, or at expose) rather than leaving it to send device tokens to whatever listens there next. The server
  ships as a bundle of the CLI and core like the desktop's (`npm run package:server`), needs Node.js 26, and installs to
  ~/.local as a user service with no sudo.
- **A server gets engines from their makers, never from Kothar** (`kothar server engines install`, cli
  `server-engines.ts`). It runs the adapter's own `install` command, shown and confirmed first, never with sudo; npm
  installs into ~/.local when its global folder is root's. Bundling engines would ship stale copies that Kothar would
  have to redistribute.

  - **Sockets of programs that act for whoever asks are out of sight** (`socketShields`): a read-only mount doesn't
    stop connect(), and a helper outside listening on a socket wrote files for the sandbox (bwrap.test.ts). Hidden:
    tmux (`TMUX_TMPDIR` or /tmp `tmux-<uid>`, `$TMUX`'s socket), screen (`SCREENDIR`, /run/screen, /tmp/screens,
    ~/.screen), zellij (`ZELLIJ_SOCKET_DIR`, `zellij-<uid>`), Emacs (`emacs<uid>`, `EMACS_SOCKET_NAME`), Neovim
    (`nvim.<user>`), VS Code's `vscode-ipc-*`/`vscode-git-*`, .NET `dotnet-diagnostic-*`, JVM `.java_pid*`, Docker
    (`DOCKER_HOST`, docker.sock, /run/docker, ~/.docker/desktop), Podman (`CONTAINER_HOST`, /run/podman),
    containerd, k3s, CRI-O, BuildKit, LXD and Incus (`unix.socket`, `unix.socket.user` and `unix.socket*`, named
    outright as their folder is 0711, `LXD_DIR`, `INCUS_DIR`, `INCUS_SOCKET`), libvirt (/run/libvirt), WSL's interop
    servers (/run/WSL, `WSL_INTEROP`: they start Windows programs), pm2 (`PM2_HOME` or ~/.pm2) and supervisord; the
    temp ones in /tmp and Kothar's `TMPDIR`. An existing folder gets an empty tmpfs, a socket /dev/null, except a folder
    that is or holds home, a writable path or a read-only one, or can be written (the deepest mount over it is
    writable; a tmpfs there hid the project, and the agent's writes vanished when it ended): only its sockets are
    covered, and the gap is said. A folder in home outside every writable path (~/.screen, ~/.docker/desktop), one
    pinned read-only in a folder opened for a new name (/tmp/tmux-<uid> beside /tmp/job-*), and tmux's own per-user
    folder in a writable /tmp (it holds only tmux's sockets; never one reached through a symlink) are still covered
    whole. In a writable path an ordinary file with a shielded name is left alone and only a real socket gets
    /dev/null, so writes to the file stay. A folder made fresh is never one under a mount, as a pin laid over its tmpfs
    would undo it. A symlink with a
    shielded name is followed only to a socket, or, for a named shield, to a folder (a moved `SCREENDIR`); it is
    skipped when it leads to an ordinary file (covering it would hide the file and swallow writes), nowhere (bwrap
    can't mount over nothing), or, for a name ending in `*`, to a folder (anyone can make one in /tmp). A covered socket gone before bwrap mounts over it (.NET's come and go) stops bwrap before the engine runs:
    the machine plans again and starts once more with the same input, for that failure only. For what appears later: /run, pm2's home and LXD's/Incus's folders are made fresh
    (a tmpfs with what was there bound back read-only, shielded entries and every user's runtime folder left out), so
    nothing made there later is seen, nor an entry deleted and made again (the kernel drops that bind). Not /tmp: each
    bind costs more as mounts pile up (460 entries took 160 ms against 5 per start, and bwrap stops at 9,000
    arguments). An installed program's missing per-user folder in /tmp is made first, mode 700 as the program would
    make it, and covered. A covered folder and the runtime folder get mode 700 inside (`--perms`): tmux refused bwrap's 755
    tmpfs, so an agent's own tmux couldn't start. **bubblewrap 0.5.0 or newer is required**: 0.4 (Ubuntu 20.04,
    Debian 11, RHEL 8) mounts only over an existing regular file (`ensure_file` in its utils.c), so `/dev/null` over a
    socket stops it ("No such device or address") and every send fails while one exists (a .NET or VS Code socket in
    /tmp is enough). Skipping those sockets on 0.4 would leave them reachable, worse than refusing. `--perms` came in
    the same release, so `bwrapWorks` makes its one check with it, and bwrap's "Unknown option --perms" means too old:
    the server's log says Kothar needs 0.5.0 and that KOTHAR_BWRAP can point to a newer one. Nothing released loses by
    it: the Linux sandbox came after Kothar 0.5.0. Cost per send on kothar-ci: about 1 ms to plan and 4–5 ms to start. What it costs a user: a
    service that makes its socket in /run after a message starts (Postgres started mid-reply) is seen from the next
    message, and the agent can't drive the user's tmux, Docker or pm2 at all; give the chat Allow all for that.
  - **Still open**, said once as a gap where it applies: a new socket in a folder the sandbox uses, sockets in LXD's
    or Incus's folder other than the two named, a socket whose program is installed but whose folder can't be
    made (a `DOCKER_HOST` path not there yet; pm2 started later without ~/.pm2), a program installed mid-send, screen 5
    started later with no ~/.screen, a covered /tmp folder deleted and made again mid-send, and other names for the
    same socket (hard links, another bind). Reachable on purpose or at a cost not yet paid: databases (Postgres,
    MySQL: a superuser can run commands as the server's user), ssh-agent (git push), the system D-Bus (polkit
    decides; hiding breaks systemctl, hostnamectl and the like), and, as the network stays shared, abstract sockets
    (X11, older session buses, a tested stand-in wrote out), anything on localhost TCP (Docker's 2375, Node and JVM
    debuggers, Jupyter) and `ssh localhost` with a key in ~/.ssh. Closing the abstract ones needs Landlock's scope
    (Linux 6.12+) in a small helper; localhost needs its own network namespace, which cuts the network unless a
    user-mode proxy (pasta) carries it.
- **Where no browser can come back to, an engine signs in by one-time code.** A server's core runs on a `headless`
  Machine (core `machine.ts`), and a sign-in asked for from a paired device is marked `away` by the server, never by the
  device. Both only say "no browser here"; the adapter decides what that means (Codex runs `codex login --device-auth`)
  and answers with a page and a `userCode`. The Mac's own sign-ins don't change. The code lives in the running sign-in
  alone: never in a log, a saved chat, Memory or an error's words, and each new link replaces the last one's code.
- **A phone's credential is two halves, and neither alone acts** (request-access.ts `DEVICE_COOKIE`, remote-access.ts
  `redeemPhone`/`verifyPhone`, phone/page.ts `deviceKey`). A cookie is scoped to a host, not a port: phone access
  falls back to 8443 and up exactly when another program holds 443 on the same ts.net name, and the phone's browser
  sends Kothar's cookie to that program (or to anything on any other port there, later). A cookie alone was the whole
  credential, so that program could replay it from its own server with a forged Origin. Now pairing gives:
  - `read`, in an HttpOnly cookie on the Tailscale address: `__Host-`, Secure, SameSite=Strict, about 400 days, renewed
    on each visit (GET /device). Alone it only reads, as an `<img>` or `<a>` must (they can't carry a header): a chat's
    pictures and files, and the font list. Never the socket, an upload or /device.
  - `key`, which the page keeps in localStorage (scoped to the exact origin, port included) and sends in the
    `x-kothar-device` header (uploads, /device) or as the socket's subprotocol after `kothar-device` (the core names
    back only `kothar-device`). Never in a URL, never logged.

  The socket, uploads and /device need both. A script on the page has only the key, and another port only the cookie.
  The computer keeps sha256(read) to find the phone and sha256(read:key) to check it, compared in constant time; a
  phone's halves never pass as a device token, nor the other way round. Signing out drops the device, so both stop at
  once. A phone holding one half gets 401 from /device (the cookie cleared, the key dropped by the page) and pairs
  again. What a neighbouring port still gets by replaying the cookie: a chat's pictures and files, if it knows the
  chat's id and the file's name, which only the socket tells, and the list of installed fonts. Halves are taken only
  from the exact allowed https Origin (or, for same-origin GETs that name none, only while phone access is on); the
  window's and the CLI's tokens are never taken from that Origin. The Mac app and the CLI over Tailscale (Computers)
  keep their one device token. A paired phone can still run anything an agent can on that computer, which is why
  signing one out or turning phone access off closes its sockets at once.
- **The app's page is never framed** (static-files.ts `NO_FRAMING`): `frame-ancestors 'none'` and `X-Frame-Options: DENY`
  on index.html only, so neither another site nor another port of the Tailscale name can frame it to click for the
  user. Nothing frames it on purpose: the desktop app loads it whole, extension and tool views are sandboxed srcdoc
  frames, and attachments and chat files have their own routes.
- **The phone's service worker handles only the app's page** (public/sw.js): a navigation to / or /index.html, kept
  only when the answer is this origin's HTML (not a redirect or an error). A phone opens an attachment as a page of its
  own, with no token in its URL; before, that picture or PDF was kept as the app's shell, private data at rest and what
  showed offline instead of the app. Every other route goes straight to the network. The cache's name went to -2 to
  drop any such copy.
- **A phone pairs in the place it'll be used** (phone/start.tsx): iOS keeps a Home Screen web app's storage apart from
  Safari's, so on an iPhone or iPad in the browser the pairing screen asks to add Kothar to the Home Screen first, and a
  code from the QR link only fills the field; nothing pairs by itself, so the single-use code is never spent in the
  wrong place.
- **A phone keeps the computer awake only while it's really there and in use** (phone-presence.ts): a phone socket
  holds the core's keep-awake (idle sleep only) until it closes, is cut for missing a WebSocket ping (every 30 s:
  Tailscale Serve keeps its side open after the phone sleeps or leaves, so no close would come), or its page has said
  nothing for 2 minutes (a page in front asks `access.ping` when quiet; a hidden one asks nothing, so a backgrounded
  tab whose system still answers pings lets go too). The page itself replaces a socket that misses its own ping's
  deadline, only while in front (ui connection.ts). Neither can stop a lid being closed or a computer already asleep.
- **Settings → Paired devices is the computer's own window only** (server.ts `isPhoneRequest`): a device (a phone, or
  the Mac showing a server) can't turn it on, make codes or allow an address, as with the rest of the front door. A
  server shares itself from its own terminal: `kothar server expose --tailscale`, then `kothar server pair`.
- **The page is called Paired devices, not Phone access**: a tablet or another computer can open Kothar the same way.
  Its switch has words of its own ("Let paired devices open Kothar"), since off signs nothing out. Inside, everything
  keeps its first name (`phone`, `access.phone.*`, phone-access.ts), so links and saved files need no migration.
  Computers, in the sidebar, is the other direction: servers this Mac opens.
- **The QR code is Kothar's own small encoder** (settings/qr.ts, after Nayuki's): byte mode, level M. A library was
  10 KB of code for one link; the tests hold it to codes another encoder made.
- **Phones and tablets get the same app, changed only where the pointer is a finger** (`pointer: coarse` in
    touch.css, `usePhone` in layout.ts; DESIGN.md → Touch): never by window width alone, so a narrow desktop window
    with a mouse stays exactly as it was. On a touch keyboard Return adds a line and Send sends, since there's no
    Shift+Return and a stray Return starts an agent.
- **On touch, a finger lands on the nearest control** (DESIGN.md → Touch): a small control's 44 px square
    (`touch-hit`) never covers a neighbour, so a tap on any visible part of a button is that button's, and neighbours
    split the space between them. Small neighbours sit 44 px apart on touch rather than clipping each square at the
    halfway line: that needs no CSS, keeps every square a full 44 px (Apple's least), and costs a few px of width a
    phone has in a reply's bar or a header. `phone:check` goes over every pair of neighbouring controls on the main
    screens (`fairFingers`).
- **A popup on a phone fills the window, with only its ✕** (`PopupFrame`): a box with a margin around it wasted a
    phone's width, and maximise, its resize corner and key hints (Settings' `/`, a question's 1, 2, 3) do nothing for a
    finger. Its colour runs under the notch and home bar; its content is padded by #root's own inset (`--root-inset`,
    viewport.ts), so it clears the keyboard too.
- **On a phone the list has no sidebar toggle** (left-sidebar.tsx): the list is the first screen, as a phone's list of
    chats is. The desktop's panel icon there went to the chat, which a phone user doesn't read from that icon; the open
    chat shows selected and a tap on it goes back.
- **Agents' tool endpoint (`/mcp`) answers only requests that came straight to the core** (core
  `request-access.ts` `straightToCore`): Host exactly `127.0.0.1:<its port>` and no proxy header (`X-Forwarded-*`, `Forwarded`,
  `Tailscale-*`), else a bare 403 before the session key is read. Serve proxies the whole core over loopback, so the
  socket's address tells nothing, and Serve passes the caller's Host on unchanged; but it always sets
  `X-Forwarded-Host`, after Go's proxy has dropped the headers a caller names in `Connection` (Tailscale v1.106.8,
  `ipn/ipnlocal/serve.go`). An SSH tunnel kept on the same port, or one that forges Host, still gets in: its user
  already has a shell here. Requests with an Origin aren't refused: Claude Code and OpenCode send none, but Codex,
  Antigravity, pi and ACP agents weren't checked, and a browser can't send the key's `Authorization` header to `/mcp`
  anyway (no CORS answer), while the Host check already stops DNS rebinding.
- **A touch screen's text size is a device default, not a saved choice** (fonts.ts `TOUCH_SIZE`, layout.ts `TOUCH`):
  16 px on a phone, 15 on a tablet, read once from the screen's short side so Split View, rotation and the keyboard
  never change it. Picking the default in Settings saves nothing, so it follows the device; a size saved earlier wins,
  even a 13 saved by changing the font or weight on a phone before this. A phone on its side counts as a phone
  (`PHONE_QUERY` is wider *or* shorter than 600 px), and a tablet's panels dock only beside 560 px of chat, so an
  iPad docks its sidebar on its side and opens it over the chat upright.
- **The build hands React over as ES exports** (`packages/ui/react-exports.ts`). React is CommonJS, so each of ~4,900
  `jsx(…)` and hook calls was bundled as `(0,r.jsx)(…)`, a lookup through a getter; as plain names they're ~46 KB less
  JS, ~28 KB of it at launch. Don't reach for `treeshake.propertyWriteSideEffects: false` for more: it drops writes
  React and KaTeX need.
- **The built UI is compressed by the core when asked, not at build time, and only for a request from elsewhere**
  (core `static-files.ts`): brotli 6 or gzip 6 by Accept-Encoding, once per file, off the main thread, kept in memory
  until the file changes. Build-time `.br`/`.gz` copies would add ~6 MB to every download of the app for what only
  phones use (in memory, brotli copies of every text file come to ~2.8 MB, and a phone asks for a fraction); brotli 11 saves another ~7% on the main file but takes ~1.2 s, which the first open would wait on. The
  desktop window reads straight from loopback (`straightToCore`), where compressing only costs time, so it gets the
  plain files and its startup doesn't change. Hashed `assets/` files are `immutable` for a year; everything else
  (index.html, sw.js, the manifest, icons, `frame/`) is `no-cache` with an ETag, so an update shows at once. A missing
  file under `assets/` or `frame/` is a 404, not the app's page, which a browser would otherwise keep under a script's
  name.
- **A phone's socket negotiates permessage-deflate; the window's and the CLI's never do** (core `server.ts`
  `SOCKET_DEFLATE`): the first frame holds every chat's latest page (~3.8× smaller compressed in a measured run).
  Frames under 1 KB (streamed words) go plain, and no context takeover, so a socket holds no zlib window between
  frames. A socket straight from this machine has its offer dropped before ws sees it.
- **A device's socket (a phone, or a Mac through an SSH tunnel) is cut when it stops answering pings or has more than
  64 MB waiting** (core `phone-presence.ts` `watchDeviceSocket`, `device-sockets.ts` `DEVICE_WAITING_BYTES`), so one asleep
  behind Serve or sshd, which keep their side open, can't hold every streamed word in memory; it connects again to a
  fresh snapshot. A ping waits behind what was sent before it, so its answer may take as long as those bytes need at
  16 KB/s: a phone on a weak signal taking in the first frame isn't cut and sent the same frame again in a loop.
  Bytes that left this process can't be watched draining (they sit in the system's and the proxy's buffers, and Node
  counts a big write only once it's done), hence the assumed slowest speed. 64 MB is many times the ~5 MB snapshot
  and the largest message the desktop broker takes. Only phones keep the computer awake; windows and the CLI have
  neither check.
- **An error nothing caught stops Kothar; a stray promise doesn't** (core `unexpected-errors.ts`): what the error left
  half done is unknown, so the engines are stopped as on a force quit, the chats are saved and the process ends with a
  failure, within 10 s whatever hangs. The app then says so and offers Open Again. If it had run for 10 minutes and nobody
  answers within one, it opens again by itself, so an overnight run goes on; sooner than that it waits, as an error that
  comes back at every start would loop. A closed terminal or pipe isn't such an error. The log gets the kind,
  message (keys masked) and stack, never the error's other fields.
- **A community extension's own error doesn't stop Kothar** (core `extension-errors.ts`): they run in Kothar's process, so
  one bad timer would end every agent's work. A stack frame in the extension's folder says whose error it is, even when
  the core threw it; it's logged and shown as that extension's, once per 10 minutes. An error with a code and only Node's
  frames (a socket nobody listens to) is logged, and Kothar carries on: none of Kothar's code was cut off halfway.
- **Freezes are logged from a worker thread, while they last** (core `freeze-log.ts`): the main thread ticks a heartbeat
  into shared memory once a second and writes the step it starts there, so a worker can write `private/freezes.log`
  (main folder, mode 600, 256 KB, in the folder kept from every sandbox) mid-freeze, before
  the user force-quits. A worker tick that came late by more than three ticks means the whole process was held (sleep,
  SIGSTOP): not a freeze. The stuck stack comes from a one-off debugger pause through
  `inspector.Session.connectToMainThread()`; only function names and file basenames are kept. Never commands, messages
  or file text: only step names, ids, tool names and lengths.
- **A phone's list stays mounted, a computer's sidebar doesn't** (`KeptSheet`, controls.tsx): on a phone the list is the
  way to every other chat, and building it inside the tap or a swipe's first move cost a third of a second at 4× CPU.
  It's drawn once at low priority (React's `Activity`) and kept. The right sidebar isn't: its panels run extension code.
- **Streamed words are handed on every 64 ms, not every frame** (connection.ts): the reveal types up to 0.4 s behind
  anyway, so nothing shows later. Any other message goes with the next frame and takes the waiting words along, in order.
- **The Marketplace is read from one prebuilt file, `kothar.sh/marketplace.json`** (`market-file.ts`), not a GitHub API
  request per repo: signed out, those share 60 an hour with everything else at the same address. A scheduled job in
  kothar-marketplace writes it with the job's own short-lived token, so nobody keeps a secret, onto a branch the site's
  Worker reads, so a new listing needs no site deploy. The file carries each manifest and theme word for word and every
  file's sha256; links are made from the entry's repo, never read from it. A mismatch is refused, not fetched another
  way. `catalog.json` stays as it was for older Kothars and for the fallback, and a catalog set with
  `KOTHAR_MARKETPLACE_URL` is never swapped for the file.
- **A first install never asks for more than its question showed** (`market.install`'s `asks`): it installs the listing
  the Marketplace was opened with for ten minutes, and refuses a newer release that asks for more until that is shown.
- **The last good Marketplace listing is kept on disk** (`market-saved.ts`, `marketplace.json` in the main folder), in the
  prebuilt file's format so one check covers both. It stands in only while nothing answers, says how old it is, and is
  ignored whole if damaged or from another catalog.
- **The app's manifest names no theme colour, and Light or Dark picked asks for one** (`/manifest.webmanifest?color=`,
  static-files.ts, themes.tsx): Chrome on Android (153 on) paints an installed app's bottom strip with the manifest's
  one `theme_color`, light and dark alike, and lets no page draw or colour it; with none it follows the device. The link
  changes only as the page loads, since a new manifest mid-visit restarts the browser's install offer. The service
  worker no longer keeps the manifest: a kept one hid every later change from installed apps.
- **A bad request ends that request, never the core, and there's no last-resort error handler to hide one** (core
  `server.ts` `requestUrl`, the `try` around `route`, `static-files.ts` `sendFile`; `bad-requests.test.ts`): Node ends
  the process on an error nobody catches, so an address `URL` refuses, a broken socket frame (`ws` reports it as an
  `error` event) and a file that fails mid-read are each caught where they happen. Browser's own servers and the MCP
  sign-in's do the same. A handler that carried on after any error would run in an unknown state.
- **A socket takes messages up to 100 MiB** (core `server.ts` `SOCKET_MESSAGE_BYTES`, `ws`'s default): a message's inline
  files alone may be 67 MB of base64, and an extension's view may send any amount, so nothing smaller is sure not to cut
  off real use.
- **Who may do what on the core's door is decided in one file** (core `request-access.ts`), and `request-access.test.ts`
  states the whole rule as a table against the real server: a new way in is a new row. The window's token reads
  pictures and files from any Origin, a foreign one too, on purpose: an `<img>` sends none, and the token is the secret.
- **Local models (Ollama, LM Studio, llama.cpp, vLLM) run through OpenCode.** A model server isn't an agent, so it needs
  one around it, and OpenCode takes any OpenAI-compatible provider. Kothar writes a `kothar-local` provider into the
  config of a run on a local model (`localConfig` in `opencode.ts`), whatever OpenCode account is in use, so picking one
  never means switching accounts. It isn't an account: the one server is in `accounts/opencode/local-models.json`
  (`local-server.ts`) and has a row of its own. Not OpenCode's own Ollama discovery, which refreshes the list by itself:
  Kothar reads the models only on Save or Check again (`local-models.ts`), and leaves out those that can't call tools.
  - **The address and key go to that server only.** curl runs with `-q`, `--noproxy '*'` and no `-L`, so no `~/.curlrc`,
    proxy or redirect sends them on, and the run gets the host in `NO_PROXY`. The key has a file of its own, named anew
    for each key and pointed to by the JSON, so no crash pairs it with another address. OpenCode reads it with
    `{file:…}` through a link, so it's in no config, argument or environment, which other processes can read. A model name
    with braces is dropped, since OpenCode would read `{file:…}` in one too.
  - **Kothar can't set the context window.** Ollama's OpenAI-style API takes no `num_ctx`, and a Modelfile copy would
    change the user's Ollama behind their back. So OpenCode is told 64k (Ollama's advice for agents) or what the server
    says, never more than the model takes, and Settings warns when the server gives less.
  - **A local model's errors have no kind** (`LOCAL_ERRORS`): a refused key would sign the account in use out, and a
    server that isn't running would read as Kothar being offline.
