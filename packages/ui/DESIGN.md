# App design system

The look of the desktop app (`packages/ui`). It's the website's **specimen** look (`website/DESIGN.md`) carried into
a dense working tool: ink and paper, the field blue as the accent, Archivo and IBM Plex Mono, near-square corners,
hairlines rather than soft shadows, mono capital labels, and short ease-out motion.

This file holds the taste, the principles and the tokens. How views are laid out and behave (popups, rows, folds,
toolbars, empty states) is in [PATTERNS.md](PATTERNS.md), which ends with the checklist every UI PR runs. Every token
below names the CSS variable and the file it lives in. If you change one, change the other in the same PR.

## Taste

Kothar should feel calm, quick and obvious, for someone who has never written code and for someone who lives in the
terminal. These are the references we design toward. The design research of 2026-12-04 ("Design philosophy research for
Kothar") checked them; its sources are linked where a rule leans on one.

| Reference | What we take | How sure |
|---|---|---|
| **Apple** (macOS, the [HIG](https://developer.apple.com/design/human-interface-guidelines/designing-for-macos)) | One obvious thing per view; most-used controls first, the rest behind one labelled disclosure ([disclosure controls](https://developer.apple.com/design/human-interface-guidelines/disclosure-controls)). macOS text styles, 13 pt body ([typography](https://developer.apple.com/design/human-interface-guidelines/typography)). Technical detail hidden until asked for ([file management](https://developer.apple.com/design/human-interface-guidelines/file-management)). Springs with no bounce ([WWDC23](https://developer.apple.com/videos/play/wwdc2023/10158/)). | Sourced |
| **Raycast and Spotlight** | Keyboard first. Actions searchable by name in one flat list ([action panel](https://manual.raycast.com/action-panel)). The way to them stays visible, with their keys: Raycast found new users missed its hidden action button and moved to an action bar that shows shortcuts ([a fresh look and feel](https://www.raycast.com/blog/a-fresh-look-and-feel)). No open or close animation on what opens many times a day. | Sourced, except timings |
| **Linear, Things 3** (calm, dense tools) | Navigation and chrome lighter than the content ([Linear](https://linear.app/now/behind-the-latest-design-refresh)). Bold, icons and colour used sparingly; white space makes it calm ([Things 3](https://www.macstories.net/reviews/things-3-beauty-and-delight-in-a-task-manager/)). | Sourced |
| **Hermès's website** | Suave, stoic, calm: lots of space, few elements per screen, quiet type, slow-enough motion. | Our taste; the research found no measured values, so none are claimed |
| **Kothar's landing page** (the specimen look, `website/DESIGN.md`) | Ink and paper, the field blue, Archivo and Plex Mono, hairlines, mono capital kickers. Every visual earns its place. | Our own style |

Spacing, motion timings and the Hermès and specimen rules are **our choices**, written down as such below, not
measurements of anyone else's app. Where references pull apart, the order is: the user's task first (Apple), then
speed (Raycast), then calm (Hermès, Linear, Things), then the specimen look, which decides how things look once the
others have decided what's there.

## Principles

1. **One primary action shows.** It's the only filled button in the view. Secondary actions go in the view's
   **Actions** list (⌘K): searchable by name, each with its key. The button that opens it stays visible, labelled
   with ⌘K, so nobody has to know it's there ([PATTERNS.md](PATTERNS.md#actions)).
2. **Most-used first, the rest one step away.** Show the controls people use most; defer rare ones. At most **two
   levels** of disclosure, and at most **one labelled disclosure per view** ("More options", "Advanced"). The way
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

## Colour

The palette is the only source of colour: components use the token utilities (`bg-panel`, `text-muted`,
`border-border`…), never hex values. Marketplace themes replace the same 13 tokens, so everything here works with
them too.

Default theme (`THEMES.default` in `themes.tsx`):

| Token | Dark (ink) | Light (paper) | Use |
|---|---|---|---|
| `--bg` | `#0e1016` (site `--ink`) | `#f4f3ee` | The chat pane and inputs |
| `--panel` | `#13161d` | `#ebeae3` (≈ site `--paper`) | Sidebar, side panel, cards, dialogs, menus |
| `--raised` | `#1b1e26` | `#e2e0d8` (site `--chip`) | User messages, inline code, the open chat's row, buttons |
| `--hover` | `#232731` | `#d9d7ce` | Hover on raised things |
| `--border` | `#2c2f38` (Wiki dark hairline) | `#cfcdc4` (Wiki light hairline) | Every hairline |
| `--text` | `#edece6` (site `--paper`) | `#0e1016` (site `--ink`) | Text |
| `--muted` | `#a9a8a2` (site `--on-ink-muted`) | `#4a4f5c` (site `--ink-muted`) | Secondary text, section kickers |
| `--faint` | `#85847e` | `#5e626c` | Placeholders, hints, group labels |
| `--accent` | `#8a9dc4` (site `--field`) | `#2563d9` (site `--blue`) | Primary buttons, focus, links, switches, the open tab and chat |
| `--on-accent` | `#0e1016` | `#ffffff` | Text on the accent |
| `--green` | `#73b07f` | `#3f7a4a` (site `--green`) | Done |
| `--amber` | `#d9a24a` | `#9a6400` (site `--amber`) | Needs you: approvals, questions, warnings |
| `--red` | `#e2685f` | `#b3362f` | Errors, Deny, Stop |

- In the dark the accent is the website's field blue with ink text on it, as on the site's hero. In the light it is
  the site's `--blue`, as in the Wiki, because the field is too light to read as text on paper.
- Glass keeps its backdrops and tints and takes the same accent.
- `themes.test.tsx` checks contrast (text 4.5:1 on every surface, muted and faint 4.5:1 in light, labels 3:1 on the
  accent) and that the accent stays far from amber. Run it after any change.

## Typography

Hierarchy comes from **colour and weight first, then space, and size last**. A view that needs more emphasis gets a
heavier weight or more room, not a new size. Values marked *ours* are our taste, not measurements of another app.

### Fonts

| Role | Font | Variable | Where it comes from |
|---|---|---|---|
| Everything | **Archivo** (variable weight and width) | `--sans` (styles.css), `font-sans` | `@fontsource-variable/archivo/wdth.css` |
| Code, paths, ids, keys, and the `label-k` kicker | **IBM Plex Mono** 400, 500, 600 | `--mono`, `font-mono` | `@fontsource/ibm-plex-mono` |

Both are SIL OFL 1.1, npm packages imported at the top of `styles.css`. Vite bundles the `.woff2` files, so the app
serves them itself. Never add a font CDN. Settings → Appearance can swap the sans font, its size (`--text-scale`) and
its weight (`--weight`), so every size and weight below is a token, never a raw `px` or `700`.

### Type scale

The sizes follow macOS text styles ([HIG typography](https://developer.apple.com/design/human-interface-guidelines/typography),
which gives Body 13/16, Callout 12/15, Subheadline 11/14, Footnote 10/13, Title 3 15/20, Title 2 17/22). The
whitespace and typography research of 2026-12-04 (the Kothar artifact "Research: For a calm, minimal macOS desktop app
UI…", run mx8l6qcl) confirms these from that page, its strongest source: body is 13 pt on a 16 pt line, Headline is
13 pt **Bold**, the default size is 13 and the **minimum is 10**, tracking at 13 pt is −0.08 pt (−6/1000 em), and macOS
has **no Dynamic Type**, so each style's size is fixed (our Appearance size setting is the only scaling). Each size has
one job:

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
  and titles −0.005em. Never track lowercase text. *Ours.* Apple's SF Pro table differs (−0.08 pt at 13, 0 at 12,
  +6/1000 em at 11, per the research above); that table is for SF Pro, whose spacing the system adjusts per size, so it
  isn't copied onto Archivo.

### Weight

| Weight | Token | Use |
|---|---|---|
| 400 | `font-normal` | Body, rows, values |
| 500 | `font-medium` | A row's name when its subtitle sits under it; buttons (`BUTTON_FACE`) |
| 600 | `font-semibold` | Section and detail headings (`heading`), `label-k`, Markdown h3–h4 |
| 700 | `font-bold` | Titles, Markdown h1–h2, `**bold**` in text |
| 800 | `font-extrabold` (`display`) | Only `display` titles: one line, under about 40 characters, in capitals |

- **The heaviest weight in content is 700.** 800 is for a short `display` title in dialog and page chrome, never for
  text an agent or user wrote: a heading that can run to three lines at 800 is a wall (see the
  [worked example](#worked-example-a-report-in-a-narrow-pane)).
- Weights are relative to `--weight` (`--weight-medium` = weight + 100 …), so a user's heavier body keeps its
  hierarchy. Two steps apart at least for a heading over its text (400 → 600).

### Colour for hierarchy

`text-text` for what the user reads or acts on, `text-muted` for secondary text and kickers, `text-faint` for hints,
placeholders and meta. A subtitle is one size smaller **or** one colour quieter, not both and a lighter weight too.

### Measure

- Reading text (messages, documents, notes) is **60–75 characters per line** at most
  ([Bringhurst](https://en.wikipedia.org/wiki/The_Elements_of_Typographic_Style), 45–75 for body text): `max-w-[68ch]`
  in a wide pane, left-aligned with the pane's padding. The chat's column (`--column`, a user setting) is the exception.
- A Settings hint or row subtitle stays one line (about 90 characters, [PATTERNS.md](PATTERNS.md#settings-rows)).

### Mono

Mono is for things a person might copy or type exactly: **code, paths, commands, ids, branch names, keys**, plus the
`label-k` kicker (the specimen look's one mono label). Never for UI values or labels: versions ("v2"), counts, dates,
sizes, model names and buttons are Archivo.

### Numbers

Any number that updates in place or lines up in a column uses `tabular-nums`: counts, ≈tokens, elapsed times, sizes,
percentages, table columns of figures. (12 places today; every count badge and timer needs it.)

### Wrap or cut

- **Names never cut.** A space, chat, artifact, note, extension or branch title wraps (`break-words`, `text-wrap:
  pretty`). If a name is too long to wrap well, the fix is a shorter name ([Paths, ids and raw text](PATTERNS.md#paths-ids-and-raw-text)),
  not an ellipsis.
- **Cut only what isn't a name:** a path (`PathLabel`, cut from the left so the file name stays), an id, a one-line
  preview of longer content (a message snippet in search). Each cut gets `Hint whenCut`. `line-clamp-2/3` only for
  previews.
- Today's 88 `truncate` uses are audited one by one when their files are touched.

### Never a collapsed column

"Names wrap, never cut" means **wrapping at word boundaries within a sane width**. It never means a column one
syllable wide. Apple's layout guidance says a row grows a line rather than crop its text (HIG
[Layout](https://developer.apple.com/design/human-interface-guidelines/layout), via the research above); it doesn't say
the row's name gives up its width to the text beside it.

- **UI text never breaks mid-word.** Names, titles, labels, messages and errors use `wrap-break-word`
  (`overflow-wrap: break-word`): it breaks only a single token too long for the whole line. Never `wrap-anywhere`,
  `[overflow-wrap:anywhere]`, `break-all` or `word-break: break-all` on them. Those are for mono content only: code,
  diffs, paths, ids, URLs.
- **A title keeps a minimum width.** In a row, the name is the item that keeps its room: `min-w-[min(16ch,100%)]`
  (never `min-w-0` alone on a name beside other text), and it takes the width it needs before anything secondary.
- **Secondary text gives way first.** A preview, subtitle, path or meta line beside a name is
  `min-w-0 flex-1 basis-0 truncate`. Basis 0 means it gets only the room left after the name, so it is cut off,
  drops to its own line (`basis-full` in a `flex-wrap` row) or disappears, before the name loses a single character
  of width.
- **Check:** `scripts/check-squeeze.mjs` renders the main views with very long names at 1280, 900 and 650 px and fails
  on any word split across lines, any text under about 6 characters wide that runs past 2 lines, and any wrapped
  name squeezed beside a wider cut-off sibling.

**Example** (the maintainer's screenshot, 2026-12-04): a folded research report in the chat. The name, *"Research:
Design philosophy research for Kothar, a macOS desktop app for driving coding…"*, had `min-w-0` with
`overflow-wrap: anywhere`; the grey one-line preview beside it had `min-w-0 truncate` and a first line hundreds of
characters long. Flexbox shrinks items in proportion to their natural width, so the long preview kept about 830 px
and the name got about 50 px: "Res / earc / h: / Desi / gn …", one row as tall as the screen.

![A report row whose name is squeezed into a one-syllable column beside a wide grey preview](design/squeezed-report-row.png)

The fix: the name gets `min-w-[min(16ch,100%)] wrap-break-word`, and the preview gets `flex-1 basis-0`. Now the name wraps
between words over the full row, and the preview shows in whatever room is left.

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
| List item | body | 400 | 4 between items; 20 indent |
| Inline code | 0.88em mono | 400 | |
| Code block | 12 (`text-sm`) mono, 1.5 | 400 | padding 8 / 12 |

- Headings use `text-wrap: balance`, 1.25 line height, no extra width (`font-stretch` 100%).
- A narrow pane (under 480 px) changes no size: it keeps the padding in [Whitespace](#whitespace) and lets lines
  wrap. Headings are already small enough that a long one takes two or three lines, not fifteen.
- The agent writes the document; Kothar decides its look. Nothing in an artifact's Markdown can raise a heading's
  size or weight.

### Elements today

| Element | Style | Where |
|---|---|---|
| Label (kicker) | `label-k`: 11 px mono capitals, 600, +0.06em | sidebar group labels (`NAV_LABEL`), panel tabs, Settings section headings, Markdown table heads |
| Dialog and page titles | `display`: Archivo 800, 112% wide, capitals; 16 px in dialogs, 18 px on Settings pages | Get started, Marketplace, New space, the work folder, extension setup, Settings pages |
| Main buttons | `BUTTON_FACE`: body text in sentence case, 500, with the key-like `press` | `Button` with `size="normal"`, any variant but ghost |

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

A 4 px grid, with 2 and 6 allowed only inside a control. *Ours,* built from what the code already uses most (counts
from `packages/ui/src`, 2026-12-04):

| Step | Use | Uses today |
|---|---|---|
| 2 | Inside a control: icon to tight label, badge padding | 113 |
| 4 | Icon to label; between a name and its subtitle; list items | 195 |
| 6 | Inside a control only: a button's or row's vertical padding | 190 |
| 8 | Between controls in a row; a row's side padding; between a heading and what it heads | 316 |
| 12 | Between groups inside a section; a pane's padding when it is narrow | 110 |
| 16 | A pane's padding (popup, dock, side panel, card); between items in a calm list | 49 |
| 20 | **Between sections** | 11 |
| 32 | Around a page title; a document's top margin in a wide pane | 2 |
| 48 | An empty state's breathing room | 0 |

- **Sources:** Apple's macOS guidance gives no pixel spacing scale; it asks for comfortable density and margins from
  the system's layout guides (HIG [Layout](https://developer.apple.com/design/human-interface-guidelines/layout),
  [Designing for macOS](https://developer.apple.com/design/human-interface-guidelines/designing-for-macos)). The Linear
  values often quoted (a 4 px base, 8 px between form rows, 16 px between cards, 96–120 px between page sections) come
  **only from third-party write-ups** that disagree with each other on the step count; Linear publishes no spacing
  tokens of its own. The research above found no measured values for Raycast or Things 3. So the scale here is *ours*;
  the 4 px base is the one point every source agrees on.
- Off the scale today: 1, 3, 5, 7, 10 (68 uses), 13, 14 (30), 15, 18, 24, 26. Round them in any PR that touches
  them: 10 → 8 or 12, 14 → 12 or 16, 18 and 24 → 20.
- **Sections are 20 apart,** everywhere: side panel tabs, popups, Settings pages. The maintainer asked for 16–20; 20 is the
  one value. Inside a section, 12 at most, so a section's gap is always the biggest on screen and reads as the break.

### Group with space first

1. **Space** separates groups: 20 between sections, 12 between groups, 4–8 inside one.
2. **A kicker** (`label-k`) names a group when space alone doesn't say what it is.
3. **A hairline** only where space can't: between a header and scrolling content, between side-by-side panes, between
   a toolbar and a list. Never a hairline and a 20 gap together, and never a hairline between every row.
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
- Gaps between sections stay 20. What gives way is the layout: toolbars wrap or move into Actions, side-by-side
  columns stack, shortcuts shown inline hide ([PATTERNS.md](PATTERNS.md#narrow-widths)).

## Worked example: a report in a narrow pane

The maintainer's screenshot of 2026-12-04: a research report open in the Artifacts popup, about 300 px wide.

**Before:**

- The document's h1 is the whole research question, nine lines of 19 px Archivo at 800, 104% wide, so the first
  screen holds no content at all.
- The text sits about 8 px from the pane's left edge, closer than the header's 16.
- The header stacks six rows in four styles: "← This space", the title in "Research: …" form cut after two lines, a
  "Document" pill, a mono "v1 of 1" pager with arrows and ⋯, a Preview/Code switch, and Copy and Download as plain
  text.

**What the rules say:**

| Rule | Instead |
|---|---|
| [Raw input is never a title](PATTERNS.md#paths-ids-and-raw-text) | The report's h1 and the artifact's title are a short title (under about 60 characters); the full question is a quiet paragraph under it |
| [Heaviest weight in content is 700](#weight); [h1 is 16](#documents-and-markdown-in-panes) | 16 px at 700, two lines at most |
| [Padding never collapses](#narrow-widths) | 12 at the sides in this pane, the same edge as the header |
| [Names never cut](#wrap-or-cut) | The title wraps in the detail head |
| [Say it once](#principles), [hide what's empty](#principles) | No "Research:" prefix (the list already says what kind it is), no "Document" pill, no pager when there's one version |
| [Mono](#mono) | "v2 of 3" in Archivo, and only when there's more than one |
| [One primary action](#principles) | Open beside chat (or nothing in the dock), with Copy, Download, Rename and Delete in the ⋯ menu |

## Shape and depth

- **Radii** (styles.css): `rounded-sm` 2 px, `rounded` 3 px, `rounded-lg` 4 px, `rounded-xl` 6 px. Switches and
  scrollbar thumbs are square too.
- **Elevation** (`ELEVATION` in themes.tsx): a hairline and a short, hard drop, like paper on a desk. Dark shadows
  are stronger and keep a 1 px top highlight (the theme test requires it). Light ones are ink at 6–34%.
- **Selectable rows** (row-states.ts), in the sidebar, extension lists (Notes, Research, Artifacts, Inbox, …) and the
  memory tree's list, share one look. The open row is raised (`--raised`) with a 2 px accent edge on its left; a
  hovered row gets only half that wash and no accent, and hovering the open row leaves it as it is. Keyboard focus
  keeps the accent outline from styles.css, so open, hovered and focused never look alike.
- **Long menus** (`Select`'s `search`, used by the model menus): capped at about ten rows (360 px with the box,
  never taller than the room beside the trigger), scrolling under sticky group headings. Past `SEARCH_AFTER` (8)
  options a search box tops the menu, focused as it opens; it matches every typed word anywhere in a row's label or
  group, hides empty groups, says `No models match`, and Enter picks the first match. Letters typed on a row go to the
  box rather than the menu's jump-to-letter, Up from the first row returns to it, and Escape clears it before closing.
- **Panel tabs** are mono capitals; the open one is underlined in the accent (like the website's nav).
- **Approval cards** keep the amber left edge on a panel barely tinted amber (`--color-permission-bg`, 4%).

## Motion

**Decisions (2026-12-04).** The research found Apple's advice (a spring with bounce 0 when unsure,
[WWDC23](https://developer.apple.com/videos/play/wwdc2023/10158/)) and that Raycast has no open or close animation,
but no measured timings for Raycast, Spotlight or Hermès. The numbers below are **our own choices**, picked to
feel quick and calm, not copied from anyone. Motion's spring takes Apple's two numbers directly (`visualDuration`
and `bounce`), so no conversion is needed.

| What moves | Decision | Today |
|---|---|---|
| Anything Motion animates, by default | Spring, `bounce: 0`, `visualDuration: 0.22` s (the same 220 ms as `--base`) | `TRANSITION`: a 0.22 s ease-out tween |
| Things opened many times a day: ⌘O, the Actions list (⌘K), menus, selects, the model menu | No open or close animation: they appear and go at once. At most a 80 ms fade in, never a rise or scale | `MOTION.menu`: 150 ms rise of 4 px |
| Popups (Research, Notes, Artifacts, Settings…) | A 120 ms fade in; closing is instant | Varies |
| Selection moving between rows (keyboard ↑↓ in ⌘O, Actions, popup lists) | The highlight glides to the new row with the default spring (Motion `layoutId`) | Jumps |
| Hover | Unchanged: the wash is on at once and fades out over 150 ms, per row, never a sliding shared highlight | Same |
| Folds opening and closing | Height with the default spring; content fades in 120 ms | Varies |
| Scroll jumps (↓ to the bottom, jump to a message) | Ease-in-out, 250–450 ms by distance; any wheel, touch or key stops it | Instant |
| Nothing | Bounces, overshoots or loops for decoration | Same |

Reduced motion turns every row above into an instant change. Everything not listed keeps today's values below.

| Rule | Value | Where |
|---|---|---|
| Easing | `--ease`: `cubic-bezier(0.16, 1, 0.3, 1)`; Motion's `EASE_OUT` is the same curve | styles.css, controls.tsx |
| Press | `--fast` 150 ms | styles.css |
| Hover, colour, Motion's default | `--base` 220 ms; `TRANSITION` 0.22 s | styles.css, controls.tsx |
| Menus and tooltips | 150 ms rise of 4 px | `MOTION.menu` |
| Tooltip to tooltip | 150 ms glide (`GLIDE_MS`); a closing tooltip's ghost holds 120 ms, then fades over 100 ms | `Hint`, controls.tsx |
| Hover washes | on at once, off over 150 ms (`--hover-in`, `--hover-out`) | styles.css base rules |

- **Buttons** (`press` utility): on hover a main button lifts 1 px with a hard 1 px line under it, like a key; on
  press it drops back and shrinks to 98%.
- **Tooltip to tooltip:** once a tooltip shows, the next trigger's opens at once (the Provider's skip delay) and its
  box glides from the old one's place and size to its own while its text fades in, so sweeping across a toolbar
  never blinks. A closing tooltip leaves a ghost (a copy hidden from screen readers) for 120 ms to bridge the gap
  between triggers; a click or key closes with no ghost. Only the first tooltip waits for the open delay.
- **Hover washes trail:** a button, link, menu item, tab or anything with a `hover:` class lights at once under the
  pointer and fades out over 150 ms (zero-specificity base rules, so an element's own `transition-*` utility wins).
  No sliding shared highlight: the hovered row's half wash stays per row.
- **Reduced motion:** `MotionConfig reducedMotion="user"` in `main.tsx` stops Motion's animations and the tooltip
  glide and ghost (tooltips swap at once); hover washes switch with no fade; `press` drops its lift and scale; shimmer
  and indeterminate bars only run under `prefers-reduced-motion: no-preference`.
- **No overscroll:** `overscroll-behavior: none` on `html` and `body`.
- Nothing decorative loops. The only loops are status: the streaming caret, Working… shimmer and install bars.
- **Loops are cheap:** every endless animation uses `steps()` at about 20 frames a second, never a smooth curve, and
  holds still while the window is unfocused or hidden (`window-focus.ts` sets `html[data-unfocused]`). Smooth loops
  repainted every display frame for as long as a chat ran: with three running chats, about 25% CPU against 4% stepped
  and 0.5% paused (kothar-ci). `window-focus.test.ts` checks both.

## Width

The app is checked at window widths **1400, 900, 650 and 450 px**, in dark and light. Nothing may scroll sideways:
mono capitals are wider than Archivo, so anything new in `label-k` needs checking at 450 px.

## When to use a tooltip

A tooltip is for what can't be said on screen. Every tooltip is a `Hint` (controls.tsx), never a native `title=`, so
all of them look and time the same and switch as the pointer moves from one control to the next.

Give a control a tooltip only for one of these:

- **No visible label:** an icon-only control gets its name, plus its shortcut if it has one. A text control whose
  only tooltip is its shortcut (New space, Settings) keeps it. A list row that shows its keys inline (the launchers
  and tabs in a sidebar set to **List**) needs no tooltip.
- **Sidebar navigation** is one component for both sidebars (`sidebar-nav.tsx`): **List** rows (icon, name, keys) or
  the **Icons** row (names and keys in hints), as Settings → Appearance picks per side. A tab bar with one tab is
  hidden (`useTabBarShown`), so a lone tab's view fills the sidebar under its own heading.
- **Text cut off:** truncated or line-clamped text gets its full value, with `Hint whenCut`, so the tooltip shows only
  while the text really is cut.
- **Disabled with no visible reason:** the reason. If the reason is already beside it (a switch, a line of status),
  no tooltip.
- **A consequence that isn't obvious and doesn't fit inline,** such as Merge vs Squash vs Keep, or a status pill whose
  effect matters (Not found: agents don't get it). This is rare: be ready to say why for each.

Never give one to:

- a control whose tooltip repeats its visible label or `aria-label` (Close, Cancel, Save, Skip, List, Grid)
- plain text, headings, static labels, rows and values that aren't controls
- anything that explains what's already said next to it

Labels, values, errors, warnings, status and empty states stay inline. An explanation the user needs goes inline as a
short muted line: a Settings row's or section's `hint` draws under its name or title, a form field's under the field.
An extension's own `hint` fields render as tooltips and follow the same rules.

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
