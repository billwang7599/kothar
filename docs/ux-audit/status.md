# UX audit of 28 Nov 2026: status

The first UX audit (Phase 1, 28 Nov 2026, 160 findings: 1 Blocker, 65 Major, 70 Minor, 24 Polish) was
fixed in Phase 2 by PRs #505–#560, all merged into the stack. Nobody had checked since which findings still hold, and
the app has changed a lot: the Context tab is gone, the setup screen replaced Get started, Settings and the
Marketplace were redesigned, and Git, Notes, Artifacts, Research, Inspector and Account rotation left the core.

Its IDs (A-01 … H-16) are this audit's own. [core.md](core.md) is a different, later audit that reuses some IDs.

## How it was checked (19 Dec 2026)

- **Code:** each finding's files and lines at the top of the open stack, plus the PR that fixed it.
- **Tests:** the fix PRs' tests (`dont-lose-work`, `undo`, `permission-safety`, `danger-and-confirm`,
  `errors-and-status`, `steer-queue`, `approvals-keyboard`, `settings-nav`, `narrow-sheets` and the rest) still
  exist and pass. Full suite on kothar-ci: 4,882 passed, 0 failed.
- **Live, headless on kothar-ci with the fake engine:** a failed turn, Settings at 1440 and 700 px, Settings →
  Permissions, and New space.

## Result

| Status | Count |
|---|---|
| fixed | 151 |
| no longer applies | 9 |
| still open | 0 |

No Blocker or Major is still open in this repo. "Fixed by" names the PR that fixed it then. "No longer applies"
means the surface it was about was removed or redesigned.

24 findings are about what's now a community extension (Artifacts, Research, Notes, Git, Inspector, Account
switching, each in its own repo under github.com/billwang7599/). They were re-checked on 19 Dec against each repo's
code at the top of its open PRs: 20 were already fixed, and 4 were fixed then (F-09, F-22, F-23, G-15)
in kothar-deep-research#2, kothar-git#4, kothar-artifacts#3 and, for the form field F-09 needs, #1267 here. "Fixed by"
names an extension PR as repo#number.

Not checked: the desktop app, real engines, Safari, Firefox, touch and VoiceOver.

## Findings

| ID | Severity | Status | Fixed by | Finding | Note |
|---|---|---|---|---|---|
| A-01 | Major | fixed | #521 | ⌘↑ / ⌘↓ in the composer switch spaces instead of moving the caret |  |
| A-02 | Major | fixed | #514 | Artifacts sits in both icon rows under one name and icon, doing two different jobs | One launcher in core; Artifacts itself later moved out to kothar-artifacts |
| A-03 | Major | fixed | #531 | Launchers and tabs look the same in one row but behave differently |  |
| A-04 | Major | fixed | #531 | Rearranging icons is pointer-only and nothing suggests it exists |  |
| A-05 | Major | fixed | #541 | Overlay sidebars don't take focus; Tab walks the chat behind the backdrop |  |
| A-06 | Major | fixed | #512 | Deleting a space: a blue "OK", focused by default, and no undo | Delete… is a red confirm that starts on Cancel (space-menu.ts) |
| A-07 | Major | fixed | #526 | Sidebar status is colour only, missing for screen readers, and keeps blinking under reduced motion |  |
| A-08 | Major | fixed | #508 | Esc while recording a shortcut closes all of Settings | Test: dont-lose-work.test.tsx |
| A-09 | Major | fixed | #512 | Toasts: always an error, gone in 6 s even when you must act, and over the composer |  |
| A-10 | Minor | fixed | #521 | ⌘O search returns focus to nothing |  |
| A-11 | Minor | fixed | #526 | Opening an archived space leaves no selected row in the sidebar |  |
| A-12 | Minor | fixed | #537 | The Shortcuts list is buried, and some labels don't match the UI |  |
| A-13 | Minor | fixed | #541 | The left overlay has no close control; the right one does |  |
| A-14 | Minor | fixed | #512 | Archive and Delete group happen silently, with no undo |  |
| A-15 | Minor | fixed | #518 | Banners aren't announced, and the engine banner shows an id and no action |  |
| A-16 | Polish | fixed | #538 | A long space name in the header can't be read in full |  |
| A-17 | Polish | fixed | #521 | Resize handles show no focus ring |  |
| A-18 | Polish | fixed | #546 | The open tab's heading changes style from one panel to the next |  |
| B-01 | Major | fixed | #516 | Enter steers while the placeholder and the only button say "queue" |  |
| B-02 | Major | fixed | #518, #522 | Errors show raw engine JSON, get clipped at 450 px, and offer no way to retry | Plain words, Details, Copy error and Try again; checked live at 1440 and 700 px |
| B-03 | Major | fixed | #536 | A finished turn's "N steps" hides its failed tool calls |  |
| B-04 | Major | fixed | #508 | Files attached in the composer vanish when you switch chats | Test: dont-lose-work.test.tsx |
| B-05 | Major | fixed | #536, #556 | The transcript jumps when a question card opens and closes |  |
| B-06 | Minor | fixed | #518 | Thinking says "Thinking…" after it's finished, then disappears at the end of the turn |  |
| B-07 | Minor | fixed | #536 | Tool rows are noisy: an engine-internal name and "● done" on every row, eight bordered cards per turn |  |
| B-08 | Minor | fixed | #538 | Wide tables, code and display math are cut at the column edge with no sign they scroll |  |
| B-09 | Minor | fixed | #532 | The Quote popup: mouse only, and it floats over other layers |  |
| B-10 | Minor | fixed | #532 | The image lightbox doesn't hand focus back |  |
| B-11 | Minor | fixed | #532 | Clicking a path in a tool row's summary opens the editor instead of unfolding the row |  |
| B-12 | Minor | fixed | #526 | Some status loops ignore reduced motion |  |
| B-13 | Minor | fixed | #542 | Small or hidden targets around the transcript |  |
| B-14 | Polish | fixed | #529 | The empty chat's text isn't quite the design language |  |
| B-15 | Polish | fixed | #532, #542 | A tall Tab path through long transcripts | Arrow keys through the chat came with #542 |
| C-01 | Blocker | fixed | #508 | AGENTS.md edits are lost when you reload or switch chats by keyboard | About you (the global AGENTS.md) saves as typed and on leaving, with Keep mine / Use theirs; it now lives in Settings → Agents. Test: dont-lose-work.test.tsx |
| C-02 | Major | fixed | #512 | Removing a folder or file is instant, with no undo, and its mode is lost too | Undo kept in the space folders panel (chat/space-folders.tsx), which replaced the Context tab |
| C-03 | Major | fixed | #508 | Failed adds are toasts that cover the form, and the typed path is cleared anyway | Test: dont-lose-work.test.tsx |
| C-04 | Major | fixed | #518 | A folder or file that's gone from disk looks perfectly normal | Not found rows and an "n not found" count in the space folders panel |
| C-05 | Major | no longer applies | #543 | Once you change a permission, the chat never follows Settings again | Per-chat switches gave way to permission profiles picked from the shield in the message box |
| C-06 | Major | no longer applies | #543 | You can't see what an agent may do from where you look at what it sees | Context tab removed (#956); the shield chip in the message box says what agents may do |
| C-07 | Major | no longer applies | #543 | Inherited and own items look alike, and the source pill disappears when a card is folded | Context tab removed (#956); no inherited cards any more |
| C-08 | Major | fixed | #539 | The approval card doesn't say where the command runs, or what Approve allows |  |
| C-09 | Major | fixed | #539 | Approve is 28 Tab stops away, has no shortcut, and nothing announces it |  |
| C-10 | Major | fixed | #517, #533 | Deny is red, and so is Merge: colour says "destructive" where it isn't | Only Forget and review Discard are red |
| C-11 | Minor | fixed | #517 | Non-git folders default to "Edit in place", which the app itself says can't be undone | Edit in place stays the default (user choice); amber "No git here, so edits can’t be undone." line |
| C-12 | Minor | fixed | #529 | Hints point to a "Permissions tab" that doesn't exist | Settings → Permissions exists now |
| C-13 | Minor | fixed | #543 | The warning chips explain but don't help you act | Header chips open their setting |
| C-14 | Minor | fixed | #517 | Allow all turns on with one pick and no confirm | setAllowAll asks first, starting on Cancel |
| C-15 | Minor | fixed | #543 | Permission switches are On/Off dropdowns, while every other toggle is a Switch | Profiles use Switch rows (checked live) |
| C-16 | Minor | fixed | #542 | Single- or multi-select is shown only by the mark's shape |  |
| C-17 | Minor | fixed | #529 | Folders inside the garage are silently forced to Read only, with a cryptic reason |  |
| C-18 | Minor | fixed | #538 | Two folders with the same name can't be told apart while paths are hidden | Carried into the space folders panel or Settings when the Context tab went (#956) |
| C-19 | Minor | fixed | #538 | The files pill row overflows the card at worker width | Carried into the space folders panel or Settings when the Context tab went (#956) |
| C-20 | Polish | no longer applies | #542 | Small hit targets on cards: the fold toggles and switches | Context tab cards removed (#956) |
| C-21 | Polish | fixed | #518 | The approval status says "waiting for approval" in lower case, and "Pending" when nothing is pending |  |
| C-22 | Polish | no longer applies | #529 | Two "How this works" folds per tab, with a different marker from every other fold | Context tab removed (#956) |
| C-23 | Polish | fixed | #529 | Empty AGENTS.md placeholder says "go to the engine" | About you empty text (AGENTS_EMPTY) in Settings → Agents |
| C-24 | Polish | fixed | #538 | Copy changes back: the buttons scroll away with a long list |  |
| D-01 | Major | fixed | #508, #555 | Esc in an inline Settings form closes all of Settings and throws the draft away | Test: dont-lose-work.test.tsx |
| D-02 | Major | fixed | #517 | "Allow all", the riskiest switch, comes first, looks like any other row and turns on in one click | Allow all sits last, amber, asks first (checked live: Settings → Permissions) |
| D-03 | Major | fixed | #512 | Settings has no Reset, and the resets it does have are instant with no undo |  |
| D-04 | Major | fixed | #537 | The narrow nav buries the page: at 450 px, 21 page names wrap into five rows above the content | Settings nav is a short side list (checked live at 700 px) |
| D-05 | Major | fixed | #537 | Extensions show up twice: a switch list with no links, then one nav page each, off ones included |  |
| D-06 | Major | fixed | #537 | Settings sit far from the things they control: worker models, Account rotation and Shortcuts are in surprising places |  |
| D-07 | Major | fixed | #524 | Engine rows: raw ids, "Ready" in green on engines that are off, and nothing to do when one is missing |  |
| D-08 | Minor | fixed | #512 | Turning an engine off has no confirm and doesn't say what happens to chats using it | Turn off asks and names the chats using it (settings/engines.tsx) |
| D-09 | Minor | fixed | #524 | The Agents page shows the "What you can use" description twice, the first time under the wrong prompt |  |
| D-10 | Minor | fixed | #529 | The Extension launchers hint still says "right-click one to move it", which #504 removed |  |
| D-11 | Minor | fixed | #524 | Long explanations sit inline where the Hint convention puts them on hover, while some things users must know are only on hover |  |
| D-12 | Minor | no longer applies | #537 | Engines opens with Get started, a first-run card, in the primary spot for good | Get started is gone from Settings → Engines; Setup reopens the setup screen |
| D-13 | Polish | fixed | #521 | Clicking a nav tab leaves the keyboard focus ring on it |  |
| D-14 | Polish | fixed | #542 | Switches are 34×20 px across Settings |  |
| D-15 | Polish | fixed | #957, #989 | Settings shows no usage or limits, though Account rotation depends on them | Settings → Usage, the usage ring and /usage |
| E-01 | Major | fixed | #540 | Installing an extension leaves it unusable, with the next three steps somewhere else |  |
| E-02 | Major | fixed | #534 | Creating a space never asks for a project folder, but Get started says a space is one | New space has an optional Folder field (checked live) |
| E-03 | Major | fixed | #534 | The work-folder dialog's primary button is disabled; the button most people want is secondary |  |
| E-04 | Major | fixed | #518 | Raw system errors in the work-folder dialog |  |
| E-05 | Major | no longer applies | #534 | Get started has no primary next step and keeps finished steps fully open | The Get started dialog was removed; the setup screen is the only first-run surface (bf1a0d60) |
| E-06 | Major | fixed | #521 | Focus is lost after closing Get started, and lands in the wrong place after creating a space | New space focuses its name field (checked live). The Get started half went with that dialog |
| E-07 | Major | fixed | #512 | Uninstall has no confirm or undo, even for the theme in use | Uninstall asks first in the Marketplace, the item pane and Settings → Installed |
| E-08 | Major | fixed | #540 | The Marketplace is hard to find |  |
| E-09 | Minor | fixed | #524 | Three names for the same set of extensions, and "mod" in front of newcomers |  |
| E-10 | Minor | no longer applies | #524 | Get started tucks must-know text into tooltips | The Get started dialog was removed; the setup screen is the only first-run surface (bf1a0d60) |
| E-11 | Minor | no longer applies | #524 | "Ready, turned off" reads as a contradiction | The Get started dialog was removed; the setup screen is the only first-run surface (bf1a0d60) |
| E-12 | Minor | fixed | #540 | Install from folder takes permanent space in the Marketplace list |  |
| E-13 | Minor | fixed | #524 | Release notes show raw Markdown and dead URLs |  |
| E-14 | Minor | fixed | #518 | Offline error is technical and doesn't say what still works |  |
| E-15 | Polish | fixed | #524 | Theme install takes two steps, and the detail repeats the version |  |
| E-16 | Minor | fixed | #540 | Segmented filters and switches are under 24 px | Moved from P10 to R12; the Get started half went with that dialog |
| E-17 | Minor | fixed | #529 | Home's empty state doesn't explain Home or point to spaces |  |
| E-18 | Polish | fixed | #534 | Two spaces with the same name are allowed with no hint |  |
| F-01 | Major | fixed | #514 | Artifacts has two entries with the same name and icon that do different things | kothar-artifacts: one launcher (the library popup); the dock panel is no sidebar tab |
| F-02 | Major | fixed | #528 | Research has two entries with the same name, different icons, and a third and fourth surface for the report | kothar-deep-research: one launcher with the composer chip's icon; the report dock is no tab of its own |
| F-03 | Major | fixed | #514, #551, #553 | Popups remember state between opens in ways the user can't see | Artifacts and Research open on this space's list from their launcher; Notes clears its search on open |
| F-04 | Major | fixed | #521, #553 | Notes popup: the keyboard can't leave the editor, and Esc throws away a half-done rename | Core editor and popup half fixed; the Notes half lives in kothar-notes |
| F-05 | Major | fixed | #549 | Failed and stopped research are dead ends | kothar-deep-research: Run again on failed and stopped runs, and a Settings link when the error names one |
| F-06 | Major | fixed | #553 | Skills hides invalid skills silently |  |
| F-07 | Major | fixed | #509 | "Primary" buttons used as tabs, toggles and filters, so views have two or three primaries | Renderer gained segmented controls; the views named moved out (kothar-artifacts, kothar-deep-research, kothar-notes) |
| F-08 | Major | fixed | #560 | Memory, Skills and Home are invisible where the work happens | Skill rows by name and Home’s prompt in Agents › Prompts stand; the Context tab’s Memory line went with that tab (#956) |
| F-09 | Minor | fixed | #549, #1267, kothar-deep-research#2 | New research form: where it runs is only in a tooltip, the question isn't focused, three ways in with different defaults | Fixed 19 Dec: the question box takes the cursor (form field autofocus, #1267). Where it runs is said inline and depth is one segmented control, as before |
| F-10 | Minor | fixed | #549 | List rows: mono metadata crowds out titles, and truncated titles have no full text | The shared list row: full title on hover, title wraps by word, detail shrinks first; neither extension uses mono metadata |
| F-11 | Minor | fixed | #514 | A security switch sits in a navigation list | kothar-artifacts: the web switch is in the space's settings, and below the list it sits apart with its consequence in a line under it |
| F-12 | Minor | fixed | #549 | Artifact page error: the stack trace is the main content | kothar-artifacts: one plain line, the stack folded under Details, Fix as the one primary |
| F-13 | Minor | fixed | #549 | Version arrows and Back are glyph buttons with weak names and small targets | Glyph buttons get their hint as aria-label and a 24 px minimum (renderer); Back is a worded button |
| F-14 | Minor | fixed | #509 | At 450 px, split views stack the whole list above the open item | The renderer's split shows the list or the open item under about 560 px; Notes and Artifacts set open |
| F-15 | Minor | fixed | #553 | Deleted-note Undo never goes away | kothar-notes: the Undo line clears on the next action and when the popup opens, and names notes still linking |
| F-16 | Minor | fixed | #532 | Transcript cards don't carry their extension's icon |  |
| F-17 | Minor | fixed | #553 | Skills page: source buttons with no label, disabled with no reason |  |
| F-18 | Minor | fixed | #553 | Notes tag chips grow without limit above the list | kothar-notes: no tag chips; #tag filters in the search with suggestions |
| F-19 | Minor | fixed | #514, #528 | Home shows Artifacts and Research entries it can't use | Home has no Artifacts dock and its library opens on all spaces; Research in Home opens on all spaces |
| F-20 | Minor | fixed | #553 | Rename and Delete labels and buttons differ between extensions | Rename in place everywhere; Notes deletes with Undo, Artifacts confirms |
| F-21 | Polish | fixed | #553 | Imported notes are named by file slug | kothar-notes: an imported note without a front-matter name is named by its first heading |
| F-22 | Polish | fixed | #549, kothar-deep-research#2 | The research report shows a redundant "Report" badge, and the dock lacks the popup's heading | The report shows a badge only when partial and the question as its heading; fixed 19 Dec: the run's card drops its Report badge too |
| F-23 | Polish | fixed | #514, #528, kothar-deep-research#2, kothar-artifacts#3 | Stale design comments describe the old layout | Fixed 19 Dec: both files' opening comments describe today's layout (launchers.ts is gone) |
| G-01 | Major | fixed | #506 | Commenting on a diff works only with a mouse, and nothing shows it's possible |  |
| G-02 | Major | fixed | #506 | Diffs longer than 800 lines are cut, with no way to read the rest | Core diff view pages in long diffs; the Changes tab itself is kothar-git now |
| G-03 | Major | fixed | #509 | The renderer gives a row's detail up to 45% of the width, so the label is what gets cut |  |
| G-04 | Major | fixed | #515 | Plan progress is shown by dot colour alone, and "done" counts skipped steps |  |
| G-05 | Major | fixed | #515 | Editing a waiting plan has no way back, and "Cancel plan" drops it without asking |  |
| G-06 | Major | fixed | #509 | An extension's errors become a global toast, not a message by the thing that failed |  |
| G-07 | Major | fixed | #546 | MCP settings show results and errors at the top of a long page, out of sight | Messages show beside the action they’re about (extensions/mcp/settings-view.ts) |
| G-08 | Major | fixed | #559 | The Process output popup doesn't say whether the process is running, done or failed |  |
| G-09 | Major | fixed | #546 | Browser says "Ready" while Chrome isn't connected | Browser is a core Settings section now; Connected only while connected |
| G-10 | Major | fixed | #546 | Activity and "What was sent" show UTC times and raw ISO strings | kothar-inspector: times through host.time, local and short, the full date and zone in a hint |
| G-11 | Major | fixed | #548 | Account rotation is a blank text box that silently ignores names it doesn't know | kothar-account-rotation: a page of saved accounts per engine, each with On/Off and order, the active one marked, signed-out ones flagged |
| G-12 | Major | fixed | #506 | Raw git output takes the place of plain words in the diff | Core diff view words; the git half is kothar-git now |
| G-13 | Major | fixed | #509 | Popups show a bare "Loading…" in a full-size empty frame |  |
| G-14 | Minor | fixed | #506 | Changes hides what's staged and shows renames as a delete plus a new file | kothar-git: diffs use --find-renames, and files show staged or partly staged |
| G-15 | Minor | fixed | #506, kothar-git#4 | Changes repeats "Pop out", and badges say "Not pushed" where nothing could be | One pop-out per checkout card; a checkout says not pushed only with a remote. Fixed 19 Dec: branches in a repo without origin no longer say Not pushed |
| G-16 | Minor | fixed | #509 | Each process is its own one-item list |  |
| G-17 | Minor | fixed | #559 | Process notes outlive the processes, and a restart drops them without saying so |  |
| G-18 | Minor | fixed | #552 | Clear ended deletes logs at once, with no undo | Moved from P2b to TIDY2 |
| G-19 | Minor | fixed | #509 | Toggle groups are faked with primary and ghost buttons | kothar-inspector: Activity's filters are segmented controls |
| G-20 | Minor | fixed | #546 | The MCP tab shows a failing server as a red dot with no way to fix it |  |
| G-21 | Minor | fixed | #546 | MCP's approval and space choices are only in the ⋯ menu |  |
| G-22 | Minor | fixed | #509 | Empty states can't carry their one action |  |
| G-23 | Minor | fixed | #509 | A panel that fails to draw shows only a red sentence |  |
| G-24 | Polish | fixed | #509 | Buttons that pick a file or folder vanish in a browser tab |  |
| G-25 | Minor | fixed | #542 | Pin marks float apart from their message, and each appears twice to screen readers |  |
| G-26 | Minor | fixed | #546 | The Reconnect wait bar doesn't say when it will check again |  |
| G-27 | Minor | fixed | #525 | Deleting a diff comment has no undo | Moved from P2b to R21 |
| G-28 | Minor | fixed | #546, #555 | "Remove merged checkouts" is on by default, with its consequences only on hover | kothar-git: Settings shows the description inline under the switch: what goes, and what never does |
| G-29 | Polish | fixed | #546 | Activity's heading doesn't match the other panels | kothar-inspector: Activity has no heading of its own; times are faint badges |
| G-30 | Polish | fixed | #546 | MCP copy and fields: long button label, a URL in a textarea |  |
| G-31 | Polish | fixed | #559 | Process rows' trailing items don't line up |  |
| H-01 | Major | fixed | #510 | The docs send people to Settings pages and a tab that no longer exist | docs |
| H-02 | Major | fixed | #520 | The extension docs aren't published, so the wiki can't lead anyone to the API | docs |
| H-03 | Major | fixed | #507 | The reference page for tools, MCP servers, instructions and memory is linked eight times and doesn't exist | docs |
| H-04 | Major | fixed | #505 | The quick start's template is stale: "mod" names, an old types copy, and update-types 404s | docs |
| H-05 | Major | fixed | #505 | The wiki's "Start from the template" steps fail at step 3 | docs |
| H-06 | Major | fixed | #535 | Getting started doesn't match what a first run shows | docs |
| H-07 | Minor | fixed | #520 | The wiki and the extension docs repeat each other, word for word | docs |
| H-08 | Minor | fixed | #507 | The extension docs' own contents lists disagree, and one page's front matter is broken | docs |
| H-09 | Minor | fixed | #507 | Reference samples skip their imports, and three fail to type-check when copied | docs |
| H-10 | Minor | fixed | #510 | MCP, harness and lead are used before they're explained | docs |
| H-11 | Minor | fixed | #510 | The wiki has no help for the errors people hit | docs |
| H-12 | Minor | fixed | #520 | Contributors can't get from the wiki to CONTRIBUTING | docs |
| H-13 | Minor | fixed | #510 | README and wiki lag the app: releases, the Marketplace switch, Get started | docs |
| H-14 | Minor | fixed | #505 | "mod" still reaches readers through the template, the catalog and the author guide | docs |
| H-15 | Polish | fixed | #507 | The quick start's "Try it" assumes the desktop app and an open sidebar | docs |
| H-16 | Polish | fixed | #507 | Examples says three and shows four | docs |
