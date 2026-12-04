# App design system

The look of the desktop app (`packages/ui`). It's the website's **specimen** look (`website/DESIGN.md`) carried into
a dense working tool: ink and paper, the field blue as the accent, Archivo and IBM Plex Mono, near-square corners,
hairlines rather than soft shadows, mono capital labels, and short ease-out motion.

This file holds the taste, the principles and the tokens. How views are laid out and behave (popups, rows, folds,
toolbars, empty states) is in [PATTERNS.md](PATTERNS.md), which ends with the checklist every UI PR runs. Every token
below names the CSS variable and the file it lives in. If you change one, change the other in the same PR.

## Taste

> **Draft.** The references are settled; the rules taken from each wait for the style research, then get final.

Kothar should feel calm, quick and obvious, for someone who has never written code and for someone who lives in the
terminal. Four references, and what each one gives us:

| Reference | What we take |
|---|---|
| **Apple** (macOS, the Human Interface Guidelines) | Simple and intuitive. One obvious thing to do per view. System Settings' rows: a name, a short line, a switch or a ›. Standard controls behave the standard way. Defaults that are right, so most people never open Settings. |
| **Raycast and Spotlight** | Keyboard first: everything reachable without the mouse, with the keys shown where they're used. Fast, smooth motion that never waits for you. Secondary actions sit behind one ⌘K action panel, not as a row of buttons. |
| **Hermès's website** | Calm and sure of itself. Lots of space, few elements per screen, quiet type, nothing that shouts. Motion is slow enough to feel smooth and short enough never to be in the way. |
| **Kothar's landing page** (the specimen look, `website/DESIGN.md`) | Ink and paper, the field blue, Archivo and Plex Mono, hairlines, mono capital kickers. Every visual earns its place. |

Where they pull apart, the order is: the user's task first (Apple), then speed (Raycast), then calm (Hermès), then the
specimen look, which decides how things look once the first three have decided what's there.

## Principles

> **Draft**, like Taste above: the wording may change once the research lands.

1. **One primary action per view.** It's the only filled button. Everything else is quieter or behind ⋯ / ⌘K.
2. **Hide what's empty.** No zero counts, no empty groups, no "0 runs", no pager reading "1 of 1".
3. **Say it once.** A name, path or explanation appears in one place in a view, never as a heading and a pill and a
   breadcrumb at once.
4. **Show the name, keep the plumbing on hover.** Paths, ids, slugs and raw prompts go into tooltips or Copy.
5. **Explain on hover, show the state inline.** Labels, values, errors and status stay visible; the why goes in a
   `Hint` or the wiki ([When to use a tooltip](#when-to-use-a-tooltip)).
6. **Progressive disclosure.** Lists start short: folded sections, capped heights and options pages. Detail is one
   click or one key away, never in the way.
7. **The same thing looks the same everywhere.** The same row, fold, sort control or empty state wherever it
   appears, core or extension, drawn by one shared component.
8. **Keyboard first, mouse fine.** Every action has a key path, and the keys show where they're used.
9. **Calm by default.** Colour means state (amber needs you, red failed, accent is the one primary thing), never
   decoration. Generous space beats more rows on screen.

| File | What it holds |
|---|---|
| `src/themes.tsx` | The palettes (`THEMES`: Default and Glass, dark and light) and the elevation shadows (`ELEVATION`) |
| `src/styles.css` | Fonts, type sizes, radii, motion tokens, the Tailwind token map (`@theme`), base rules, Markdown, and the `label-k`, `display` and `press` utilities |
| `src/controls.tsx` | Buttons (`BUTTON_FACE`), selects, switches, tooltips, toasts, the confirm dialog, `NAV_LABEL`, `GROUP`, and the Motion presets (`TRANSITION`, `MOTION`) |
| `src/panel-tabs.tsx` | The side panel's tabs (`TAB_CLASS`) |
| `src/row-states.ts` | Selectable rows: open (`ROW_SELECTED`), hovered (`ROW_HOVER`), and both for `aria-pressed` row buttons (`ROW_PRESSABLE`) |
| `src/sidebar.tsx` | Sidebar rows |
| `src/settings/rows.tsx` | Settings sections and rows |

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

> **Under review.** These are today's values. The style research (Raycast's speed, Hermès's calm) may change the
> durations and add rules for opening and closing popups, list moves and the action panel.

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
