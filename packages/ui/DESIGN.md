# App design system

The look of the desktop app (`packages/ui`). It's the website's **specimen** look (`website/DESIGN.md`) carried into
a dense working tool: ink and paper, the field blue as the accent, Archivo and IBM Plex Mono, near-square corners,
hairlines with paper-like layered shadows, a few clear surface heights, mono capital labels, and short ease-out motion.

This file holds the taste, the principles, [what makes Kothar Kothar](#kothar-identity) and the tokens. How views are
laid out and behave (popups, rows, folds, toolbars, empty states) is in [PATTERNS.md](PATTERNS.md), which ends with
the checklist every UI PR runs. How every small moment moves and responds (hover, press, toggles, copy, errors,
streaming, counts) is in [INTERACTIONS.md](INTERACTIONS.md). Every token below names the CSS variable and the file it
lives in. If you change one, change the other in the same PR. A value marked *ours* is our own taste, not a
measurement of another app; the [signature ideas](#signature-ideas) are where Kothar means to go past best practice.

## Taste

Kothar should feel calm, quick and obvious, for someone who has never written code and for someone who lives in the
terminal. These are the references we design toward, with sources linked where a rule leans on one.

| Reference | What we take | How sure |
|---|---|---|
| **Apple** (macOS, the [HIG](https://developer.apple.com/design/human-interface-guidelines/designing-for-macos)) | One obvious thing per view; most-used controls first, the rest behind one labelled disclosure ([disclosure controls](https://developer.apple.com/design/human-interface-guidelines/disclosure-controls)). macOS text styles, 13 pt body ([typography](https://developer.apple.com/design/human-interface-guidelines/typography)). Technical detail hidden until asked for ([file management](https://developer.apple.com/design/human-interface-guidelines/file-management)). Springs with no bounce ([WWDC23](https://developer.apple.com/videos/play/wwdc2023/10158/)). | Sourced |
| **Raycast and Spotlight** | Keyboard first. Actions searchable by name in one flat list ([action panel](https://manual.raycast.com/action-panel)). The way to them stays visible, with their keys: Raycast found new users missed its hidden action button and moved to an action bar that shows shortcuts ([a fresh look and feel](https://www.raycast.com/blog/a-fresh-look-and-feel)). No open or close animation on what opens many times a day. | Sourced, except timings |
| **Linear, Things 3** (calm, dense tools) | Navigation and chrome lighter than the content ([Linear](https://linear.app/now/behind-the-latest-design-refresh)). Bold, icons and colour used sparingly; white space makes it calm ([Things 3](https://www.macstories.net/reviews/things-3-beauty-and-delight-in-a-task-manager/)). | Sourced |
| **Hermès's website** | Suave, stoic, calm: lots of space, few elements per screen, quiet type, slow-enough motion. | Our taste; the research found no measured values, so none are claimed |
| **Kothar's landing page** (the specimen look, `website/DESIGN.md`) | Ink and paper, the field blue, Archivo and Plex Mono, hairlines, mono capital kickers. Every visual earns its place. | Our own style |

Where references pull apart, the order is: the user's task first (Apple), then
speed (Raycast), then calm (Hermès, Linear, Things), then the specimen look, which decides how things look once the
others have decided what's there.

## Principles

1. **One primary action shows.** It's the only filled button in the view. Beside it, Cancel is a ghost button, so it
   never outweighs the primary, even while the primary is disabled (New space with no name yet). Secondary actions go in the view's
   **Actions** list (⌘K): searchable by name, each with its key. The button that opens it stays visible, labelled
   with ⌘K, so nobody has to know it's there ([PATTERNS.md](PATTERNS.md#actions)).
2. **Most-used first, the rest one step away.** Show the controls people use most; defer rare ones. At most **two
   levels** of disclosure, and at most **one labelled disclosure per view** ("More options", "More"). The way
   to anything hidden stays visible: a labelled row, button or ›, never a gesture or a secret key.
3. **Hide what's empty.** No zero counts, no empty groups, no "0 runs", no pager reading "1 of 1".
4. **Say it once.** A name, path or explanation appears in one place in a view, never as a heading and a pill and a
   breadcrumb at once.
5. **Plumbing hidden, never lost.** Paths, ids, slugs and raw prompts don't show by default, as Apple hides file
   extensions. Each has a visible route: the row's `Hint`, Copy path in Actions, Reveal in Finder.
6. **Chrome recedes, content leads.** The sidebar, tabs, headers and toolbars are quieter than what the user is
   working on: muted text, no fills, one accent. Bold, icons and colour are rare, so they mean something.
7. **Explain on hover, show the state inline.** Labels, values, errors and status stay visible; the why goes in a
   `Hint` or the wiki ([When to use a tooltip](#when-to-use-a-tooltip)).
8. **The same thing looks the same everywhere.** The same row, fold, sort control, empty state or Actions list
   wherever it appears, core or extension, drawn by one shared component.
9. **Keyboard first, mouse fine.** Every action has a key path, and controls are the same size for both.
10. **Calm by default.** Generous space beats more rows on screen. Motion is quick and doesn't bounce, and what
    opens many times a day just appears ([Motion](#motion)).

## Kothar identity

Our own decisions: what Kothar looks, sounds and behaves like, whatever the references say. Each line says what's in
the code today; **Differs** marks where the code and the decision don't match yet.

### Look

| Decision | What it is | In the code |
|---|---|---|
| **Specimen sheet, carried into a tool** | The landing page is a type-specimen sheet: a flat muted-blue field, paper and ink, numbered sections in brackets (`[01]`), thin paired column rules, an edge-to-edge wordmark ([website/DESIGN.md](../../website/DESIGN.md)). The app keeps its materials, not its layout: ink and paper surfaces, the field blue, Archivo and Plex Mono, mono capital kickers, hairlines, near-square corners, hard paper shadows | Tokens below; `label-k`, `display`, `press` in styles.css; `ELEVATION` in themes.tsx |
| **Ink and paper** | Dark is ink (`#0e1016`) with paper text; light is paper (`#f4f3ee`) with ink text. Never pure black or white | `THEMES.default` |
| **One blue** | The accent is the website's field blue (`#8a9dc4`) in the dark and its `--blue` (`#2563d9`) in the light. It means **"this one" or "go"**: the open tab and chat, the primary button, links, switches that are on, focus. One accent thing per view where possible, so it always points somewhere | `--accent` |
| **Amber means "needs you"** | Approvals, questions, waiting chats, warnings, and the composer's shield when a chat may do more than a new space would. Never decoration, never the accent; the theme test keeps amber and the accent apart | `--amber`, `themes.test.tsx` |
| **Red, green** | Red: failed, Deny, Stop. Green: done, Copied. Never used for "on" (that's the accent) | `--red`, `--green` |
| **Hairlines and paper, not glows** | Edges are 1 px hairlines. Depth is paper on a desk: a hard 1 px contact line, then one or two soft ambient layers that grow with the height; dark surfaces add a 1 px top highlight. Never a coloured glow | `ELEVATION`; [Surfaces](#surfaces) |
| **Near-square** | Radii 2 to 6 px. Scrollbar thumbs are square too; round is kept for Send and Stop, badges, switches and an empty state's chips | styles.css |
| **Focus** | Text fields, including the composer, show focus by turning their 1 px border accent (an earlier decision). Every other control gets a 2 px accent outline 2 px out. A list that keeps its pick in `aria-activedescendant` (the Marketplace's) rings the picked row instead, 2 px in, so its scroll edge can't clip it. Focus never animates | composer.tsx `has-[textarea:focus]:border-accent`; fields `focus:border-accent`; styles.css `:focus-visible`. **Differs:** the "1 px accent border" decision covers fields only; buttons and rows still use the 2 px outline, which reads better on small targets. Keep both unless the maintainer says otherwise |
| **Glass** | A second built-in theme: see-through surfaces over a soft four-colour backdrop (or the macOS window blur, *vibrancy*), with the same accent. Floating layers, sticky headings and pinned bars stay solid (`--glass-base`, `bg-panel-solid`, `bg-bg-solid`) so text never sits on moving content | `THEMES.glass`, `data-glass` in styles.css. Over the gradient, popups and menus are one nearly solid sheet (`sheet`, `--glass-sheet`), since the page behind them is dimmed. Its amber and red are a touch brighter than Default's, to read on the tint; its light amber (`#825406`) and green (`#166c42`) are darker instead, so they keep 4.5:1 on the light tint |
| **Themes from the Marketplace** | Replace the same 13 tokens, so every rule here holds for them | `THEME_TOKENS` |

### Type

| Decision | In the code |
|---|---|
| Archivo for everything, IBM Plex Mono for what you'd copy exactly (code, paths, ids, keys) and for kickers | `--sans`, `--mono` |
| **13 px is the size of Kothar**: UI text and reading text (macOS Body). 10 px is the floor | `--text-ui`, `--text-body` |
| Settings → Appearance picks the font (Default Archivo, System, Inter, Atkinson Hyperlegible, or any installed family), the size (12 to 20 in the menu, 9 to 32 typed) and the weight. Every size and weight in the app scales from those, so headings stay above body text whatever is picked. Fonts are bundled; nothing loads from the web | fonts.ts, `--text-scale`, `--weight` |
| Capitals only through `uppercase` (screen readers read the words), and only for kickers and `display` titles | `label-k`, `display` |
| Words never break in the middle. Names wrap between words and keep their width; the grey text beside them gives way first ([Never a collapsed column](#never-a-collapsed-column)) | `scripts/check-squeeze.mjs` |

### Voice

How Kothar talks, in buttons, hints, errors and agent reports.

- **Plain words.** Say what happened to the user's things, as a person would: "Couldn't copy", "Saved", "Needs
  sign-in". No internal names: not "mod", not engine ids (`claude-code`), not branch, worktree or PR jargon in views
  meant for everyone. Developer detail is one step away (Actions, a `Hint`), never in the way.
- **Short.** A hint is one line. A question is one line with short answers. An empty state is one sentence and one
  action.
- **Sentence case** everywhere, buttons included. No exclamation marks, no "Oops".
- **Say what to do next.** An error names the fix ("Failed: Fix in Settings"). Never an exception message on screen.
- **Neutral, not alarming.** A request the user refused is "Denied", not "Failure", and one Kothar refused by itself is "Blocked"; stopping is "Stopped", not "Killed".
- **Agents report the same way:** a few plain bullets about what changed for the user; codenames and numbers stay in
  the details.

### Things only Kothar has

| Thing | What it is, as the user sees it | Design rule |
|---|---|---|
| **Spaces** | A named chat with its own folders and instructions; the sidebar's main list | Rows show the name only; status by exception (a dot only when it isn't ordinary) |
| **General** | The space every install starts with | A row like any space's: no icon, no fixed place |
| **Launchers** | Home, Artifacts, Research and Notes: labelled rows at the top of the left sidebar, each opening its popup, but for Home, which opens in the main area ([PATTERNS.md → Home is a view](PATTERNS.md#home-is-a-view)) | Same row as spaces; a count only above zero, or Home's quiet dot ([PATTERNS.md → Sort, filter and search](PATTERNS.md#sort-filter-and-search)); the popup layout in [PATTERNS.md → Popups](PATTERNS.md#popups) |
| **Composer** | The message box: one calm row under it with a **+** (files and modes), the picked mode as a chip with its name and ×, the model's short name, an icon shield for permissions, and one round button that is Send, or Stop while a turn runs and the box is empty. The same at every width | Typing adds or removes no button; the round one crossfades between Stop and Send, Esc stops, and Enter's meaning is in Send's hint ([INTERACTIONS.md → Send and Stop](INTERACTIONS.md#17-send-and-stop)). While a turn runs the placeholder says what typing does ("Type to add to this turn"), never "steers", and leaves what the chat is doing to the row or card right above the box. While an extension waits on the user (a plan to approve, Chrome handed over) nothing is working, so the box reads as the user's turn: no shimmer, Send in place of Stop (Esc still stops), and "Write back, or answer above", with no "when" a narrow box would cut. The shield is the one place that says the chat's permissions: the header shows Allow all only when there's no box. Its menu gives each profile one short line, the full rules in the row's tooltip. Shift+Tab always moves focus; ⌘⇧P (remappable) switches Always ask ⇄ Read only. `/` opens a **tray** out of the box's top edge: the box's width and radius, on the box's own solid `bg-elevated` (never `material`, so the chat can't show through), its bottom tucked 12 px behind the box |
| **Files in the box** | Each file waiting to go is a chip above the text (a 48 px square for a picture), with × at its corner. Past about two rows the chips scroll in place, fading at the edge where there's more (`edge-fade-y`), and the list is a Tab stop then | Many files never push the chat away. A file that didn't upload stays, its edge and size line red, and one red line under the chips (outside their scroll, so never out of sight) says why, with **Try again** while the same file can still go, or Remove. `PendingFiles`, chat/composer.tsx |
| **Memory** | Every chat remembers its whole conversation: recent messages in full, older ones as short summaries, each covering more the older it is. The Memory view draws this as nested cells | Show summaries in plain words; ids and token counts quiet, on the right |
| **Actions ⌘K** | One searchable list of a view's secondary actions, behind a visible "Actions ⌘K" button | [PATTERNS.md → Actions](PATTERNS.md#actions) |
| **A chat's Actions** | ⌘K in the open chat: the same list, hanging 8 px under the chat's name in the header, with the space's row entries and the chat's own; Rename in place in the header | [PATTERNS.md → Actions](PATTERNS.md#actions) |
| **Home's rows** | One short row per card or unseen reply (its space, one line of what it asks, the time), opening in place to the card, or to the answer and a reply box. Cards first; only they are counted | [PATTERNS.md → Sort, filter and search](PATTERNS.md#sort-filter-and-search) |
| **Home's message box** | The chat's box over the rows, with **To** and a space picker at its start once there's a second space: it only carries words to the space it names, and is the box to reply in when that space's answer is open. One line of room under it, always kept, says when that space is busy | [PATTERNS.md → Home's message box](PATTERNS.md#homes-message-box) |
| **Toggle rows** | Clicking a row opens its options; **only the switch toggles** | [PATTERNS.md → Toggle rows](PATTERNS.md#toggle-rows) |
| **Parts of Kothar in Settings** | A core piece with something to set (Plan, Memory, Skills, MCP servers, Browser) has a Settings page of its own; the rest (Reconnect…) are sections of Agents. Processes has no Settings page: it is always on and has nothing to set. Each installed community extension is a row of its own under Installed in Settings' list (icon or letter tile, name, an update dot), opening its page, under a first Marketplace row (its switch and Browse… at the top of its page) | [PATTERNS.md → Parts of Kothar in Settings](PATTERNS.md#parts-of-kothar-in-settings-core-pieces), [Sort, filter and search](PATTERNS.md#sort-filter-and-search) |
| **Approvals and plans** | A card with an amber edge on a faint amber panel when an agent needs a yes; plans show inline with Approve below; the goal, steps and risks open, Files and Tests folded, so the choices stay in view | Amber only while it waits; one primary button |
| **Changes** | A repo's branches as cards, a stack as one card, newest on top, read from local git | Works offline; GitHub details are extra, never required |
| **Offline** | One muted line above the message box, with a slashed-cloud icon: "You're offline. Messages send when you're back." A message sent offline waits in the queue, whose last line says the same instead, and goes on its own once the computer is back online. While the computer says it's offline the window holds the message itself (`chat/outbox.ts`, kept across a reload, closing the window and quitting) rather than trust its socket, so it shows as a queued row at once, × takes it back, and it goes once the window is back online and connected to Kothar. If its window closed first, the next one takes it over and sends it, once; until then Home has its "Waiting to send" row. One more than a day old, or whose window may still be open somewhere, isn't sent by itself: its row starts, in amber, "Left from before, so it won't send by itself. Take it back to send it:". Any other message stays in the window too until Kothar says it has it: nothing shows on a quick answer, after a second it's a queued row ending "Sending…", and if the connection drops it's a row ending "Sends once Kothar is back." that goes again on its own, never twice. That line doesn't say "reconnecting": the top of the chat and the message box already do. On network errors alone (the computer says online) the line is "Can't reach the internet right now", with the why in a `Hint`, and messages still send | Muted, never amber (nothing needs the user) or red (nothing failed); one line in one place. Kothar never pings anything to find out: the computer's online state and the errors of calls already made. `OfflineNote` in above-composer.tsx, `useOffline` in online.ts |
| **Paused** | A chat that goes on by itself once a wait is over (an extension's wait with `goesOn`, such as Reconnect's pause until a usage limit resets) shows one muted `text-sm` line above the message box, with a circled pause glyph: "Paused for usage limit · resumes at 7:31 AM", the time it will actually resume. Its buttons sit at the line's end as small ghost buttons (Resume now, Cancel), each with a short hint. When the engine didn't say when the limit resets, the line says so: "reset time unknown, tries again at 7:45 AM". The box reads "Paused. Enter sends it now", with Send, not Stop: nothing is working | Muted, never amber: nothing needs the user, so it never badges Home and the sidebar dot reads as idle. A subagent's line shows in its space, after "Subagent **name**:". Words wrap only between words; on a narrow box the buttons go under the words. `PausedLines` in above-composer.tsx, `goesOnByItself` and `dotStatus` in state.ts |
| **A folder that's gone** | One muted line above the message box, before anything is sent: "invoices isn't at ~/code/invoices any more", with a ghost **Folders and files** button that opens the panel. Several share the line: "invoices and site aren't where they were", paths in a `Hint` | Muted: sending still works, and a drive may only be unplugged, so it never says deleted. Checked on opening the chat, coming back to the window and a turn starting, never by polling. `MissingFolders` in missing-folders.tsx |
| **Editing a waiting message** | A pencil beside × on the user's own waiting messages, queued or steering in, opens the sent message's edit box in its row. It shows on hover and keyboard focus, always on touch and on a row left open elsewhere, and its room is kept at rest; the other rows' pencils are disabled meanwhile. A queued one holds the whole queue until Save or Cancel, and its last line says so. A steered one is taken back from the engine first (Save waits for that, and the box says so), and Save or Cancel puts it into the same turn again; an engine that can't give one back has no pencil. Another chat, a reload or a restart keeps what was typed. Sent or removed meanwhile, the box keeps the text with an amber line and **Send as new** | An idle chat held this way waits on the user, so its sidebar dot is the amber ring (`dotStatus`), and nothing new is drawn for it. `queued-messages.tsx` |
| **Taking back a waiting message** | × on the user's own waiting message (queued, steering in, or held offline) is named **Take back** and puts it in the message box: text, quotes, files and mode, with the cursor after it (not on touch, where the keyboard would open). A box that holds anything is left as it is: the message goes under **Stashed**, mode and all, and a quiet toast says so. A steered one comes back only once the engine let go of it. If Kothar quits first, it's back after the restart, unless it was sent. With no room left to save it, it's back all the same, and a toast says to send it before the window closes. On a report, another space's or an extension's message × is **Remove queued message** and only removes | Nothing the user wrote is deleted by ×, and two messages never mix. `chat/take-back.ts`. A draft stashed with ⌘S takes its mode along the same way: off for what's typed next, on again when the draft is back (`stashFromBox`) |
| **≈tokens** | Hidden unless Show token counts is on (Settings → Appearance, or the Context tab's ⋯ menu). Then, wherever something adds to what the agent reads, its cost shows as `≈1.2k`, each thing counted once: a group totals its items only when two or more have a count. The chat header's usage chip follows it too: with it off the chip shows the cost only (nothing when the engine reports none), and its card drops the token rows | Quiet, right-aligned, `tabular-nums`; no empty slot kept while hidden |

## Signature ideas

Best practice keeps Kothar from being bad. These are meant to make it **memorable**: small, deliberate touches that
no reference app gave us. Each is *ours*, untested with users, and has an entry in
[INTERACTIONS.md](INTERACTIONS.md) with timings.

1. **One ink highlight per list.** Hover, keys and the Actions list all move the same soft wash, and it glides from
   item to item instead of blinking. It appears in place the first time and only glides once it's showing, so it
   never feels like it's chasing you. ([01](INTERACTIONS.md#01-hover-glides-between-items),
   [05](INTERACTIONS.md#05-keyboard-focus-moves))
2. **Paper, not plastic.** Things that arrive (cards, toasts, plans) rise 6 px and land with a hard, short shadow,
   like a sheet set on a desk. Nothing scales up from a point, nothing bounces.
3. **Errors settle, they don't shake.** Kothar is stoic: a problem slides quietly into place under what failed. The
   only nudge is for a key press that can't do anything, so you know it landed.
   ([11](INTERACTIONS.md#11-errors-settle-into-place))
4. **Keys teach themselves.** When you click something that has a shortcut, its key cap lights for a moment. No tour,
   no tips popup. ([25](INTERACTIONS.md#25-keys-light-up))
5. **Amber asks once.** A chat that starts waiting for you pulses once and then holds still. It's noticed, not
   nagging. ([23](INTERACTIONS.md#23-status-dots)) And a choice shows in one place at a time: an extension's waiting
   bar above the box (Plan's "Plan ready · Show plan") steps aside while that extension's newest card in the chat is
   mostly on screen, and comes back when it scrolls away.
6. **Nothing moves under your pointer.** When something appears, the thing you're about to click stays where it is
   (Stop takes Send's slot only once the pointer has left it after a send; folds open below their header).
7. **Still when you're away.** Every loop pauses while the window isn't in front, and running chats cost nearly no
   CPU in the background. Calm is also a battery.
8. **Specimen moments.** The one place the landing page's layout shows through: first run, empty states and the
   About page use the bracketed kickers (`[01] Pick a folder`) and thin rules, so the app and the site feel like
   one object. Never inside dense working views.

## Colour

The palette is the only source of colour: components use the token utilities (`bg-panel`, `text-muted`,
`border-border`…), never hex values. Marketplace themes replace the same 13 tokens, so everything here works with
them too.

Default theme (`THEMES.default` in `themes.tsx`):

| Token | Dark (ink) | Light (paper) | Use |
|---|---|---|---|
| `--bg` | `#0e1016` (site `--ink`) | `#f4f3ee` | The chat pane and inputs |
| `--panel` | `#13161d` | `#ebeae3` (≈ site `--paper`) | Sidebar, side panel, cards, dialogs, menus |
| `--raised` | `#1b1e26` | `#e2e0d8` (site `--chip`) | User messages, buttons, half of it for a hovered row |
| `--hover` | `#232731` | `#d9d7ce` | Hover on raised things |
| `--border` | `#2c2f38` (Wiki dark hairline) | `#cfcdc4` (Wiki light hairline) | Every hairline |
| `--text` | `#edece6` (site `--paper`) | `#0e1016` (site `--ink`) | Text |
| `--muted` | `#a9a8a2` (site `--on-ink-muted`) | `#4a4f5c` (site `--ink-muted`) | Secondary text, section kickers |
| `--faint` | `#878680` | `#5e626c` | Placeholders, hints, group labels |
| `--accent` | `#8a9dc4` (site `--field`) | `#2563d9` (site `--blue`) | Primary buttons, focus, links, switches, the open tab and chat |
| `--on-accent` | `#0e1016` | `#ffffff` | Text on the accent |
| `--green` | `#73b07f` | `#386d42` (two shades under the site's `#3f7a4a`, for 4.5:1 on the panel and on raised rows) | Done |
| `--amber` | `#d9a24a` | `#8f5d00` (a shade under the site's `#9a6400`, for 4.5:1 as text on the panel) | Needs you: approvals, questions, warnings. On its own tint (`--color-warning-bg`: 8% into the page in the light, 12% in the dark) it stays 4.5:1, as in the Not sandboxed pill |
| `--red` | `#e2685f` | `#b3362f` | Errors, Deny, Stop |

- In the dark the accent is the website's field blue with ink text on it, as on the site's hero. In the light it is
  the site's `--blue`, as in the Wiki, because the field is too light to read as text on paper.
- Glass keeps its backdrops and tints and takes the same accent.
- In hand-written CSS, inline styles and arbitrary classes (`shadow-[…var(…)]`), use these runtime names (`--accent`,
  `--text`, `--elevated`). The `--color-*` names exist only while Tailwind builds (`@theme inline reference`), so
  `var(--color-accent)` is empty in the app. `no-build-colour-vars.test.ts` keeps them out.
- `themes.test.tsx` checks contrast (text 4.5:1 on every surface, muted, faint and amber 4.5:1 in light, labels 3:1 on
  the accent) and that the accent stays far from amber. Run it after any change.

### Light and dark

The scheme picked in Settings → Appearance (Light, Dark or System) wins over the computer's. `themes.tsx` writes the
palette for it onto the root, sets `color-scheme`, and sets `data-scheme="light"` or `"dark"` on `<html>`.

- **A colour that differs between the two** (beyond the palette, which `themes.tsx` already swaps) gets its light
  value in `styles.css`'s `:root` and its dark one in `:root[data-scheme='dark']` just below it: `--elevated`,
  `--pane-shade`, the switch shades, `--warning-bg` and the syntax colours today. Glass's `:root[data-glass]` rule
  comes after that block, so its see-through `--elevated` wins in both schemes.
- **Never `light-dark()` or `@media (prefers-color-scheme)` in the window's CSS.** The build (Tailwind's and Vite's
  CSS step) rewrites `light-dark()` into variables switched by `prefers-color-scheme`, so it follows the computer, not
  the pick. `scheme-pick.test.ts` keeps both out of
  `packages/ui/src`'s stylesheets, and the a11y check (`bench/a11y/scheme.ts`) compares the computed colours in
  headless Chromium with the computer agreeing and disagreeing.
- **A custom page** (a themed frame) gets the scheme as `color-scheme` in the tokens Kothar writes into it
  (`page-style.ts`), so `light-dark()` there resolves to the pick: the kit's `--k-elevated`, the Memory map's bands.
  Its text never goes through the build. Not `prefers-color-scheme`: Chromium answers it inside a frame with the
  computer's setting, whatever the frame element's `color-scheme`. Mermaid reads the page root's `color-scheme`.

### Syntax colours

Code views, diffs, Markdown code blocks and the Markdown editor's code take their syntax highlighting from seven
tokens in `styles.css`, never from palette tokens or hex values directly. Each has its light value in `:root` and its
dark one in `:root[data-scheme='dark']` ([Light and dark](#light-and-dark)):

| Token | Light | Dark | Spans (`tok-*`) |
|---|---|---|---|
| `--syntax-keyword` | `--accent`, lightness capped at 0.5 | `oklch(0.78 0.11 295)`, a calm lavender | keyword (control, operator and modifier keywords too) |
| `--syntax-definition` | `--text` (semibold) | `oklch(0.8 0.1 235)`, sky (semibold) | definition: a function's, variable's or field's name where it's defined |
| `--syntax-type` | `--text` (semibold) | `oklch(0.84 0.09 85)`, pale gold (semibold) | typeName, className, namespace |
| `--syntax-string` | `--green`, lightness capped at 0.48 | `--green` | string, string2 (regexps, escapes), inserted |
| `--syntax-number` | `--amber` | `--amber` | number, bool, atom, literal, meta |
| `--syntax-comment` | `--faint` (italic) | `--faint`, lightness floored at 0.68 (italic) | comment |
| `--syntax-punctuation` | `--muted` | `--muted`, lightness capped at 0.78 | punctuation, operator |

Names in use (variables, properties, calls) stay `--text`, and tags and deletions `--red`.

- **Dark has hues of its own.** Keywords, definitions and types take three calm hues in the dark (chroma 0.09 to 0.11;
  neon starts near 0.2), the same in every theme and never the theme's accent, which could collide with numbers or
  strings. Light keeps the theme's own colours.
- **Caps and floors, not new colours.** `oklab(from var(--token) min(l, …) a b)` keeps a theme's colour and only
  limits its lightness (OKLab, not `oklch(from …)`: Chromium drops a near-grey's hue there and paints it faintly
  pink): the light accent and green are capped for 4.5:1 on Glass; the dark faint is floored so comments hold 4.5:1;
  the dark muted is capped so punctuation steps back from a near-white text.
- **The check** (`syntax-colours.test.ts`), reading the tokens from the stylesheet for every built-in and Marketplace
  test theme: each colour keeps **4.5:1** on the code well (`--panel` over the canvas, and the canvas, over Glass's
  backdrops and its see-through tint); in the dark each stands at least **10** from the text in OKLab (×100, about
  five just-noticeable steps), and each hued role (keyword, definition, type, string, number) at least **7** in hue
  and chroma alone, or it reads as a tinted grey. Default and Glass pass everything. A Marketplace theme's limits are
  listed in the test with why (Tokyo Night's text is itself a periwinkle; Gruvbox's a warm cream; Nord's code well is
  lighter than its canvas). Light checks contrast only: names and types are the text there by design.
- On a diff's added or removed line every syntax colour is pulled 30% toward the text, so it keeps 4.5:1 on the
  line's tint. The line (`.diff-tinted`, `diff-tints.css`) sets each mixed colour once as `--dt-*`, and a `tok-*` rule
  takes `var(--dt-keyword, var(--syntax-keyword))`. **A `tok-*` rule never declares a custom property:** a code block
  has thousands of spans, and one on each made code rows about 50% slower to style. The diff tints live in a file of their own because
  Tailwind writes every `color-mix()` in `styles.css` twice (a fallback in an `@supports`), about 1 KB here.
- `tok-*` classes come from `@lezer/highlight`'s `classHighlighter` (and `highlight-stream.ts`'s table for the older
  modes). It gives a sub-tag its parent's class (a control keyword is `tok-keyword`), so style only the classes it
  emits.

## Typography

Hierarchy comes from **colour and weight first, then space, and size last**. A view that needs more emphasis gets a
heavier weight or more room, not a new size. Values marked *ours* are our taste, not measurements of another app.

### Fonts

| Role | Font | Variable | Where it comes from |
|---|---|---|---|
| Everything | **Archivo** (variable weight and width) | `--sans` (styles.css), `font-sans` | `@fontsource-variable/archivo/wdth.css` |
| Code, paths, ids, keys, and the `label-k` kicker | **IBM Plex Mono** 400, 500, 600 | `--mono`, `font-mono` | `@fontsource/ibm-plex-mono` (Latin in `fonts-mono.css`, the rest in `fonts-late.css`) |

Both are SIL OFL 1.1, npm packages imported at the top of `styles.css`. Vite bundles the `.woff2` files, so the app
serves them itself. Never add a font CDN. Settings → Appearance can swap the sans font, its size (`--text-scale`) and
its weight (`--weight`), so every size and weight below is a token, never a raw `px` or `700`.

### Type scale

The sizes follow macOS text styles ([HIG typography](https://developer.apple.com/design/human-interface-guidelines/typography),
which gives Body 13/16, Callout 12/15, Subheadline 11/14, Footnote 10/13, Title 3 15/20, Title 2 17/22): the default
is 13 and the **minimum is 10**, and macOS has no Dynamic Type, so our Appearance size setting is the only scaling.
A touch screen starts larger ([Touch](#touch)): every size below times 16/13 on a phone, 15/13 on a tablet. Each size
has one job:

| Size | Token | Line height | Tracking | Use |
|---|---|---|---|---|
| 10 | `text-2xs` | 1.4 | 0 | Rare: a key inside a key cap, a count on a tab. The floor |
| 11 | `text-xs` | 1.4 | 0; `label-k` +0.06em | Kickers (`label-k`), badges, counts |
| 12 | `text-sm` | 1.45 | 0 | Subtitles, hints, meta lines, code blocks |
| 13 | `text-ui` | 1.45 | 0 | Everything by default: rows, controls, menus, Settings, list titles |
| 13 | `text-body` | 1.6 | 0 | Reading text: messages and documents (macOS Body) |
| 14 | `text-lead` | 1.25 | −0.005em | A document's h2; the search field |
| 16 | `text-title` | 1.25 | −0.005em | Dialog titles; a document's h1 |
| 18 | `text-page` | 1.25 | −0.005em | Settings page titles |

- **Seven sizes, no more** (13 has two tokens, one size). Today's code also uses 12.5 (Markdown `pre`), 19 (Markdown h1), 40 (one empty state) and
  `text-[10px]`, `[12px]`, `[14px]`, `[16px]` (10 places): each maps to the nearest token above in any PR that
  touches it.
- **Three sizes in one view at most,** plus its title. A popup that shows 11, 12, 13 and 14 has one too many.
- **Line height:** 1.45 for UI text (looser than Apple's 13/16, *ours*: part of the calm); 1.6 for reading; 1.25 for
  headings and titles; a one-line control is centred in its fixed height (`h-28`), so its line height doesn't matter.
  Use these four; drop `leading-[1.2]`, `[1.35]`, `[normal]` when touched.
- **Tracking:** none on Archivo body sizes (the font is spaced for them). Mono capitals (`label-k`) +0.06em; display
  and titles −0.005em. Never track lowercase text. *Ours* (Apple's tracking table is for SF Pro, not Archivo).

### Weight

| Weight | Token | Use |
|---|---|---|
| 400 | `font-normal` | Body, rows, values |
| 500 | `font-medium` | A row's name when its subtitle sits under it; buttons (`BUTTON_FACE`) |
| 600 | `font-semibold` | Section and detail headings (`heading`), `label-k`, Markdown h3–h4, `**bold**` in text (700 at 13 px reads as a blot beside its words) |
| 700 | `font-bold` | Titles, Markdown h1–h2 |
| 800 | `font-extrabold` (`display`) | Only `display` titles: one line, under about 40 characters, in capitals |

- **The heaviest weight in content is 700.** 800 is for a short `display` title in dialog and page chrome, never for
  text an agent or user wrote: a heading that can run to three lines at 800 is a wall.
- Weights are relative to `--weight` (`--weight-medium` = weight + 100 …), so a user's heavier body keeps its
  hierarchy. Two steps apart at least for a heading over its text (400 → 600).
- **Raw input is never a title** ([PATTERNS.md](PATTERNS.md#paths-ids-and-raw-text)): a report's h1 is a short title
  under about 60 characters, with the full question as a quiet paragraph under it.

### Colour for hierarchy

`text-text` for what the user reads or acts on, `text-muted` for secondary text and kickers, `text-faint` for hints,
placeholders and meta. A subtitle is one size smaller **or** one colour quieter, not both and a lighter weight too.

### Measure

- Reading text (messages, documents, notes) is **60–75 characters per line** at most
  ([Bringhurst](https://en.wikipedia.org/wiki/The_Elements_of_Typographic_Style), 45–75 for body text): `max-w-[68ch]`
  in a wide pane, left-aligned with the pane's padding. The chat's column (`--column`, Settings → Appearance → Chat
  width) is set in pixels and defaults to **560 px**, 80ch of a reply's 13 px Archivo (`COLUMN_PX`, layout.ts), centred
  in the pane; Archivo is narrow, so that's about 100 letters of prose. At 760 a line ran to about 130. A slider runs
  it from 480 to 960 px ([Sliders](#sliders)). It's a most, never a fixed width, so a 700 px window gets the pane's
  width less its padding.
- A Settings hint or row subtitle stays one line (about 90 characters, [PATTERNS.md](PATTERNS.md#settings-rows)).

### Mono

Mono is for things a person might copy or type exactly: **code, paths, commands, ids, branch names, keys**, plus the
`label-k` kicker (the specimen look's one mono label). Never for UI values or labels: versions ("v2"), counts, dates,
sizes, model names and buttons are Archivo.

### Numbers

Any number that updates in place or lines up in a column uses `tabular-nums`: counts, ≈tokens, elapsed times, sizes,
percentages, table columns of figures. (12 places today; every count badge and timer needs it.)

### Times

One wording for times, everywhere (`time-words.ts`, from `@kothar/core/shared`; extensions use `host.time`). Never
format a time by hand with `toLocaleString`, and never with a fixed locale: words are English, clock times and dates
follow the user's locale.

- **How long ago, in a row:** `just now`, `5m`, `3h`, `2d`, then `Dec 3` (with the year only for another year).
- **The same in a sentence:** `Edited 3h ago`, `on Dec 3`.
- **When something happened:** `3:40 PM` today, `Yesterday`, `Dec 3`; with the time where it matters.
- **When something ahead happens:** `Resets at 6:00 PM`, `tomorrow at 9:30 AM`, `on Monday at 6:00 PM`.
- **How long:** `waiting 5m`, `in 40s`, `1h 30m`.
- **A time that ticks** (a running step's `12s`, a Home row's `4m`) is a `LiveTime` (`live-time.tsx`): the one
  clock in `elapsed.ts` writes its text straight into its node (`tickText`, a ref callback), so the row, list or chat
  around it never renders again for it. A time drawn from `useNow()` re-renders the whole component each tick; keep
  that for words that age slowly inside a component that's cheap to draw.
- **A running turn's time reads as a clock** past a minute (`1:05`, `1:02:05`, `workingTime`), not `1m 5s`: it ticks
  in place beside "Working…", and a clock's figures change one at a time.

### Wrap or cut

- **Names never cut.** A space, chat, artifact, note, extension or branch title wraps (`break-words`, `text-wrap:
  pretty`). If a name is too long to wrap well, the fix is a shorter name ([Paths, ids and raw text](PATTERNS.md#paths-ids-and-raw-text)),
  not an ellipsis.
- **Cut only what isn't a name:** a path (`PathLabel`, cut from the left so the file name stays), an id, a one-line
  preview of longer content (a message snippet in search). Each cut gets `Hint whenCut`. `line-clamp-2/3` only for
  previews.
- **A subagent report's heading is its task, not a name.** It shows the whole task the subagent was given (the core
  keeps it with the report), one line wide as the card, cut only at the card's edge with `Hint whenCut`, since a task
  runs to a paragraph and wrapped would make the heading a block. Why it ended early sits whole on its own line under it, never in the cut.
- **One exception: sidebar rows.** A space, group or launcher row in a sidebar is one line (`h-control`), since the
  reorder slide, the fold and the drag all move rows of one height. Its name truncates and its `Hint whenCut` shows the
  whole name; the name keeps at least 2.5em, so it never squeezes to a sliver. Where the full name matters (the chat
  header's tooltip, the space's own views) it's never cut.
- These rules are built into parts: [Text that always fits](#text-that-always-fits).

### Text that always fits

Text in the window goes through three parts (`text-row.tsx`) that can't run out of their box. **New code never writes
`truncate`, `whitespace-nowrap` or `min-w-0` on text by hand**; if no kind fits, add one there. `className` on them is for
size and colour.

| Part | Use it for | What it does when there's no room |
|---|---|---|
| `TextRow` | A row of text with something fixed at its ends: `before` (a chevron), `after` (a count, a switch, buttons) | The ends keep their size; the text between them shares the rest |
| `Text kind="name"` | What the row is: a name, title or label | Wraps between words, never cut |
| `Text kind="mono"` | A tool's name, an id | Wraps after its own `_ - . /`, never cut |
| `Text kind="preview"` | Longer text of which one line shows: a description | Gives way first: cut, whole in a tooltip only while cut; on a line of its own once under 12 letters are left beside the name |
| `Text kind="value"` | A short figure or word ("12 tools") | Stays whole; moves to the next line |
| `PathText` | A path | Its folders shorten first, so the file's name stays. While shortened, the whole path is in its tooltip, on hover and on focus (it's a Tab stop only then) |

`SettingRow` and `Section` (settings/rows.tsx) do the same for Settings' rows and headings. A fold's heading that spans
its card takes `FOLD_FOCUS`, so its focus ring follows the card's edge.

- **Mono is for the name of a thing a person could type.** An instruction part ("Showing files") is words, so it's Archivo
  even in a list beside tools; the path in "Instructions file" is mono.
- **Two checks hold it.** `text-fit.test.ts` counts the hand-written classes per file, older ones only, and the counts
  only go down. `scripts/check-squeeze.mjs` opens every Settings page with long names and fails on text that runs out of
  its box, text cut with nowhere to read the rest, and a page that scrolls sideways.

### Never a collapsed column

"Names wrap, never cut" means **wrapping at word boundaries within a sane width**. It never means a column one
syllable wide: a row grows a line rather than crop its text (HIG
[Layout](https://developer.apple.com/design/human-interface-guidelines/layout)), but its name never gives up its width
to the text beside it.

- **UI text never breaks mid-word.** Names, titles, labels, messages and errors use `wrap-break-word`
  (`overflow-wrap: break-word`): it breaks only a single token too long for the whole line. Never `wrap-anywhere`,
  `[overflow-wrap:anywhere]`, `break-all` or `word-break: break-all` on them. Those are for mono content only: code,
  diffs, paths, ids, URLs.
- **A command to copy stays on one line.** An install command or other one-liner the user pastes into a terminal is
  never wrapped: wider than its box, it scrolls sideways in it (`overflow-x-auto whitespace-pre edge-fade`, no
  scrollbar) beside its Copy button (`InstallCommand`, engine-state.tsx). A URL split over three lines reads as three
  things.
- **The way on stays in reach.** A page whose main action row (Continue) sits under content that can grow, such as
  setup's Pick your AI with a card open, pins that row to the bottom (`sticky bottom-0 bg-bg-solid`) with a
  short fade above it, so it never drops below the fold on a laptop-height window.
- **A title keeps a minimum width.** In a row, the name is the item that keeps its room: `min-w-[min(16ch,100%)]`
  (never `min-w-0` alone on a name beside other text), and it takes the width it needs before anything secondary.
- **Secondary text gives way first.** A preview, subtitle, path or meta line beside a name gets only the room left
  after the name, so it's cut or drops to its own line before the name loses a single character of width: `TextRow`
  with a `Text kind="preview"` or `PathText` in it.
- **Check:** `scripts/check-squeeze.mjs` renders the main views and every Settings page with very long names at 1280, 900, 650 and 375 px and
  fails on any word split across lines, any text under about 6 characters wide that runs past 2 lines, any wrapped
  name squeezed beside a wider cut-off sibling, any text cut to under about 20 characters beside a wider pill or label
  that won't shrink, and any two pieces of text or icons drawn on top of each other. Mark something meant to overlap
  (a badge on an icon) `data-squeeze-ok`. Flexbox shrinks items in proportion to their natural width, so without
  these a long preview beside a name squeezes the name to a column one syllable wide.

### Documents and Markdown in panes

Rendered Markdown (`.markdown` in styles.css) is the same in a message, an artifact, a note or a report. Its headings
are a document's structure, so they sit **one or two steps above the body, never in display type**:

| Element | Size | Weight | Space above / below |
|---|---|---|---|
| h1 | `text-title` 16 | 700 | 0 at the top, else 24 / 8 |
| h2 | 14 (`text-lead`) | 700 | 20 / 8 |
| h3 | 13 | 600 | 16 / 4 |
| h4–h6 | 13 | 600, `text-muted` | 12 / 4 |
| Paragraph, list, table, code block | body | 400 | 0 / 12 |
| `**bold**` | body | 600 | |
| Table head | the table's 13 | 600, sans, as written (no capitals, no mono) | on `--panel` |
| List item | body | 400 | 4 between items; 20 indent |
| Inline code | 0.88em mono | 400 | |
| Code block | 12 (`text-sm`) mono, 1.5 | 400 | padding 8 / 12; a sunken well (`--panel`, hairline, `shadow-sunken`, `rounded-lg`). One line: 6 / 12, one row |

- **Inline code** (`.markdown code`) is a chip of the ink wash at 10% (`rgb(from var(--text) r g b / calc(alpha *
  0.1))`, the same colour as a 10% `color-mix()` with transparent but with no fallback copy in the build), never
  `--raised`, so it shows on `--bg`, `--raised` and `--elevated` alike.
- **No raw marks while a reply streams.** The paragraph being typed hides a mark it opened and hasn't closed yet (a
  trailing `**`, an inline code tick, a `*` or `_` starting emphasis at a word): the words after it show plain, and the
  mark comes back as bold or code once its closer arrives (`withoutOpenMarks`, markdown-blocks.ts). Code and math
  fences are left alone.
- **Nothing changes shape as a reply streams.** A line still being typed that's only a block's mark (`#`, `-`, `1.`,
  `>`, a fence's ticks) waits for its first word: drawn, it was a paragraph that turned into a heading or a list, and a
  lone `-` under a paragraph made that paragraph a heading for a moment. A code fence waits until it's known to hold one
  line or more (it closes, or its second line begins), so it takes its one-row or labelled shape once, and its closing
  ticks never draw as a line of code (`withoutUndecided`). The caret is drawn out of the line's flow, so the word being
  typed never wraps with it and comes back.
- **Syntax highlighting in code blocks.** A fenced block in a known language takes the same `tok-*` colours as code
  views and diffs, from the `--syntax-*` tokens ([Syntax colours](#syntax-colours)), so every theme, light and dark,
  gets them for free. The parsers load late (`code-colours.ts`): until they're in, the
  block draws plain in the same font, size and boxes, so only colours change (token spans take no line height of their
  own, since IBM Plex Mono's 600 face is taller than its 400 and would push a line 1 px down). An unknown or missing
  language, and a block over 8,000 characters (`CHAT_HIGHLIGHT_MAX_CHARS`, about 200 lines; more spans than that drop
  frames as a reply settles in), stay plain. In a reply still streaming, the block being typed stays plain until the
  reply moves past it, so it's parsed once, not every frame.
- **Which languages.** JS/TS, HTML, CSS, JSON, Python, Go, YAML, Sass, shell (`sh`, `bash`, `shell`, `zsh`,
  `console`), diff, TOML and Swift come with the first late file (`highlight.ts`, fetched when the window is idle).
  Rust, C/C++, Java, SQL and Markdown, whose parsers are big (about 280 kB together), are in a second
  (`highlight-more.ts`), fetched only the first time a block or file in one of them needs it. Shell, diff, TOML, SQL
  and Swift use CodeMirror's older stream modes, run by a small copy of its `StringStream` (`highlight-stream.ts`), so
  none of CodeMirror's editor comes with them.
- **Language label.** A block in a language Kothar knows names it as written in the fence (`ts`, `sh`), in a 28 px line
  of its own at the block's top: `text-xs` mono, `--faint`, not selectable. The corner buttons (Run, Wrap lines, Copy
  code) sit in that line, so they never cover the code's first line. An unknown or missing language gets no label.
- **One line is one row.** A block of a single line (a command, a path) is a compact row, 6 px above and below, about
  30 px tall in all: its language sits at the row's end in the same quiet style, giving way to the corner buttons on
  hover or focus. A line too long for the row has no language over it, and scrolls until its end is clear of the
  buttons. A 28 px label line over one line of code made a one-liner three
  lines tall. Longer blocks keep the label line.
- **Long blocks fold.** Past 30 lines (`FOLD_LINES`) a block shows its first 30, fading into the well's colour over its
  last 40 px, above a full-width **Show all N lines** (`text-sm`, `--muted`, the ink wash on hover). It opens and closes
  as one height change (`max-height` in the pre's own `lh`, `--base`, `--ease`; instant with Reduce Motion), and **Show
  less** folds it back, bringing its top into view if it's above the window. Every line stays in the page, so Copy code,
  find and screen readers get it all. A block still streaming folds as it passes 30 lines and stops growing there, so
  nothing jumps back when the reply ends.
- Headings use `text-wrap: balance`, 1.25 line height, no extra width (`font-stretch` 100%).
- A narrow pane (under 480 px) changes no size: it keeps the padding in [Whitespace](#whitespace) and lets lines
  wrap. Headings are already small enough that a long one takes two or three lines, not fifteen.
- The agent writes the document; Kothar decides its look. Nothing in an artifact's Markdown can raise a heading's
  size or weight.

### Elements today

| Element | Style | Where |
|---|---|---|
| Label (kicker) | `label-k`: 11 px mono capitals, 600, +0.06em | sidebar group labels (`NAV_LABEL`), Settings' list headings, panel tabs, Settings section headings. Never for words someone else wrote: a Markdown table's heads and a space's name (Home's groups) are content, in sans 600 and their own case |
| Dialog and page titles | `display`: Archivo 800, 112% wide, capitals; 16 px in dialogs, 18 px on Settings pages | Marketplace, New space, the work folder, extension setup, Settings pages |
| Confirm questions | Sentence case, never `display`: `text-title` 700, 104% wide, over a body; `text-body` alone. A question in capitals shouts. The dialog is padded 16 px all round | `confirm()` (`ConfirmDialog`, controls.tsx) |
| Main buttons | `BUTTON_FACE`: body text in sentence case, 500, with the key-like `press` | `Button` with `size="normal"`, any variant but ghost |
| Dialog answers | **Cancel is always a ghost** (`Button` draws a plain "Cancel" as one unless a variant is given), so backing out never looks heavier than the answer. When the answer itself cancels something ("Cancel plan"), the way out says **Go back** (`backOutLabel`), so no two buttons both say Cancel. The answer is `primary`; disabled, it stays the accent at 35%, still the default. A destructive answer in a confirm (Delete, Allow all) is `dangerSolid`, filled red; the outlined `danger` is for lone buttons in a page | every dialog's footer |

- Messages are 13, macOS's Body, like every other reading text; `text-body` and `text-ui` share the size but not the
  line height (1.6 for reading, 1.45 for UI).

Every button in the app reads in sentence case, core or extension, full size or small, so two side by side never look
like different kinds of thing. Header actions (refresh, close, maximise) are icons from `panel-icons.tsx`, never text
glyphs such as ↻ or ×. Text is never written in capitals in the source; `uppercase` does it, so screen readers and
tests read the words as written.

## Whitespace

Space is what makes Kothar calm, and it groups things before any line or box does. The spacing unit is 1 px
(`--spacing` in styles.css), so `gap-8` is 8 px.

### Spacing scale

A 4 px grid, with 2 and 6 allowed only inside a control. *Ours*: no reference publishes a pixel scale; the 4 px base
is the one point every source agrees on.

| Step | Use |
|---|---|
| 2 | Inside a control: icon to tight label, badge padding |
| 4 | Icon to label; between a name and its subtitle; list items |
| 6 | Inside a control only: a button's or row's vertical padding |
| 8 | Between controls in a row; a row's side padding; between a heading and what it heads |
| 12 | Between groups inside a section; a pane's padding when it is narrow |
| 16 | A pane's padding (popup, dock, side panel, card); between items in a calm list |
| 20 | **Between sections** |
| 32 | Around a page title; a document's top margin in a wide pane |
| 48 | An empty state's breathing room |

- Off-scale values in older code (10, 14, 18, 24…) are rounded in any PR that touches them: 10 → 8 or 12, 14 → 12
  or 16, 18 and 24 → 20.
- **Sections are 20 apart,** everywhere: side panel tabs, popups, Settings pages. Inside a section, 12 at most, so a
  section's gap is always the biggest on screen and reads as the break.

### Group with space first

1. **Space** separates groups: 20 between sections, 12 between groups, 4–8 inside one.
2. **A kicker** (`label-k`) names a group when space alone doesn't say what it is.
3. **A hairline** only where space can't: between a header and scrolling content, between side-by-side panes, between
   a toolbar and a list. The chat header's rule shows only once the transcript is scrolled: at the top, nothing runs
   under it, so it fades in over the first 16 px of scroll (a scroll timeline in styles.css; Firefox keeps it always). Never a hairline and a 20 gap together, and never a hairline between every row.
4. **A box** (border or fill) only for a thing the user acts on as one unit: a card, an approval, a code block. Never
   a box around a section that space already groups, and never a box in a box.

### Padding

| Container | Padding | Notes |
|---|---|---|
| Popup content, dock, side panel | 16; 12 when the pane is under 360 px | The content's left edge lines up with the header title's (`pl-16` on headers) |
| Popup or dock header | `h-44`, 16 left, 8 right | Icon buttons hug the right edge |
| Card, approval | 12 | |
| List row | 8 sides, 6 top and bottom (28 px with one line) | Rows touch; the hover wash shows their edge |
| Menu | 4 around, rows 8 sides | |
| Document (rendered Markdown) in a pane | The pane's padding, plus `max-w-[68ch]` | Never less than 12 at the sides |
| Settings page | 20 top, 32 sides; 16 under 600 px | Today the right side drops to 2 px under 600 px (`pr-2` in settings.tsx): text can touch the edge |

### Calm or dense

| Calm: more space | Dense: less space |
|---|---|
| Settings, popups' detail, documents, empty states, first run, approvals | Lists people scan or search: ⌘O, model menu, file trees, the Changes stack, diffs, logs, tables |
| 16 padding, 20 between sections, one-line subtitles | 28 px rows, no subtitles, 4–8 gaps, kickers instead of space between groups |

A dense view stays on the same scale and the same sizes; it drops subtitles and gaps, never text size or padding at
the pane's edge. Density is for when the user wants to see many items at once and knows what they're looking for.

### Narrow widths

- **Padding never collapses.** Under 360 px a pane's padding steps from 16 to 12; nothing goes under 12, so text
  never touches an edge.
- **A scrollbar gutter is not padding.** Overlay scrollbars (macOS) take no room, so a scrolling pane is padded on the
  right like the left; a switch at a row's end never touches the edge or gets cut by the pane's clip.
- **The chat header narrows by its own width** (a container, `@container/header`), not the window's: with both
  sidebars open the column is narrow in a wide window. The cost goes first, then the folders button, then the reset
  time beside the usage ring (`chat/header-gives-way.ts`). The name comes before all of them: as wide as its text, up
  to the row less the folder icon, with the folders button's words giving way to it at any width; past that it wraps
  between words onto a second line (inside a word only when it alone is longer than the row) and is cut with "…" only after two. Nothing is pushed past the
  column's edge over the right sidebar.
- **Row actions sit on the name's first line**: their box is one line of the row's text plus its padding
  (`min-h-[calc(1lh+8px)]`), centred, so they line up at any text size, however the name wraps.
- **Sidebars fold away before the chat gets cramped.** A sidebar docks only while the chat keeps 440 px beside it
  (`CHAT_BESIDE_PANELS_PX` in `layout.ts`): the left one from 672 px at its default width, both from 992 px (on a touch
  screen 560 px beside a 280 px sidebar: from 840 and 1160, [Touch](#touch)). Narrower,
  it slides shut (width to 0, no motion with Reduce motion on) and its header button and shortcut open it over the
  chat; widen the window and it docks again, open or closed as the user last left it.
- **A closed left sidebar peeks** (`edge-peek.tsx`, mouse only): resting at the window's left edge (8 px, 120 ms) or on
  the header's sidebar button (300 ms) slides the same panel out over the chat, under the header, with `shadow-overlay`
  and no scrim. The chat never moves for it. It goes 300 ms after the mouse leaves, on Esc, or once a space is picked,
  and stays while something in it is in use. The button or the shortcut pins it: the panel stays put and the chat makes
  room. A peek never changes the saved open or closed choice.
- **A sidebar over the chat gets out of the way of a jump.** Too narrow to dock, a sidebar opens over the chat; any jump
  to a message (a bookmark, a quote, search) closes it, so the message it lands on shows (`PanelBody`'s
  `closeOnJump`, `right-sidebar.tsx`).
- Gaps between sections stay 20. What gives way is the layout: toolbars wrap or move into Actions, side-by-side
  columns stack, shortcuts shown inline hide ([PATTERNS.md](PATTERNS.md#narrow-widths)).

### A phone's first screen

The screens a phone sees before the app (`phone/start.tsx`: pairing, add to the Home Screen, can't reach) are one
column, at most 480 px, the app icon, a `text-page` title and one primary action. They're made for a finger: fields
and buttons 44 px tall (Apple's smallest touch target), and field text 16 px (`text-title`), since iOS zooms into any
field with smaller text. Elsewhere the type scale is as above.

### Touch

Kothar opens on a phone or tablet in its browser (or as a Home Screen web app), connected to the user's own Mac or
server: the same app and screens, not a second UI. Everything here applies only where the main pointer is a finger
(`pointer: coarse`), so a desktop with a mouse looks and runs exactly as before, at any width. The rules live in
`touch.css`, `layout.ts` (`usePhone`, `BY_FINGER`, `typesByTouch`), `viewport.ts` and `touch-keyboard.ts`;
`npm run phone:check` holds them at 390 × 844, 360 × 800 and 844 × 390 (on its side) in Chromium and WebKit, and
`bench/phone/shots.ts` takes screenshots at phone and tablet sizes to look at. `touch.css`, `viewport.ts` and `touch-keyboard.ts`
load only on a touch screen, before its first draw (`touch.ts`, from main.tsx), so the desktop never downloads them. Code the
desktop's launch bundle carries for touch (a `BY_FINGER` branch) costs every desktop, so keep it small: what only a
touch screen needs goes in those files, or in code loaded only on a phone (`phone/`).

- **Text is larger on touch.** A phone or tablet is read nearer than a computer but in CSS px that are no bigger, so
  the default text size is 16 px on a phone (a step under iOS's 17 pt Body) and 15 on a tablet, and every token scales
  with it: the smallest label is 12 px on a phone, 11.5 on a tablet (`TOUCH_SIZE`, fonts.ts). It's the device's
  default, not a choice: Settings → Appearance → Text size shows it as "(default)", a size the user saved still wins,
  and picking the default again saves nothing, so it follows the device. Which device is read once from the screen's
  short side (`TOUCH`, layout.ts: under 600 px a phone), so an iPad in Split View keeps a tablet's size and nothing
  changes as a window resizes or the keyboard comes up. It applies before the first render, like any saved size.
- **A phone shows the list or the chat, one at a time.** A phone is a finger on a window under 600 px wide or tall
  (`PHONE_QUERY`), so a phone on its side (844 × 390) is still a phone, not a cramped desktop with a sidebar beside a
  chat 200 px tall.
  There the sidebar over the chat (see above) fills the window; opening a space, a subagent or Home closes it, and the
  chat header's left toggle becomes a ‹ named "Spaces" that goes back to it, as a phone's back button does. The list is
  the first screen, like a phone's list of chats: no sidebar toggle over it (an icon with a panel in it meant nothing
  there); the open chat shows selected, and tapping it goes back. An iPad in a narrow Split View is a phone this way.
- **A tablet docks like an iPad app.** The desktop's layout, with a 280 px sidebar (its larger text needs it, and a
  finger can't drag it wider), docked only while the chat keeps 560 px beside it: on its side the sidebar docks (and the
  right panel from 1160 px), upright it opens over the chat from the header's button, as Mail and Notes do. The chat's
  column keeps its 560 px measure, about 69 characters at 15 px.
- **A finger gets 44 px, everywhere.** `touch.css` holds the sizes as tokens; use one of them, never a number of your own:

  | Token | Size | For |
  |---|---|---|
  | `--control` | 44 px tall | Rows, buttons, fields, tabs, a tablet's menu rows, a tool call's row, More and other folds |
  | `--touch-menu-row` | 52 px tall | A row in a phone's menu |
  | `--touch-menu-text` | 17 px, growing with the text | That row's words |
  | `--touch-primary` | 40 px round | Send and Stop, the ↓ to the newest output |
  | `--touch-small` | 32 px tall | A small button with words, a code block's buttons |
  | `--touch-icon` | 20 px, growing with the text | An icon that is the whole button |
  | `--touch-icon-bar` | 22 px, growing with the text | The same in the chat header and the message box |

  A desktop's 20–30 px row grows to `--control` by itself (`touch.css`'s first rule, by role). A small control (an icon
  button, a ⋯, a Copy, an extension's message action, the fold chevron, a switch, an ⓘ) takes a finger anywhere in a 44 px
  square around it (`touch-hit`: an invisible `::after`), and its icon is drawn at the size above: a 14 px icon in a good
  44 px square still reads as too small to press. A switch is 48 × 28 and a slider's knob 24, on a 44 px strip.
- **A phone's menu is a list to pick from by thumb**: what the message box's +, model and shield open, any ⋯ and any
  select. 52 px rows, 17 px text, 22 px icons at the start (only where every row has one) with the tick at the end, a
  second line for what a choice does. It opens over the keyboard and scrolls inside what's left, always with a whole row
  in sight; on its side the model menu scrolls as one, thinking levels included.
- **Fewer, bigger controls.** A row that gets crowded wraps or moves its rare actions into the ⋯; it never shrinks them.
- **A press shows at once**: a small control's square lights with the ink wash, a row or button dims to 65%. Colour and
  opacity only, so a press never lays anything out.
- **A finger lands on the nearest control.** Squares never overlap a neighbour. Small neighbours sit 44 px apart
  centre to centre: `gap-20` between 24 px icons (a reply's bar, a message's ⋯ and Copy, a panel or popup header), a
  code block's buttons at `FINGER_RIGHT`, the fold chevron 22 px before the row's ⋯ and 12 px after its name; or are 44 px
  wide themselves, edge to edge (the message box's row, find in chat, a queued message, Sort by, a sidebar's icon tabs).
  A square never reaches into the row above: the Spaces label is 44 px tall around New group; an extension row's
  buttons that wrap leave 20 px between lines; a reply's bar sits 10 px up in a 10 px taller end, and a chat row is 10 px
  wider each side, since a row clips what hangs outside it; an ⓘ's square sits higher than its icon, clear of the field
  under it. `phone:check`'s sizes part (`bench/phone/sizes.ts`) opens every screen and holds 44 × 44 and no overlap for
  every control on it. Its names part (`bench/phone/names.ts`) opens the Marketplace, the chat's cards and Settings from
  320 px up with one-word names longer than the screen, and holds that text stays in its card and can be read.
- **Nothing waits on hover.** What a mouse reveals on hover shows at rest on a touch screen (`[@media(hover:none)]:opacity-100`,
  as the sidebar's ⋯ and a reply's Copy already did). Tooltips don't open on touch, so a tooltip never holds the only way
  to something.
- **No key hints on touch.** A touch screen has no keys to press: Settings' `/`, a question's 1, 2, 3, a menu's keys and
  the line of keys under a list don't show there.
- **A code block's buttons sit in its top line.** Shown at rest without hover, they'd cover the code, so on touch every
  block keeps its top line (named or empty, never the compact one-line row) and Copy code, Wrap lines and Run sit in
  it: the code reads in full, scrolling sideways at most.
- **The message box is one line at rest on a phone**, + and Send at its ends, as in Messages: 50 px, not 90. A tap in it opens
  its second row with the model and permissions; a menu opened from that row keeps it open. A draft left in it is one
  line too: its first with words in it, fading out at Send where it goes on. A tap opens all of it with the cursor where
  it was left, and Send sends it from there.
  A looser permission's amber shield shows at rest too, since it's a warning. + holds files and modes at every phone
  width. It's `touch.css` alone, from what the box already says about itself (its placeholder, its focus), so nothing
  measures or re-renders. The second row and a folded draft fade in (opacity, 200 ms; at once with Reduce Motion).
- **The chat keeps most of what the keyboard leaves.** The box grows to six lines, not twelve, then scrolls; it sits 8 px
  from the screen's sides and 6 from the keyboard; the transcript pads 12 px at its ends, not 24. On its side a phone has about
  190 px over its keyboard, so there the box stops at two lines and the chat's header steps aside while the keyboard is
  up (`data-keyboard`, from touch-keyboard.ts).
- **Send is a thumb's 40 px round button** (`--touch-primary`), and Stop in its place is a filled round one, not a bare red square.
  There's no Esc by touch, so while a turn runs a draft doesn't take Stop away: it sits to Send's left (`data-stop-beside`).
- **The keyboard stays after Send** (a tap on the box's row, or on a button in the chat such as Approve, never takes
  focus from the box, so nothing moves from under the finger). Nothing brings it up but a tap in a field.
- **Any of three gestures puts the keyboard away** (`touch-keyboard.ts`): a tap on the chat's words or the space around
  them, pulling the transcript down to read back, or a swipe down from the message box. Not a tap on what answers one (a
  button, a link, a fold, anything with a pointer cursor), a long press, a tap that stops the chat coasting or lets go of
  selected words, a swipe while a long draft can still scroll that way, or a drag of the cursor or a selection's end. A
  new thing in the chat that takes a tap is a real button or link, or shows `cursor: pointer`. The bar over an iPhone's
  keys (‹ › ✓) is iOS's own: a page can't change or hide it.
- **Your message gets its full width on a phone**, its Copy and ⋯ under it. Beside it they took 88 of 358 px, and a
  sentence broke into five short lines.
- **The box never says which key to press**: "Working…", not "Working… Enter sends it".
- **A popup on a phone is the whole window** (`PopupFrame`): Settings, the Marketplace and extensions'
  popups fill it, their colour running under the notch and the home bar and what's in them padded clear of those and
  the keyboard (`--root-inset`, #root's own inset, from viewport.ts). Only ✕ stays in the header: no Expand, and on any
  touch screen no resize corner.
- **Return adds a line on a touch keyboard; Send sends.** A touch keyboard has no Shift+Return for a second line, and a
  stray Return would start an agent working. ⌘Return (a tablet's own keyboard) still sends.
- **Fields are 16 px**, or iOS zooms the page in when one is focused and never zooms back out.
- **The app keeps to the safe area and above the keyboard.** #root is inset by `env(safe-area-inset-*)` (the page asks
  for `viewport-fit=cover`): index.html's style says so before any code runs, and `viewport.ts` writes the same inset
  inline, plus the on-screen keyboard's height while it's up (from the visual viewport), so the message box stays in
  sight above it. The home bar's room goes while the keyboard covers it. Measure the keyboard against the page's height
  (`pageHeight`), never `innerHeight`, which on an iPhone shrinks with it. The inline inset replaces the style's, never adds to it, so the safe area counts once; the screens
  before the app ([A phone's first screen](#a-phones-first-screen)) sit in the same #root.
- **The device's own bars take Kothar's colour.** The status bar, and the strip behind Android's home gesture, match what
  Kothar shows beside them in every scheme and theme: `themes.tsx` writes `theme-color` with each change and saves the
  colour, so index.html paints the next load in it from the start. Where the browser draws the page edge to edge, `--bg`
  runs under the strip. In an installed Android app the browser paints the strip itself, in the manifest's one
  `theme_color`: with System the manifest names none, so the strip follows the device; with Light or Dark picked it's
  that colour (`/manifest.webmanifest?color=`), which an installed app picks up within a day or so. The service worker
  never keeps the manifest. Not `display: fullscreen`: it hides the clock and battery too.
- **Nothing you type in sits under the keyboard.** What opens over the window (search, the command palette, dialogs, a
  tablet's popups) lies outside #root, against the window's full height, which doesn't shrink with the keyboard. So
  `keyboard.css`, loaded only on touch, keeps every such layer between `--shown-top` and `--shown-bottom` (what
  `viewport.ts` says is covered), scrolling inside; search keeps room for several results. Give a new layer `fixed
  inset-0 m-auto` (a dialog) or a `PopupFrame` and it's covered; any other place needs a line there. A field low in a
  page scrolls into view as the keyboard comes up, and everything returns to its place as it goes. `phone:check` raises
  a stand-in keyboard under every field (`bench/phone/keyboard.ts`).
- **A swipe goes between the list, the chat and the right sidebar** (`swipe.ts`, touch only). In a chat, right opens the
  list and left opens the right sidebar, if it has anything to show; back the way it came closes it. The panel follows
  the finger 1:1, can be caught and turned round, and lands past halfway or at a flick (0.35 px/ms), setting off at the
  finger's speed and easing to a stop in 160–320 ms, no bounce. Direction is read once, after 6 px; mostly up and down is scrolling. It leaves alone wide code, tables
  and diffs (they scroll, and never hand over at their end), fields, sliders, drag handles, selected text, popups, a
  second finger and the outer 24 px, which are the browser's back swipe. It presses the header's button and the scrim,
  so whether a sidebar is open stays in one place, and swiping is never the only way. With Reduce Motion it switches on
  letting go. A docked sidebar stays put. The first tap after a swipe, even while the panel still slides in, presses what
  it hit: the swipe does that itself, since Chromium may send no click for it.
- **What moves is scrolling or a compositor animation.** Safari redraws a page 60 times a second even on a 120 Hz screen;
  only its own scrolling and its animations of `transform` and `opacity` may run faster, and they go on while the page's
  code is busy. So a sheet slides by `transform`, never by width, with a cubic-bezier (a `linear()` spring runs on the
  main thread there). The rest is kept short: the spaces list stays drawn while it's away (`KeptSheet`), a chat opens
  with its newest 8 rows and fills in above, but not under a finger that scrolls (chat.tsx), and a reply types in steps
  of 1/30 s (smooth.ts). No `:has()` on the page, the transcript or a reply's text: it's looked at again for every word.
  `bench/phone/smooth.ts` measures it ([docs/performance.md](../../docs/performance.md)).
- **The page never scrolls sideways.** The transcript and composer pad 16 px on a phone; code,
  tables and diffs scroll inside the column. Edge resize handles hide: a finger at a phone's edge is the browser's
  back swipe.

## Surfaces

*Ours*, after Apple's layering (HIG [Materials](https://developer.apple.com/design/human-interface-guidelines/materials)):
a few heights, each nearer the light than the one under it, so a card is never darker than the page it sits on. Kothar
keeps four:

| Height | Surface | What | Shadow |
|---|---|---|---|
| Desk | `--panel` | Chrome: the sidebar, side panels, Settings' nav | none; the sidebar casts a 20 px shade on the canvas's edge (`pane-edge`, `--pane-shade`) while docked |
| Page | `--bg` | The canvas: the transcript, a popup's body | none |
| Lifted | `--elevated` (`bg-elevated`) | Cards (`CARD` in controls.tsx): Settings groups (`GROUP`), a turn's opened steps, subagent reports, extension cards, setup's engine and choice cards, Marketplace tiles, theme tiles; the composer; dialogs | `shadow-raised` on the page, `shadow-overlay` as a dialog |
| Floating | `material` | What opens over the work: menus, selects, the Actions list, header popovers, the find bar; the lost-connection pill, in its tone's opaque fill. Not the `/` skills: they're a tray of the composer itself (Composer row) | `shadow-floating` |

- **`--elevated`** is worked out from each theme's tokens (styles.css `:root`), so Marketplace themes get it free: in the
  light a near-white sheet (`--bg` 45% into white), in the dark the panel with 4% of the text (the most that keeps
  `--faint` at 4.5:1, `themes.test.tsx`). Glass keeps its see-through panel (`:root[data-glass]`).
- **`material`** is `--elevated` at 94% with what's under it blurred (20 px, saturate 1.5), as macOS menus are; on a
  see-through window it goes solid like every floating layer, and blurs nothing (the OS already does).
- **A dialog on the see-through window** (Glass over the window blur) blurs and dims the app behind it and takes a
  light tint (`--glass-dialog`). ⌘O and ⌘P don't: they float over a sharp window with only their `shadow-overlay` and
  stay solid like a menu, as in every other theme (styles.css, `palette-glass.test.tsx`).
- **A toast's shadow is never cut.** Toasts grow in with `MOTION.collapse`, which clips only while it moves; once open
  the shadow falls soft past the toast's box (`collapse-unclips.test.tsx`).
- **A toast's second line** (`detail`) says why, under the message: `text-sm` `--muted`, 2 px below, wrapping at
  words with the message, never a path or raw error (the sandbox refusal's "bubblewrap is too old here…").
- **What's read sits in, what's acted on stands up.** A code block is a sunken well; cards, the composer and controls
  are lifted. Never a lifted box inside a lifted box ([Group with space first](#group-with-space-first)).
- **A row lit on a lifted surface** uses the ink wash, `bg-wash` (the text's colour at 7%): it shows on any surface,
  where the page's `--raised` can match a lifted dark one. Hover glides in menus, ⌘O, the Actions list and selects, and ghost
  buttons, use it; the sidebar and lists on `--panel` keep `row-states.ts`.
- **`--raised` and `--hover` on a lifted surface, in the dark,** are worked out from that surface (`--elevated` 12 and 22
  steps lighter in each channel), set once on `.bg-elevated` and `.material` in styles.css, so every button's face,
  open menu trigger, picked row and Send's empty circle inside one shows without a class of its own. The theme's own
  `--raised` was one or two shades from the surface there. In the light nothing changes, and Glass keeps its see-through
  fills.
- **Moving between heights.** A card clicked whole (`CARD_LIFT`) rises 1 px to `shadow-floating` under the pointer
  over `--base` and settles back while pressed; the composer lifts from `shadow-raised` to `shadow-floating` while you
  type, its border turning accent at once. Reduce Motion: no rise, the shadow still changes.
- **Pages** get the same lifted surface as `--k-elevated` on `k-card` (kit-css.ts).
- **An extension's card in the chat** (`NoteView`, the plan card among them) takes the column's full width and left edge,
  as the tool rows above it do, and its body starts at the card's left padding. Its extension's icon sits small and
  `--faint` in the top right corner (the body keeps 28 px clear there), not as a 24 px tile the body is indented past.
  The buttons that answer it (a row with a primary button, a form's Save) are full size, as an approval card's are; the
  rest stay small. Prose with something at its row's end (a plan's step and its status) wraps beside it, never pushes it
  to a line of its own.

## Switches

*Ours.* The knob, not a paler track, says On, so On never reads as disabled (as on Material's switches and the page
kit's `k-switch`).

- **Off:** a shallow well (`--switch-off`, the faint grey at 50%, with an inset shade at its top, `--switch-well`) and a
  near-white knob (`--switch-knob`) with a soft shade (`--switch-knob-shade`, stronger in the dark).
- **On:** the track fills with the accent and the knob turns `--on-accent`, the colour text has on the accent, as on a
  main button: in the light the same white knob on the strong blue, in the dark an ink knob on the field blue, so On
  reads lit, not faded.
- **Disabled:** half opacity and no knob shade, so it never passes for On.
- **Motion:** the knob slides and its colour and the track's fade together over `--base`; while held it stretches 4 px
  (3 px small) toward where it will go, as Apple's do. Reduce Motion: every change is at once.
- Tokens in styles.css `:root`; the component is `Switch` in controls.tsx.

## Empty states

*Ours.* Every empty view uses `EmptyState` (empty-state.tsx): a 20 px glyph from the icon set on a 44 px lifted tile
(`--elevated`, `shadow-raised`, `rounded-xl`), the one line in `text-body` semibold, one quiet line saying what will
show up, then at most the one action or starters. It rises 4 px once as it shows (`empty-rise`; none under Reduce Motion).
A popup holding only an empty state is a small sheet sized to it (`PopupFrame`'s `compact`: 440 px wide, high in the
window like Spotlight, no resize corner or maximise), and takes its usual size once something arrives. Today: an
extension's popup whose view is only an `empty` (Memory with nothing summarized). In the main area (the window with no
space open) it sits in the middle instead. Home has none: its message box is what to do there, under one muted line. Layout rules are in [PATTERNS.md → Empty states](PATTERNS.md#empty-states).

**Empty chats are calmer still.** A chat with no messages already has its
message box, the thing to do, so its empty state has no glyph tile and only what the box can't say. It's an invitation ("What should we
work on in Garden planner?", `text-body` semibold), one quieter `text-sm` line on where agents work (the folder in the
code face), and one key, the palette's (`PaletteHint`; none on a touch screen), since ⌘P reaches every other. No
"Drop files" line (dragging shows its own overlay) and no Add a folder button: the header's folder button
is the one way, and the line points at it. Starters are on Home
instead, until the first message in any space (`InboxWelcome`, inbox-welcome.tsx): "What do you want to get done?"
(`text-body` semibold) over its message box, in the place of the sphere's line, and under it a few questions, and one faint
line of community extensions to try. They use
`CHIP` (starters.tsx), a quiet pill: hairline border, `--muted` text, no lift or shadow, so a suggestion never reads louder than the box; hover
brings the text to `--text` with the accent edge, pressed settles a shade darker.

## Home's sphere

*Ours.* Home's face (`InboxSphere`, inbox-sphere.tsx; its drawing is `sphere-field.ts`): a ball of faint dots in the
accent, on which each space is one bright dot. Particles were agreed for the startup screen only; this is a deliberate
exception, with limits:

- **This screen only**, never another view, and never the website.
- **A picture, not an assistant.** No face and no speech. Home's message box is apart from it, under its line, and
  always names the space it writes to. The sphere's line (`sphereLine`: "2 running, 1 needs you, 3
  replies") describes the spaces and never talks as an agent.
- **Decorative.** It's `aria-hidden` with no Tab stop: the rows and the line say everything it does. It can be taken out
  without Home losing anything, and where a canvas fails there is simply no sphere.
- **Still when nothing runs.** It draws only while Home shows and is in view, and turns only while a space runs, the
  window is in front and the pointer isn't on it. Otherwise it asks for no frames. Reduced motion: never a frame; a
  change is drawn once.
- **Never in the list's way.** Large (264 px, at most 40% of the window's height) while nothing waits, 88 px otherwise.
  Its code loads after Home's, into room already kept for it; if it never comes, the room goes. Its room glides as
  it changes size (`--base`; at once under Reduce Motion) with the ball as large as fits in every frame, never over the
  words or the box under it, and never while the user is writing in the box under it.

| State | Its dot, told apart by shape as well as colour |
|---|---|
| Idle | A small dot |
| Running | A soft glow, and the ball's own dots near it light up. The one glow in the app (against [paper, not glows](#look)) |
| Reply not seen | A larger dot in a thin ring |
| Needs you | `--amber`, in a ring, standing off the ball on a line |
| Pointed at | A brighter ring and its name in a small label, which never hides a small ball: beside the dot, or above the ball where there's no room (a phone); from its row, the ball also turns it to the front |

A space has one dot, showing the first of these that holds: needs you (it or a subagent of it has a card on Home),
reply (it has a row under Replies), running (it or a subagent works), idle. Archived spaces have none, as in Home's
rows; the main chat has one.

At a glance, what needs you comes first, then replies, then what runs, then idle, wherever each is on the ball: on the far
side only an idle dot fades away, the others are a little weaker than in front. One that needs you is never under another
dot, and glows tighten as more spaces run, so fifty don't blur into one.

A space's place comes from its id and stays while others come and go. At rest the ball faces what matters most: a space
that needs you, then replies. Colours are the computed `--accent` and `--amber`, so any theme works; a broken accent falls
back to the text's colour, a broken amber to the accent.

## Key caps

A key is always drawn the same way: `KEY_CAP` (key-hints.tsx), a quiet lifted cap
(`bg-elevated`, `shadow-raised`, `rounded-sm`, `--muted` text in the sans face), with the text size from where it sits
(`text-2xs` in a hint line, `text-sm` in an empty state). `ListKeyHints` uses it.

**Keys line under keyboard lists.** A list worked by keys ends with one quiet line naming them:
"↑↓ Navigate · Enter Select · Esc Close" (`ListKeyHints`, `text-xs` `--faint`, middots between, behind a hairline).
⌘O's search, ⌘P's commands and an Actions list long enough to have its search field show it; a short Actions list
(no field) is read at a glance and doesn't. It's plain text, never buttons, and names only keys the list really takes.
⌘O and ⌘P end the line with the keys that open them ("⌘O Search"), right-aligned in the rows' key column (the list's
scrollbar gutter plus a row's 8 px). Never inside the field, where a key reads like typed text.
The arrows cap has a spoken label ("Up and down arrows") for screen readers.

## Shape and depth

- **Radii** (styles.css): `rounded-sm` 2 px, `rounded` 3 px, `rounded-lg` 4 px, `rounded-xl` 6 px. Scrollbar thumbs
  are square too; switches are round pills ([Switches](#switches)).
- **Scrollbars show only while the user scrolls** (`scrollbars.ts`): that box's alone, gone a second after, kept while
  the pointer is on it or drags it, and never for a scroll Kothar makes. Their room is always kept, so nothing moves. A
  list or line cut where it could pass for whole gets an edge fade (`useEdgeFade`), as the sidebar's list does. Phones
  keep their own bars, and more contrast keeps them all.
- **Elevation** (`ELEVATION` in themes.tsx): paper on a desk. Each level is a hard 1 px contact line plus one or two
  soft ambient layers that widen with the height (`raised` 6 px, `floating` 20–40 px, `overlay` 44–88 px), all lit
  from above. Dark shadows are stronger and keep a 1 px top highlight (the theme test requires it). Light ones are ink
  at 3–26% per layer. Which surface takes which level is in [Surfaces](#surfaces).
- **Selectable rows** (row-states.ts), in the sidebar, extension lists (Notes, Research, Artifacts, Home, …) and the
  Memory tab's list, share one look. The open row is lifted like a card (`bg-elevated` with `shadow-raised`) with a
  2 px accent edge on its left; a hovered row gets only a flat wash, half `--raised`, with no accent, and hovering the
  open row leaves it as it is. The two go opposite ways from the panel (paper above it, a shade into it): a full
  `--raised` fill was only 4 shades past the hover wash in the light theme, and nothing darker keeps `--faint` at
  4.5:1. The sidebar's launcher and tab rows, Settings' nav (its current page) and the Marketplace's list and compact rows (the
  picked item, `ROW_ARIA_SELECTED`, under one gliding wash) use the same two states; a Marketplace grid card keeps its
  own: the accent border picked, the lift on hover. Keyboard focus
  keeps the accent outline from styles.css, so open, hovered and focused never look alike.
- **Long menus** (`Select`'s `search`, used by the model menus): capped at about ten rows (360 px with the box,
  never taller than the room beside the trigger), scrolling under sticky group headings. Past `SEARCH_AFTER` (8)
  options a search box tops the menu, focused as it opens; it matches every typed word anywhere in a row's label or
  group, hides empty groups, says `No models match`, and Enter picks the first match. Letters typed on a row go to the
  box rather than the menu's jump-to-letter, Up from the first row returns to it, and Escape clears it before closing.
- **After a pick in the message box** (mode, model): focus goes to the box (`afterPick`), so typing goes on; Escape leaves
  it on the picker, and a touch screen's keyboard stays down. The model menu's last row, under a line, turns on an engine
  that's installed but off ("Turn on Codex…", Settings → Engines).
- **Pickers from a menu** (`PickerList` in menu.tsx): an entry with several targets ("Move to…", its label ending in
  "…") opens the shared searchable Actions list under the row it came from, the ⋯'s panel and rows exactly, holding
  the targets and any "New …" last. It opens and goes at once like every menu; typing filters, ↑↓ move, ↵ picks, Esc
  closes and hands focus back to the row. A menu never lists one entry per target, nor Move up / Move down (dragging
  and ⌥↑ / ⌥↓ do that).
- **Panel tabs** are mono capitals; the open one is underlined in the accent (like the website's nav).
- **Find in this chat** (⌘F, `chat/find.tsx`) floats over the transcript's top right: a `rounded-xl` panel with a
  hairline and `shadow-floating`, 36 px tall, at most 340 px wide. It holds the search `Icon`, the field, the count
  (`3 of 12`, `No matches`, Archivo with tabular figures) and ghost icon `Button`s (`chevronUp`, `chevronDown`,
  `close`), each named with its keys in a `Hint`. Matches are marked with the CSS Custom Highlight API
  (`::highlight(kothar-find)`, styles.css), never by changing the transcript's nodes: every match a 22% accent wash,
  the current one filled with the accent and `--on-accent` text. Never amber, which means something needs you.
- **Approval cards** keep the amber left edge on a panel barely tinted amber (`--color-permission-bg`, 4%). A command
  over 60 characters, or of several lines, is shown whole in a block of its own under the sentence (`--bg`, a hairline,
  `text-sm` mono), its lines breaking only between words, never after a hyphen; a shorter one stays in the sentence.
  A character that doesn't show but turns the text around it (U+061C, U+200E-200F, U+202A-202E, U+2066-2069) gives any
  command, path or address the block, and is shown there by its code in red, holding its turn to itself: what's read is
  what runs. Ordinary Arabic and Hebrew stay as they are.
- **Empty radios and checkboxes** (a question's options, permission profiles, task lists) are outlined in `--muted`, not
  a hairline: they're controls, so the outline is at least 3:1 on any surface, in every opaque theme (`themes.test.tsx`).
- **Icons** are one set, drawn by one renderer (`Icon` in panel-icons.tsx): 16 × 16 outlines, 1.4 px lines with round
  ends, in `currentColor`; 16 px in tabs and beside text, 14 px in the composer and on messages. Any extension may use
  any of them anywhere. An extension's own SVG (`Extension.icons`) is drawn as a mask filled with the text's colour, so
  it follows the theme, hover and accent like the rest. Nothing checks its style: like Obsidian, Kothar trusts the
  developer to match, and its code already runs with full access, so an icon adds no risk of its own.

## Motion

Springs follow Apple (bounce 0, [WWDC23](https://developer.apple.com/videos/play/wwdc2023/10158/)), in its two numbers
(`visualDuration`, `bounce`), and what opens many times a day has no animation, as in Raycast. The timings are
**ours**. The full set of motion tokens (`--instant` to `--slow`, `SPRING.glide`, `.base`, `.layout`) and one entry
per interaction are in [INTERACTIONS.md](INTERACTIONS.md). Hover is one wash per list that appears in place and glides
from item to item ([INTERACTIONS.md → 01](INTERACTIONS.md#01-hover-glides-between-items)); the per-row trail below is
the fallback for anything not yet moved to it.

| What moves | Decision | Today |
|---|---|---|
| Anything Motion animates, by default | Spring, `bounce: 0`, `visualDuration: 0.22` s (the same 220 ms as `--base`) | `TRANSITION`: a 0.22 s ease-out tween |
| Things opened many times a day: ⌘O, the Actions list (⌘K), menus, selects, the model menu | No open or close animation: they appear and go at once. At most a 80 ms fade in, never a rise or scale. ⌘O and ⌘P float with no scrim, like Spotlight: their `shadow-overlay` sets them apart, so opening never flashes the window grey | ✓ `MOTION.menu` (80 ms fade, no exit): ⌘O, ⌘P, menus |
| Popups (Research, Notes, Artifacts, Settings…) | A 120 ms fade in; closing is instant | ✓ `MOTION.popup` (no scale, no exit): `PopupFrame`, its scrim, the confirm dialog, New space and the other small dialogs. With an exit, an Esc pressed while one animated out was lost |
| The composer's `/` tray | Grows up out of the box's top edge (a clip reveal from the bottom over `--base`, `--ease`) with the menus' 80 ms fade; it never rises or drops over the chat. Closing is instant. Reduce Motion: the fade only | ✓ styles.css `.slash-tray` |
| Rows when a list's order changes other than by a drag (⌥↑ / ⌥↓ once the core answers, a group moved, another window) | Each row slides from where it was to its new place (`SPRING.layout`), at most `REORDER_TRAVEL` (120 px); further, it slides in that far and fades in. Never a snap, never a row flying the length of the list | ✓ the sidebar's spaces and groups (`ReorderSlide`, reorder.ts) |
| The find bar (⌘F) | Like ⌘O: `MOTION.menu`'s 80 ms fade in, no rise or scale; closing is instant | ✓ `chat/find.tsx` |
| Selection moving between rows (keyboard ↑↓ in ⌘O, Actions, popup lists) | The highlight glides to the new row with a spring without bounce | ✓ ⌘O, ⌘P, Actions, selects |
| Hover | One wash per list, glides between items (`SPRING.glide`); appears in place when the pointer enters; fades out over 150 ms when it leaves | ✓ sidebar, launchers, Settings nav, the Marketplace's list and compact rows, selects, ⌘O, every menu and ⋯ list; extension lists still per row |
| The open item's marker (row accent edge, tab underline) | Slides to the newly opened item (`layoutId`, default spring) | Switches in place |
| Folds opening and closing | Height with the default spring; content fades in 120 ms | Varies |
| Loading dots for a short wait (a page of older messages) | Out of sight for 500 ms, then a 150 ms fade in (`.loading-later`); the row keeps its room meanwhile, so nothing moves when they appear. A wait shorter than that, such as a pause at the loaded edge, shows nothing | ✓ the transcript's "Loading earlier messages" |
| A card another window answered first (this window's Approve, Deny or Submit came a step late) | No error and no toast: the card turns into the other window's answer, and a quiet `text-xs` `--muted` "in another window" eases in beside it, a 2 px rise and fade over `--base`, `--ease`. Never shows the request's id. Reduce Motion: it's simply there | ✓ `AnsweredElsewhere`, chat/permission.tsx |
| The room under a held message after Esc or Stop | No reply comes to fill it. It first takes in the Interrupted row at once (the view never steps up for it), then shrinks over `--base`, `--ease`, and the transcript eases down to end above the message box. That's while Kothar has the view, or the user only nudged it (within 16 px). If they scrolled up to read, the room out of sight goes at once and nothing they see moves; what's left in view goes, the same way, once they scroll on down at the end (wheel, trackpad or a down key). A reply that finishes keeps its room | Gone at once |
| A sidebar over the chat | Slides in and out by `transform` (default spring); docked, its width opens and closes, and the chat makes room | Instant |
| Scroll jumps (↓ to the bottom, jump to a message) | Ease-in-out, 250–450 ms by distance; any wheel, touch or key stops it | Instant |
| The desktop window while the core starts | The intro's dots, in the accent the window had last and on its background, fly in from the edges and make a ring in 600 ms where the K will land: 46 px in radius, bright at one end and fainter all the way round, one turn in 4 s. It turns for as long as the start takes and goes on without a jump as the app's page takes over. No visible words ("Opening Kothar…" is for screen readers). Reduced motion: the ring fades in (200 ms) and stays still. A paired device has its own quiet line until the app's code is in, then the ring | ✓ `packages/desktop/src/start-page.ts`, `intro-ring.ts` |
| The startup intro (setup screen only, once each time the app opens) | The ring above is the loading indicator: it stays at least 800 ms from its first dot, and until the core has listed its engines (5 s at most). Then it breaks up: the dots burst outward, still going the way it turned, and settle into the stencil K over 950 ms. Ring, dots and K are all in the accent. The solid K takes over, a light passes over it once (white; a shade on an accent too light for white), then the canvas stops. All times below count from the ring's breaking up. **When setup is next** (a new install, or setup not finished): once the light has passed (~1.75 s) the heading fades in under it (800 ms, `--ease`, 8 px rise), then ~700 ms later one quiet `text-sm` `--muted` line, "Press any key to continue" ("Tap to continue" on a touch screen, by `BY_FINGER`; 700 ms, 4 px rise), and it waits: no timer moves it on, and the line doesn't pulse (no decorative loops). A click or key before then jumps to that finished screen (both lines in 350 ms); the next goes on to setup (Pick your AI, then Where do you want to start? when there's something to import). **When setup is done** there's no prompt and no wait: the heading comes in under the light (from ~1.25 s), and ~500 ms after the light has passed (2.15 s) the intro goes on into the workspace by itself; a click or key goes on at once. If the engines aren't known yet it keeps the setup rule (prompt shown) until they are. Going on plays the intro in reverse (the exit, ~0.8–1.1 s): the solid K and the words give way to their dots over 180 ms, then one of two variants, picked by `INTRO_EXIT` in `setup-screen.tsx` (default `lines`). **Lines:** the dots stream (eased in and out, gently bowed, left dots to left points, set off over 150 ms, 420–520 ms each) to the next screen's structural hairlines, measured from the real DOM as it exits (elements marked `data-hairline`: `right` or `bottom` for an edge, `outline` for a bordered box, `text` for a heading's letters), and draw them in each one's own border colour as they land. Into the app that's the sidebar's edge, the header's divider and the composer's outline, already laid out under the screen; into setup, Pick your AI mounts held (invisible, `inert`) so its heading and engine cards can be measured, and the dots gather into the heading's letters and the cards' outlines. Once ~92% have landed (760 ms at most) the next screen fades in over 450 ms (`--ease`, no rise, so the drawn lines sit exactly on the real ones), then the canvas goes. With nothing to measure within 260 ms it dissolves instead. **Dissolve:** the dots drift out from the K's middle and fade over ~700 ms; the next screen fades in from 420 ms (450 ms, 8 px rise). Into the workspace, the next screen fading in is the whole setup screen fading out over the app. A key or click during the exit jumps to its end. **Leaving setup for the app** (Start new or Import from your setup on Where do you want to start?, or Continue on Pick your AI when there's nothing to import) plays the same lines hand-off with no K: the step gives way to its dots over 180 ms (the heading's letters from its `data-hairline="text"`, the words marked `data-handoff-text`, and dots every ~5 px along its cards' `outline`s, in the accent), they draw the app's hairlines, and the setup screen fades out over the app (~1–1.2 s in all); the step is `inert` meanwhile, and Import opens over the app once it's over. Esc leaves with a plain fade. Pick your AI has one way past, Skip for now beside Check again (Continue once an AI is ready), never a second Skip in the corner. Nothing persists: once the exit ends the canvas is removed and no frame is asked for, so there's no particle background behind setup or the app and zero idle CPU. A key during the ring counts the same; into the workspace, the ring's dots go straight to the app's lines. Reduced motion: the still ring fades to the K, and the heading and line fade in, by the same rule (a key or click when setup is next; on by itself at ~0.9 s when it's done), and going on is a plain crossfade with no particles. It plays once per launch: a reload or hot reload in the same window doesn't replay it (`sessionStorage`), a new window does. A reload while setup isn't finished still opens setup, on Pick your AI (`setup-gate.ts`), so it never lands on Home half set up. Frames stay cheap on a slow first launch: nothing is measured per frame, the dots are drawn in a dozen batched fills, the light fills only the K's box, and idle-time loading waits until it's still (`idle-gate.ts`). Never reused on the website or elsewhere; Home's sphere is a drawing of its own | ✓ `intro-ring.ts`, `intro-field.ts`, `setup-screen.tsx` |
| Home's sphere | The one place particles show inside the app, and the one slow turn (40 s): only while a space runs, about 20 frames a second. A state change takes ~400 ms, a turn to a pointed-at space about a second. Otherwise still, with no frames ([Home's sphere](#the-inboxs-sphere)) | ✓ `sphere-field.ts` |
| Nothing | Bounces, overshoots or loops for decoration | Same |

Reduced motion turns every row above into an instant change. Everything not listed keeps today's values below.

| Rule | Value | Where |
|---|---|---|
| Easing | `--ease`: `cubic-bezier(0.16, 1, 0.3, 1)`; Motion's `EASE_OUT` is the same curve | styles.css, controls.tsx |
| Press | `--fast` 150 ms | styles.css |
| Hover, colour, Motion's default | `--base` 220 ms; `TRANSITION` 0.22 s | styles.css, controls.tsx |
| Menus and tooltips | 80 ms fade, no rise (they open dozens of times a day) | `MOTION.menu` |
| A card arriving under a reply (Memory's saves) | `--base` 220 ms rise of 4 px, once | styles.css `note-rise` |
| The changes line arriving under a reply | The same 4 px rise, once; its fold opens with `SPRING.base` | styles.css `.changes-line` |
| The lost-connection pill (`LostConnection`, banners.tsx) | Floats over the transcript, centred on the chat's own pane: drops 6 px in and fades with the default spring, and leaves the same way; Reduce Motion only fades. Never pushes the chat down | Motion `m.div` |
| A notice stepping to its next state (Sign in → Waiting… → Signed in) | The same 4 px rise, each time its tone or busy changes | styles.css `[data-notice]` |
| A picture opening full size | Zooms out of its thumbnail to fill the window (scaled to fit, at most 4× its own size) with the default spring, and back into it on close; reduced motion only fades | `ImageLightbox`, chat-image.tsx |
| Tooltip to tooltip | 150 ms glide (`GLIDE_MS`); a closing tooltip's ghost holds 120 ms, then fades over 100 ms | `Hint`, controls.tsx |
| Hover washes | on at once, off over 150 ms (`--hover-in`, `--hover-out`) | styles.css base rules |

- **Buttons** (`press` utility): on hover a main button lifts 1 px with a hard 1 px line under it, like a key; on
  press it drops back and shrinks to 98%. Ghost, small and icon buttons don't lift or scale: a ghost one darkens one
  step while held (`active:bg-hover`, at once) and fades back over `--fast`.
- **Cards** clicked whole lift 1 px to the floating shadow on hover (`CARD_LIFT`, [Surfaces](#surfaces)).
- **Revealed on hover:** a control shown only when its row is hovered (a row's ⋯, the Spaces label's New group, a
  file's Open and Pin, a reply's Copy) fades with `opacity` alone and **always takes clicks**, never
  `pointer-events-none` until hovered. The browser doesn't always have `:hover` when a click lands (the first click
  into the window, after a menu closes under a still pointer, a tap, some tap-to-click timings), and a click-through
  control let that click fall to the row under it. It shows on hover, on keyboard focus (`:focus-visible`, never
  `focus-within`), while its menu is open, and always on touch screens (`[@media(hover:none)]:opacity-100`). Its place
  is kept at rest, and where it shares a spot with other text, it stacks above that text, which is click-through.
  `hover-reveal.test.ts` keeps the click-through pattern out.
- **Known gaps:** see the [audit](INTERACTIONS.md#audit-and-backlog).
- **Tooltip to tooltip:** once a tooltip shows, the next trigger's opens at once (the Provider's skip delay) and its
  box glides from the old one's place and size to its own while its text fades in, so sweeping across a toolbar
  never blinks. A closing tooltip leaves a ghost (a copy hidden from screen readers) for 120 ms to bridge the gap
  between triggers; a click or key closes with no ghost. Only the first tooltip waits for the open delay.
- **A tooltip never outlives a press:** any click or key anywhere closes every open tooltip, so one shown under the
  pointer isn't left over the panel its shortcut toggled or a dialog that opened. It comes back only once the pointer
  leaves its trigger and returns.
- **Hover washes trail:** a button, link, menu item, tab or anything with a `hover:` class lights at once under the
  pointer and fades out over 150 ms (zero-specificity base rules, so an element's own `transition-*` utility wins).
  This is the fallback; lists move to the shared gliding highlight as they're touched (see above).
- **Reduced motion:** `MotionConfig reducedMotion="user"` in `main.tsx` stops Motion's animations and the tooltip
  glide and ghost (tooltips swap at once); hover washes switch with no fade; `press` drops its lift and scale; shimmer
  and indeterminate bars only run under `prefers-reduced-motion: no-preference`.
- **No overscroll:** `overscroll-behavior: none` on `html` and `body`.
- Nothing decorative loops. The only loops are status: the streaming caret, the Working… shimmer (also on a running
  step's name and on Thinking…) and install bars. A
  loop stops when what it reports has: with the window's connection to Kothar lost, the caret holds still and dims and
  Working… gives way to the box's reconnecting words.
- **Loops are cheap:** every endless animation uses `steps()` at about 20 frames a second, never a smooth curve, and
  holds still while the window is unfocused or hidden (`window-focus.ts` sets `html[data-unfocused]`). Smooth loops
  cost about 25% CPU with three running chats, against 4% stepped. `window-focus.test.ts` checks both.

## Sliders

A number with a few useful values and a long tail (Memory's **Messages in full**) is a slider, not a box or a stepper.
`Slider` in slider.tsx; an extension draws it with `ExtensionView` `slider` or a number setting's `slider`.

```
Messages in full ⓘ                 ━━━━●─────────────   4
Default
```

| Part | Style |
|---|---|
| Track | 4 px, `--raised` with `shadow-sunken`, full rounding; 160 px wide, shrinking to 96 in a narrow pane (then it wraps under the name) |
| Fill | `--accent` from the start to the thumb. Never amber, even when a warning shows: the warning says it |
| Thumb | 14 px circle, `bg-panel-solid`, border, `shadow-raised`; grows to 115% under the pointer and while held (`--fast`); the accent focus ring on keyboard focus. Its centre travels inset by its radius, so at either end it stays on the track and never touches the number |
| Number | Beside the track, 10 px after it, body size, tabular figures, a fixed 3 characters wide and right-aligned so the row never jumps |
| Name | The setting's name, with its explanation behind an ⓘ (`More`), a few words that say the trade-off. The number itself has no tooltip |
| Tick | Optional (`mark`): the default's place on the track, a 1 × 10 px `--faint` line through it, under the thumb. Never a label |
| Unit | Optional (`unit`): after the number ("560 px") and in `aria-valuetext`; the number's room grows to the widest value with its unit |
| Reset | Optional: a small `text-sm` `--muted` **Reset** before the slider, only while the value isn't the default. It keeps its room when hidden (`invisible`), fading in and out (`--fast`), so the slider never moves |

- **Stops, not values.** It snaps to stops placed evenly along the track (`steps`), so uneven steps give the useful low
  end room: Messages in full's 2…10 take almost half the track, and 15…100 the rest.
- **Motion.** A stop picked by key or click glides there (`--base`, `--ease`, no bounce); dragged, the thumb follows the
  pointer at once. Reduce Motion makes every change instant.
- **Keys.** ←/↓ and →/↑ move one stop (or `shiftStops` with Shift), Page Down/Up a fifth of them, Home and End the ends. The thumb is the tab stop,
  `role="slider"` with the setting's name as its label and the value as `aria-valuenow`.
- **Back to the default.** A double-click on the track (`onReset`) does what Reset does.
- **Live sliders.** A slider that changes how something on screen looks (Chat width) shows each stop at once while
  dragged, unsaved (`onInput`), and the thing it changes follows the pointer with no easing; a key, click or Reset
  eases there (`--base`, `--ease`). Chat width's column does it with a registered `--column` length that transitions
  except under `[data-column-live]`.
- **Saving.** Nothing is saved while dragging; letting go, a click or a key saves the stop. The thumb and number stay
  where they were put until the saved value comes back, so nothing jumps back.
- **Warnings.** When a value needs the user to know a cost (too few: the agent forgets; too many: every message costs
  more), one short line under the row, `text-sm` `--amber`, rising in like a note. It follows the thumb as it moves,
  before anything is saved, and goes when the value is fine again. It says the cost in plain words and real sizes
  ("about 40% more memory than with 4"), never a token count. Pick where it starts from measured data, and say where
  in the code. No warning in the comfortable middle.

## Waiting on something outside Kothar

A step that waits on the user somewhere else (signing in to an MCP server in the browser) is one notice, in one place,
that steps through its states rather than a pile of lines and buttons that appear and vanish. An extension draws it
as a `notice` view, which is the shared `Callout` (banners.tsx); never one-off styled text.

| State | Looks | Says | Actions |
|---|---|---|---|
| Needs you | `warning` Callout | "Sign in to use it" | One primary button, **Sign in** |
| Starting (asking the server) | `info`, busy (pulsing dots for the dot) | "Opening your browser…" | None |
| Waiting | `info`, busy, live time after the words | "Waiting for your browser…" | **Open again** (a link) and ghost **Cancel** |
| Failed | `error` Callout | Why, in plain words ("Signing in took too long.") | Primary **Try again** |
| Done | No notice: one quiet line in the success colour | "Signed in" | Sign in again and Sign out in the ⋯ menu |

- **One state at a time.** The row in a list says the same in its subtitle and keeps the step's action (Sign in, then
  Cancel) where its switch would be, so the switch never flashes back halfway.
- **Cancel is not a failure.** Cancelling goes straight back to "needs you", with no error.
- **Never an exception message.** A raw error ("TypeError: fetch failed") becomes a sentence ("Couldn't reach
  Notion."); the raw text goes to the log. The Marketplace's failures (its list, an install, an update) all take their
  words from `marketFailure` (market-shared.tsx); only the list keeps the raw reason, under Details.
- **Success is quiet.** No toast, no tool list, no explanation of where the token is kept.
- **Moving between states** rises the new notice in by 4 px over `--base`; with Reduce Motion it just changes.

## A part that didn't load

Settings, the Marketplace, the work-folder dialog, Import, the folders panel, the queue above the message box and the
Notes editor load their code after launch (`late.ts`). If the window's build was replaced while it was open, those
files are gone and the load fails:

- **One quiet retry first.** A failed load is tried again once after 600 ms (`LATE_RETRY_MS`), with nothing shown.
- **Then one error notice, with Try again.** "This part of Kothar didn't load." in plain words, never the exception (it
  goes to the log). **Try again** is the one primary button. It reads "Trying…" while it loads and is never disabled,
  so focus and its tooltip stay. The tooltip says what Try again can't fix: "New build? ⌘R reloads the window".
- **In its own place, or as a small sheet.** A view with a place on screen (the panel's body, the editor, the queue)
  shows a `Callout` (error) there. A dialog has no place until it opens, so it shows as a small sheet like a confirm:
  420 px, lifted, `MOTION.pop`, its title after the red dot, with ghost **Close** and **Try again** focused. Close and
  Esc close the dialog it stands in for, and opening that dialog again starts a fresh load.
- **A fetch ahead of need never shows a failure.** The idle fetch after launch fails silently, and the next open tries
  again.
- Component: `LateFailed` (late-failed.tsx).

A part that **throws as it draws** fails the same way, in its own place, and everything around it keeps working:
"This message couldn't be shown." in a transcript row, "This chat couldn't be shown." for the open chat, and for a
dialog the small sheet above, whose Close and Esc close the dialog. Try again draws it again; another chat starts
afresh. The error goes to the console. Component: `Contained` (contained.tsx).

Around the chat it's the smallest part that broke: "This panel couldn't be shown." for an extension's view wherever it
draws, "These tabs couldn't be shown." for a sidebar's icons, "Your spaces couldn't be shown." for the list (Settings
stays under it), and a whole sidebar only when nothing smaller caught it. These come back by themselves when what they
draw changes (`from`): the extension's next view, another tab, a change to the spaces.

## Marketplace cards

Every Marketplace item, whatever its type (extension, MCP server, theme, skill, and any type added later), is one model
(`MarketItem`, market-item.tsx) drawn by one card (`ItemCard`) in every view. A type differs only in its row of
`ITEM_TYPES`: its name, its fallback glyph, and in one line what it can use. A new type adds a row there, never a card
of its own.

- **Size and padding.** A grid card is as tall as its content (the row's tallest card sets the row), with 14 px on
  every side, in a grid with a 12 px gap that keeps 12 px from the bar above. No fixed height: a fixed height either
  leaves an empty band or slices a line of text through its glyphs.
- **One left edge.** The picture heads a 32 px column of its own; the name, the publisher and the description share
  the column beside it. The name and "by …" each stay on one line and truncate (the name never wraps the column
  narrow).
- **Description.** The first sentence of it, cut by Kothar between words to about two lines (`cardText`), never
  ending on a comma, colon or dash, so "…" never follows punctuation; `line-clamp-2` is only the backstop for very
  narrow cards. The full text is the card's tooltip when cut, and the pane's.
- **Picture.** A theme shows its colours; an extension shows its own icon (its sidebar tab's, once Kothar has run it);
  anything else shows its first letter on a calm 32 px tile, tinted from its name (the same tint every time: a hue
  from the name, mixed 14% into `--raised`). Nothing is ever fetched for it.
- **Label.** One quiet word at the end of the name line, only when it says something unusual: Installed, Update,
  Local, Community, Included, Off. What most items are (Official) goes unsaid.
- **Focus.** The list's own focus never rings the whole grid; it shows on the picked card.
- **Add.** A tab's Add (Add your own server, Add skill) is an action above the list, never a card among the items: a
  dashed, quiet tile with a +, its hint under the label. A tab's offer (such as "3 servers to import from Claude
  Desktop and Claude Code · Import") is its own line under it, wrapping at words; its link opens the Add pane.

### Install asks once, the same way for every type

Installing anything (an extension, a theme, an MCP server, a skill) first shows one short confirmation
(`installConfirm`): **Install {name}?**, then `{Type} · by {publisher}`, then what it asks for as **tags** (below), with
**Install** and **Cancel**. Install has focus, so Enter installs; Esc and Cancel install nothing. An extension adds one line on how it
runs (with your permissions, and that community extensions turn on with it when they're off), because Install turns
it on too, and, only for one with a chat of its own, a last line, **Starts when Kothar restarts.** (`STARTS_LATER`; Turn on…
says it too). An update says how its new version starts: without a restart once the extension isn't busy, or as Kothar
restarts. Release notes in the pane show only the change lines: GitHub's "What's
Changed" and "New Contributors" boilerplate, @handles and pull-request links are dropped (`releaseNotes`). A section's item (an MCP server, a skill) names the action in its pane that installs
it (`install.action`), and the Marketplace asks before sending it, so the question is the same wherever the button is.

### Update asks once too, for one or for all

Update on an item, in the Marketplace or in Settings → Marketplace → Updates, and Update all show the same confirmation
(`updateQuestion`, market-updates.tsx): **Update {name} to {version}?** or **Update {n} items?**, then a list with each
item's versions ("1.0.3 → 1.1.0", never broken across lines), **See changes** and, only when there are any, **Now also asks
for** with the new uses as tags with their dot. Last, in plain words, what stays on and what doesn't. A confirm's `body`
takes a list like this one; keep it to short rows, never a second question.

Settings' Updates is one card: its first row says how things stand ("3 updates available", "Everything is up to date",
"Not checked yet") with when that was checked and **Check now**; then a row per item with **Update**. **Update all**, in the
heading's row, is the one primary button while two or more wait. A row keeps its own progress and failure (**Try again**);
the first row says how it went, once, in place of a toast.

### What it asks for: tags

What an item asks to use (an extension's manifest `uses`, an MCP server's tools and where it runs, a theme's colours) is
always a row of tags, never a sentence or bulleted list: the install confirm, Install from folder, the Turn on… confirm,
the detail pane and Settings → Installed all draw `Tags` (controls.tsx). A tag is 1–3 words in `text-xs`, sentence
case ("Network", "Your chats", "Runs npx"), in a round-ended hairline pill (`--border`, `px-8 py-2`, 6 px apart). Its
words never wrap: the row wraps only between tags. The longer sentence is its tooltip (the usual delay, instant between
neighbours) and never repeats the label; a tag with one is a Tab stop, so the keyboard reads it too. On hover or focus
it brightens from `--muted` to `--text` over a `--wash` fill (`--fast`, `--ease`). Uses that act as the user are amber
with an amber hairline (**Browser** among them: it acts in the user's signed-in Chrome); a use new since the version the user turned on gets a small accent dot before its words, and
"new" for a screen reader. The row is a list named "What {name} asks for". Tags come from the manifest's use ids
(`EXTENSION_USE_TAGS` in core `shared.ts`, with `EXTENSION_USES` as the tooltips), so a maker writes no words for them;
an id this Kothar doesn't know yet reads as its words ("webSearch" → "Web search"), never the raw id. An extension whose
manifest sets `background: true` gets one more tag, last, **Runs in background** (`BACKGROUND_TAG` in `market-item.tsx`),
muted like most uses, its tooltip saying what it means ("Kothar keeps it going while it's on, even with nothing open").
It isn't an API ask, so one with no other uses still says it asks for nothing through the extension API. It gets the
dot when the version turned on before didn't say so.

### The detail pane

Every type's pane is one page (`ItemPage`, market-page.tsx): name, links, state, buttons with Install first, then the rest.
A skill's or MCP server's links and install button are lifted out of what its extension draws (`partsOf`). A server that
needs a key, a sign-in or folders keeps its Add in the form that asks for them, at the same full size (`FormSize`).

It says what the entry is once: its name as the title (the tab already names its kind, so no kind label),
"by Kothar", a plain **View on GitHub ↗** link that opens the repo in a new tab (its address only in the link's hint)
and, when its release has one, **Full changelog ↗** beside it, never the raw address in the notes. Under **What it
asks for**, the uses are tags (below); only those that act as the user (approves requests, sends messages as you,
switches accounts) are amber, the rest muted. The trust warning is one muted line, "Runs with your
permissions. Install only what you trust.", with the rest behind its ⓘ (`More`): reading about an extension needs
nothing of the user, so the pane is never mostly amber. Sections keep the pane's one 14 px rhythm.

- **When it can't be installed yet** (its release couldn't be read, such as while GitHub's hourly limit is used up),
  **Install stays in place, disabled**, with why beside it in one muted line ("Should be available again at 1:37 AM…"): a
  wait isn't something the user must fix, so never amber, and the pane keeps its shape. Once that time has come the line
  says to press Refresh instead: never show a time already past.
- **An MCP server's or skill's pane** says "by …" and nothing about its kind (the tab says it) or "Not installed" (its
  Add box says it).
- **Under the two-pane width (720 px)** the list fills the popup alone; a pick pushes the detail in with a ‹ back
  button naming the list ("‹ Themes", "‹ Results"), as an extension's split view does. Backspace or ⌘↑ goes back, Esc
  still closes the Marketplace.

## Something that moved

When something the user had leaves Kothar (Git, Notes and others went to the Marketplace), they're told once, in
one `info` notice (`moved-out-notice.tsx`): what moved and that nothing of theirs was lost. A primary **Install** for
each, up to two (it asks once, as turning on any community extension does); past two, one **Install all**, which asks
once for all of them, so the notice never grows a row of buttons; and one ghost **Not now**, which is for good. Any of
them can still be installed alone from the Marketplace. Kothar never installs
it on its own. The notice then steps as a wait does: **Installing…** (busy dots), a failure in plain words with
**Try again**, then **Restart** if one of them needs it. It's a `Banner` at the top of the chat pane, which leaves the restart to the restart
banner, and a `Callout` in Settings → Marketplace. While Settings is open the banner steps aside (it stays mounted, so an
install it sent is still followed), so the notice is never shown twice; it's back when Settings closes.

## Suggesting community extensions

Home's first welcome (until the first message) names the idea once for a new user, quietly (`SuggestedLine` in
`chat/suggested-extensions.tsx`): one faint `text-sm` line under the starters, "Community extensions to try: Git ·
Notes · Research", from a list that ships with Kothar (`SUGGESTED_EXTENSIONS`). Each name is a `--muted` text button
(its one-line description in a tooltip) that opens the Marketplace on its entry, where Install asks once and turns it
on. Ones installed already drop out, and the line goes once all are. Showing it sends nothing. While the Marketplace is
off, it isn't shown.

Setup says nothing of them: it asks only for an AI. The **Community extensions** switch is in Settings → Marketplace, and
the Marketplace's own Install asks when it's needed. Someone who dealt with them in setup while it had the switch (up to
0.6.3; `setup.extensions` in settings.json) still isn't shown the line.

## A reply's Copy and ⋯

A reply gets one row of Copy, ⋯ and extensions' buttons, at its foot, after whatever ends it: its last text, an error,
Interrupted, a card or its folded steps (`liveFacts(chat).replyTails` in `chat/row-facts.ts`, `ReplyEnd` in
`chat/transcript-items.tsx`). A reply is everything between two of the user's messages or reports, as Delete reads it.
Copy takes the whole reply's text, each text in order with a blank line between and no tool output, read as it's
pressed; the ⋯ acts on the whole reply. A code block keeps its own Copy, and quoting a part goes by selecting it.
While the reply runs it has no row; the row comes once, when the turn ends, at the bottom, so nothing above it moves.

- **It takes no room of its own.** The row floats (`absolute`, at the foot of the reply's end, 2 px under its last row)
  over the room every reply's end keeps anyway (the turn's rhythm, below), so hidden it leaves no band, and showing it
  moves nothing. That room is inside the row's box, not a margin under it: a row skipping drawing off screen
  (`content-visibility`, `ROW_SKIPS`) clips whatever hangs outside it, so a row hung below would be neither seen nor
  clickable.
- **It shows while any row of the reply is hovered** (styles.css, `.reply-bar`; the transcript marks the hovered reply's
  bar, `turnHover`, since a `:hover ~` rule restyles every later row), not only the row it's in, and on
  keyboard focus like any message's (`COPY_REVEAL`); always on touch screens, where its buttons sit 44 px apart
  ([Touch](#touch)). A text the reply goes on after keeps only
  its marks, such as a bookmark set on it before.
- **Copied says so below the button** (`CopyButton`'s `side="bottom"`), never over the reply's words.

### The transcript and the keyboard

The transcript is one Tab stop, so a long chat never stands between the header and the message box
(`tabPastFeed` in `chat/feed.ts`, on the chat pane).

- **Tab in lands on one message:** the one focus was last on while it's still in view, else the lowest one in view,
  else the newest. Shift+Tab from the box lands the same way (after a waiting card, which comes first).
- **From there Tab walks only that message's part:** its own buttons, then the step rows and cards under it up to the
  next message, then leaves for the box (Shift+Tab: back through them, the message, then the header).
- **↑↓ move between messages, Home and End to the first and newest** (`moveInFeed`); each message is an `article`
  with its place in the `feed`, and the focus ring is the usual one.
- **The ↓ button never sits on text.** While it shows, the transcript fades out over its lane (`JUMP_LANE_PX`, the
  button and its 12 px above the box, then a 20 px fade), with a mask rather than a painted gradient so every theme,
  Glass included, gets it; `scroll-padding-bottom` keeps a message a key brings into view above it. The fade grows in
  with the button (`--base`) and goes with it.

### Turn rhythm

A transcript reads as finished when its turns are evenly spaced: the space says where one ends.

| Between | Space |
|---|---|
| Rows of one turn (the message, its steps, texts, cards, an error) | 10 (the feed's gap) |
| The end of a reply and the next message or report | 36: the reply's end keeps 26 inside its own box (`--reply-end-room` on `ReplyEnd`, growing with the text size), plus the gap; the message drops its own 14 there |

Every finished reply ends its turn this way, one with no words too (only steps or an error), so the gap never depends on
whether a row of buttons is there. The reply's Copy and ⋯ sit inside that 36.

- **Thinking stays.** A turn's thinking is a quiet row, "Thinking…" while it arrives (with the Working… shimmer, and its
  newest bold heading or finished sentence beside it in `--faint`, cut to one line: `latestThought`) and **Thought for
  12s** once it's over (timed from when the window saw it arrive; "Thought" for one it didn't see, or under a second). It stays in place when the turn
  ends, folded, and opens again like any row: dropping it moved the whole reply up by its height as the turn ended.
  Thinking isn't logged, so a reloaded chat has none.
- **Folded steps say what happened.** A turn's folded steps read as plain words, not a count: **Edited 2 files, ran 1
  command** (`stepSummary`, `step-summary.ts`). Calls are grouped by what they did (the engine's tool kind; Kothar's own
  tools by what they're for: a subagent, the browser, memory) and the two most telling groups are named, edits first,
  then commands, subagents, searches, reads, pages, the browser, memory and other tools; the rest go unsaid, since "3
  more steps" tells nobody anything and one click lists them. Edits and reads count files, not calls. Failed and denied calls stay out of the words, since the counts
  beside them say so (**Read 1 file · 1 failed**). Thinking alone is **Thought**. The words are the row's secondary
  text: on a narrow window they're cut (the whole in a `Hint`) before the failed and denied counts lose room.
- **A stop says whose it was.** The user's own Stop ends the reply with **You stopped this** (the log entry's `byUser`).
  A quit, an agent's `stop_chat` and logs from before Kothar noted it share the saved word "Interrupted", which code
  matches, and read **Interrupted**.
- **A failed step is loud only when the turn ended on it.** A failing command is a normal part of the work, so one the
  agent got past is a quiet **1 failed** in the row's own colour, and a lone one's **Failed** is `--muted`; opened, the
  list still marks it in red. When an error ends the turn, the steps since the agent's last words count their failures
  in red and stay pinned under the fold (`liveFacts(chat).stuck`). Denied and blocked steps are always pinned. While
  the turn runs a failure is quiet too: a card pinned meanwhile would go as the turn went on, and move the reply.
- **Starting a subagent is a step.** A lone **Started subagent** row is a quiet step row like those in an opened
  turn (no fill, the hover wash shows its edge), not a card: its report arrives later as the lifted card, and a filled
  bar between the two read as a third kind of thing. Other lone calls keep their card.
- **A step reads in plain words.** An engine's own tool says what it did, by its kind (`stepLabel`, `tool-labels.ts`):
  **Ran**, **Searched for**, **Read**, **Edited**, **Opened page**, **Searched the web for**, with the command, query or
  path beside it in mono. Opened, the row names the engine's real tool first (`Bash`). A kind these don't fit, and an
  MCP server's tool, keep their own name.
- **A step's label says only what really happened.** Labels, Kothar's own tools' too (`toolLabel`), are in the past
  tense only once the call is done (**Started process web**). Running, waiting for a
  yes, failed, denied or stopped, it leads with the plain verb (**Start process web**), so a red **Failed** never sits
  beside "Started". A failed call's detail is the error's first line in place of its arguments (open, the row still
  has them). A label or tool name never wraps: too long, it ends in "…" once the detail beside it has given way, and
  stops at 70% of the row while a detail shares it, or at 45% when that detail is why the call failed (the reason
  is what the user needs there); a short one is never cut.
- **An approval is asked once.** While a step's card is right under it, the step's own row doesn't show: the card has the
  command, why it asks, Details, and the answer. The row comes with the answer, wearing its verdict. A step that carries
  what the card doesn't (an edit's diff, a picture, an app) keeps its row.
- **No pill for what Allow all let through.** A step's verdict pill (Approved, Allowed automatically, Denied, Blocked) is left off
  a call Kothar allowed without asking in a chat set to Allow all, where every call is: the header already says Allow
  all. Denied, blocked and hand-approved calls keep theirs, as do auto-allowed ones under any other profile.
- **Denied is the user's no; Blocked is Kothar's.** A call refused without asking says **Blocked**, in grey: nobody
  pressed Deny. An edit outside the space's folders also says why under its row, for the user and not in the agent's
  words, with **Add folder…**, which only opens the folders panel (`OutsideLine`, chat/permission.tsx).
- **The fold arrow sits on the letters.** A step row's `›` is centred on its text's lowercase, not its box: `Row` moves
  the `Chevron` down 1.5 px (`--chevron-y`), and 3 px when the row is led by a mono name, since IBM Plex Mono draws
  lower in its box than Archivo. Measured from pixels at 4×; within about half a pixel on quiet and card rows.
- **A running turn says how long, at its foot.** Under everything the turn has drawn, one quiet `text-sm` row:
  **Working… 12s** (the composer's sweep on the word, the time `--faint` and tabular), `1:05` past a minute and
  `1:02:05` past an hour (`workingTime`, as a clock reads, like T3 Code's), counted from the message that started the
  turn; **Stopping…** while it stops. It stays from start to end, so nothing at the reply's foot comes and goes as text
  and steps take turns (the working dots did, and the reply jumped). It's one line tall, `--working-row` (16 px at the
  default text size, growing with it so the words never spill): with the feed's 10 px gap it's the room a finished
  reply keeps at its end (`--reply-end-room`, 26 px by default), so the turn ending moves nothing at any text size. Cut off from Kothar it keeps its room
  empty. The time is a `LiveTime`, so it never draws the transcript again.
- **A space whose subagents still work says so.** Its own turn is over, so no Working…, shimmer or Stop: where that row
  was, one quiet `text-sm` line in `--muted`, **Waiting for 1 subagent ›** (`WaitingRow`). It takes the last line of the
  room the finished reply keeps at its end, so it comes and goes without moving anything; the reply's Copy and ⋯ sit at
  that line's right meanwhile. It opens the subagent, or with several the sidebar, which lists them.
- **A running step says how long.** A tool call still running shows its time at the row's end (`12s`, `--muted`,
  tabular, a `LiveTime` counting from its log entry), and its name carries the Working… shimmer. No dots: the time
  says it's alive and how long it's been. Its open body, with no output yet, keeps the dots.
- **An edit shows what it changed.** A step that edits or writes a file carries its diff under the row, open or folded
  (`EditDiffs`, `chat/edit-diff.tsx`), and `+3 −2` at the row's end, in the changes line's style (mono `text-xs`,
  tabular, green and red, a zero left out). The diff is a code block's sunken well (`--panel`, hairline,
  `shadow-sunken`, `rounded-lg`) in mono `text-xs` at 1.5: removed lines tinted `red/10` with `−`, added `green/10` with
  `+`, kept ones `--muted`; the words that changed within a line are marked a shade stronger, and the syntax colours are
  the code blocks' (plain until they load). Line numbers in `--faint`, one column (the new file's, a removed line's
  old), only when the engine gave them; hunks apart get a quiet `⋯` between. It's lighter than the Changes review
  (`DiffView`): no comments, no line links, no unchanged-line folds, and the one file's name isn't repeated over it (the
  row says it); a step that changed several names each, with its counts. Past 8 lines it shows its first 8, fading
  into the well, over a full-width **Show all N lines** (`text-sm`, `--muted`, the ink wash on hover), and **Show
  less**; a diff only two lines over shows whole. Opened, it draws at most 400 lines and counts the rest ("4,600 more
  lines not shown"), so a huge write never slows the chat. Lines never wrap: a long one scrolls sideways inside the
  well, never the page. A failed, denied or stopped edit changed nothing, so it shows no diff; one waiting for a yes
  shows what it would change.
- **A review reads as one page.** In a review's file section (a section holding a `DiffView`) the diff grows to its
  full length and the popup scrolls, as a pull request review does: no 480 px box of its own, so no scroll inside a
  scroll. The file's header row sticks to the top while its diff passes under it, on the popup's own colour
  (`--elevated`, solid over Glass's backdrop as every sticky heading is), and a row moved to with the keys stays 40 px
  clear of it. Diffs in the chat keep their box. However long, a diff stays cheap: its rows sit in blocks of 200 that
  the browser skips while off screen (`content-visibility: auto`, sized from their rows, then by the height they last
  had), so scrolling and Show more cost about the same at line 10,000 as at line 100.
- **A retry says it once.** A turn continued after the connection dropped (Reconnect) that starts its reply over with
  the same words draws them once: the repeat leaves no row and no gap, and Copy takes the words once
  (`liveFacts(chat).repeats`).

## Changes line

Every reply that changed something gets one quiet line under it (`chat/changes-line.tsx`, from the turn's
`turn.changes` entry): what changed, counted by kind in the order it came, files first ("3 files · 1 note · 1 rule
changed"), then the turn's lines added and removed (`+42 −7`, mono, tabular, green and red), then the `Chevron`. It
stays in view when the turn's steps fold, and agents never see it. The docs call it the changes line; the UI never
names it.

- **Resting:** no box. A 14 px icon (`diff`), `text-sm` in `--muted`. **Hover:** the `bg-raised/50` wash, and the text
  goes to `--text`. One button: Enter or Space opens it, with the standard focus outline.
- **Opened:** a fold below (the panel surface, a hairline, `shadow-raised`), the height with `SPRING.base` and the
  content fading in over 120 ms. Rows are grouped by kind with one hairline between groups and no headings: the icon
  says the kind (`file`, `note`, `layers` for artifacts, `brain` for rules, `sparkle` for skills, `pencil` otherwise).
  One `HoverGlide` per group. ↑/↓ move between rows, Esc folds and puts focus back on the line.
- **Rows:** a file is its name in mono, its folder faint, "· new" or "· deleted", and its counts on the right ("changed"
  when there are none: binary, over 1 MB, or not readable just now). A file whose lines couldn't be counted leaves the
  line itself without a total, which would be too low. A row opens its diff in place with the shared `DiffView` (20
  lines, then more), showing the file before the reply against how it was when the reply ended, with **Open file** above.
  An extension's row says its label, then its kind and detail faint ("Note · new"), and opens where it lives. A row with
  a live view (a rule and its **Undo**) is drawn by its extension, bare.
- **Just one change:** the line says it whole, with no count ("Edited pager.ts +3 −2", "New note: Trip ideas"), and
  opens straight to it; a lone rule is its own row on the line, Undo in reach.
- **Extension off or gone:** the row still shows what was saved, faint and not clickable, with "Notes is off" (or "isn't
  installed") inline and what fixes it in a `Hint`.
- What's open (the list, each diff) is kept per chat until reload. Reduce Motion: it opens and closes at once.

**An extension's cards** (an artifact an agent made, `NoteCard` in `chat/transcript-items.tsx`) follow the same rule
when their extension is off or gone: the card stays, quieter (70% opacity), with no click and none of its buttons, its
line saying "Artifacts is off" or "Artifacts isn't installed". A gone one gets one labelled button, **Install…**, which
opens the Marketplace on that extension. Nothing on it can fail with a raw error. Until the core has listed the
extensions, a card draws as usual, so none flashes as gone while the app loads.

## Custom pages

An extension's page (an html view with `theme`) is part of the app, so it gets the app's look for free rather than
copying it by hand. Extension design has three layers, and this is the third:

1. **Ready-made views** Kothar draws (rows, buttons, switches, tabs, icons): the extension only says what goes where.
2. **Options** on them (variants, sizes, icons, its own SVG icons).
3. **A page of its own**, for anything else. With `theme` it gets:
   - **The tokens**, as `--k-*` custom properties: the palette, `--sans` (as `--k-font`) and `--mono`, the type
     sizes, radii, shadows, motion and control height, read from the app's root (`pageTokens`). They go into the page
     as it's made and are posted to it whenever the root's style changes (theme, scheme, font, size), so the page
     follows without reloading. Spacing (`--k-space-1`…`6`: 4–24 px) is fixed; the weights (`--k-weight-*`) are
     worked out from the user's weight (`--k-weight`) as the app's are. Both are in kit-css.ts.
   - **Base styles** that draw plain HTML as the app does (text, headings as in `.markdown`, links, `<button>` as the
     default `Button`, fields, tables, code, focus rings, scrollbars), and **pieces** matching the app's components:
     `k-primary` / `k-ghost` / `k-danger` / `k-small` / `k-icon-button` buttons, `k-switch`, `k-card` (`GROUP`),
     `k-row`, `k-badge`, `k-meter` (`Meter`), `k-empty`, `k-label` (`label-k`) and `k-icon` (the same paths as `Icon`, from icon-paths.ts).
     A React page imports them from `'kothar'`.
   - **The fonts**, Latin Archivo and IBM Plex Mono written into the kit's script as `data:` URLs, so the sandbox
     loads nothing.

The page's own CSS always wins: the kit sits in the `kothar` cascade layer (declared between Tailwind's `base` and
`components`) inside `:where()`. Tuning goes through the page's own CSS or the variables, never by restyling the app
outside the frame. A component here that changes look changes its `k-*` class in kit-css.ts in the same PR.

## Width

The app is checked at window widths **1400, 900, 650 and 450 px**, in dark and light. Nothing may scroll sideways:
mono capitals are wider than Archivo, so anything new in `label-k` needs checking at 450 px.

## When to use a tooltip

A tooltip is for what can't be said on screen. Every tooltip is a `Hint` (controls.tsx), never a native `title=`, so
all of them look and time the same and switch as the pointer moves from one control to the next.

A tooltip is **short and late**. It says a few words (about 8 at most: a name, a shortcut, a reason), never a
paragraph, and never repeats what's already on screen. The first one waits 600 ms (`HINT_DELAY_MS`), so moving the
pointer across the screen shows nothing; once one shows, its neighbours open at once and glide. Focus opens one only
when the user moved it there (Tab, the arrows): focus a view moves by itself, such as a sidebar putting it on its
first tab as it opens, shows no tooltip. A card or row that
opens something gets no tooltip: what it is and what it does are on it, and the details are where it opens.

A tooltip is at most 280 px wide. Its words wrap whole; only a path, URL or other word too long for the box breaks.

Give a control a tooltip only for one of these:

- **No visible label:** an icon-only control gets its name, plus its shortcut if it has one. A text control whose
  only tooltip is its shortcut (New space, Settings, and the launchers and tabs in a sidebar set to **List**) keeps
  it. Sidebar rows never print their keys as text; the keys (as remapped) are the row's whole tooltip, on hover or
  keyboard focus. It opens under the row's end, inside the sidebar: to the row's right it covered the chat header's
  title beside the top rows.
- **Sidebar navigation** is one component for both sidebars (`sidebar-nav.tsx`): **List** rows (icon and name, keys
  in hints) or the **Icons** row (names and keys in hints), as Settings → Appearance picks per side. A tab bar with one
  tab is hidden (`useTabBarShown`), so a lone tab's view fills the sidebar under its own heading.
- **Text cut off:** truncated or line-clamped text gets its full value, with `Hint whenCut`, so the tooltip shows only
  while the text really is cut.
- **Disabled with no visible reason:** the reason. If the reason is already beside it (a switch, a line of status),
  no tooltip.
- **A consequence that isn't obvious and doesn't fit inline,** such as Merge vs Squash vs Keep, or a status pill whose
  effect matters (Not found: agents don't get it). This is rare: be ready to say why for each.

Never give one to:

- a control whose tooltip repeats its visible label or `aria-label` (Close, Cancel, Save, Skip, List, Grid)
- a card or clickable row: its title and status are on it, and the rest is in what it opens
- anything that needs more than a short sentence: put it inline, in what the control opens, or in the wiki
- plain text, headings, static labels, rows and values that aren't controls
- anything that explains what's already said next to it

Labels, values, errors, warnings, status and empty states stay inline. An explanation the user needs goes inline as a
short muted line: a Settings row's or section's `hint` draws under its name or title, a form field's under the field.
An extension's own `hint` fields render as tooltips and follow the same rules: a few words
(`extensions/short-hints.test.ts` holds them to 10), and the renderer drops any that only repeat the control's own label
or text, so a labelled button, switch, badge or menu item never echoes its name on hover; an icon-only button keeps its
name. A switch beside a row's or section's name shows only a hint of its own. A form field's `hint` is the exception:
it's a line under the field. **⌘Enter sends a multi-line box.** In any multi-line box (an extension form's, the
diff's comment box) Enter adds a line and ⌘Enter (Ctrl+Enter off a Mac) submits, as Enter does in a one-line field;
the field's hint names the key ("⌘Enter commits what's staged"), since a box's keys aren't otherwise shown. A summary card's hint sits on its title alone, for a name the title shortens (a subagent's
whole name), never over the card. What a hint used to explain at length goes on screen as a short muted line instead:
Learned's first line, Memory's group headings, the Git pop-out's branch line and what to do with a
subagent's work, the import screen's group lines.

**A tooltip never covers what's typed.** Attach, at the left end of the composer's row, opens its tooltip to its left,
outside the box: above it, the tooltip hid the placeholder and the first words of a message.

**Esc goes through a tooltip.** A tooltip shown by keyboard focus never takes the Esc meant for the popup, menu or
dialog under it: `Hint` closes and the popup gets the key. Never stop an Esc in a tooltip's own handlers.

**The ⓘ travels with the last word.** Text that ends in an ⓘ (`More`) renders through `WithMore` (settings/rows.tsx):
the last word and the ⓘ share one `whitespace-nowrap` span, so on a narrow page the ⓘ wraps with that word and never
sits alone on a line. A word joiner alone doesn't hold in Chrome. The ⓘ's box is one line tall and top-aligned, so a
row with one is exactly as tall as a row without. Never place a bare `<More>` after text by hand.

## Effects

Avoid `useEffect` and `useLayoutEffect`. An effect runs after the render it follows, so state it sets costs a second
render, and work it starts lags the event that caused it. Instead:

- **A value that follows from props or state:** compute it during render (`useMemo` only if it's measurably slow).
- **Work caused by something the user did:** do it in that event's handler.
- **State that should start over when something changes:** give the component a `key`.
- **A DOM node to measure, focus or observe:** a ref callback, which runs when the node mounts and cleans up when it
  goes.
- **A subscription** (the store, the socket, `matchMedia`, window size): `useSyncExternalStore`.

Lint (`npm run lint`) rejects importing either hook in `packages/ui/src`. The effects written before the rule are
listed in `.oxlintrc.json`, with their counts in `effects-baseline.test.ts`, so no listed file can gain one;
`EFFECTS-AUDIT.md` ranks which to remove first. When none of the above fits, such as syncing with a third-party widget,
put `// oxlint-disable-next-line no-restricted-imports -- <why nothing else works>` above the import, add the file's
count to `effects-baseline.test.ts`, and say why in the PR.
