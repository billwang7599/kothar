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

## Type

| Role | Font | Variable | Where it comes from |
|---|---|---|---|
| Everything | **Archivo** (variable weight and width) | `--sans` (styles.css), `font-sans` | `@fontsource-variable/archivo/wdth.css` |
| Code, paths, labels, main buttons, keys | **IBM Plex Mono** 400, 500, 600 | `--mono`, `font-mono` | `@fontsource/ibm-plex-mono` |

Both are SIL OFL 1.1, npm packages imported at the top of `styles.css`. Vite bundles the `.woff2` files, so the app
serves them itself. Never add a font CDN.

| Element | Style | Where |
|---|---|---|
| UI text | 13 px / 1.45 (`text-ui`) | `:root` in styles.css |
| Messages | 14 px (`text-body`) | transcript |
| Small, fine print | 12 px (`text-sm`), 11 px (`text-xs`) | |
| Label (kicker) | `label-k`: 11 px mono capitals, 600, +0.06em | sidebar group labels (`NAV_LABEL`), panel tabs, Settings section headings, Markdown table heads |
| Dialog and page titles | `display`: Archivo 800, 112% wide, capitals; 16 px in dialogs, 18 px on Settings pages | Get started, Marketplace, New space, the work folder, extension setup, Settings pages |
| Markdown headings | Archivo 800 (h1 19 px, h2 16 px), 700 below, 104% wide | `.markdown` in styles.css |
| Main buttons | `BUTTON_FACE`: body text in sentence case, 500, with the key-like `press` | `Button` with `size="normal"`, any variant but ghost |

**The scale follows macOS text styles** ([HIG typography](https://developer.apple.com/design/human-interface-guidelines/typography)):
13 is the default and 10 the floor. Each size has one job:

| Size | macOS style | Token | Use |
|---|---|---|---|
| 13 | Body (13/16) | `text-ui` | Everything by default: rows, controls, Settings, menus |
| 12 | Callout (12/15) | `text-sm` | Subtitles, hints, meta lines |
| 11 | Subheadline (11/14) | `text-xs`, `label-k` | Kickers, badges, counts |
| 10 | Footnote (10/13), the minimum | `text-2xs` | Rare: keys inside a key cap |

- Nothing goes under 10 px, and no new sizes: a view that needs more emphasis uses weight or space, not a 15 px.
- We keep 13/1.45 rather than Apple's 13/16 line: the looser line is part of the calm (our choice).
- **Proposed:** messages drop from 14 to 13 to match Body; 14 is a web-scale size (Geist's Label 14), not a macOS one.
  Titles (`display`, Markdown headings) keep their sizes.

Every button in the app reads in sentence case, core or extension, full size or small, so two side by side never look
like different kinds of thing. Header actions (refresh, close, maximise) are icons from `panel-icons.tsx`, never text
glyphs such as ↻ or ×. Text is never
written in capitals in the source; `uppercase` does it, so screen readers and tests read the words as written.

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
