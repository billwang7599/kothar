# App design system

The look of the desktop app (`packages/ui`). It's the website's **specimen** look (`website/DESIGN.md`) carried into
a dense working tool: ink and paper, the field blue as the accent, Archivo and IBM Plex Mono, near-square corners,
hairlines rather than soft shadows, mono capital labels, and short ease-out motion.

The layout, behaviour and wording of the app are not set here; this file covers only how it looks. Every token below
names the CSS variable and the file it lives in. If you change one, change the other in the same PR.

| File | What it holds |
|---|---|
| `src/themes.tsx` | The palettes (`THEMES`: Default and Glass, dark and light) and the elevation shadows (`ELEVATION`) |
| `src/styles.css` | Fonts, type sizes, radii, motion tokens, the Tailwind token map (`@theme`), base rules, Markdown, and the `label-k`, `display` and `press` utilities |
| `src/controls.tsx` | Buttons (`BUTTON_FACE`), selects, switches, tooltips, toasts, the confirm dialog, `NAV_LABEL`, `GROUP`, and the Motion presets (`TRANSITION`, `MOTION`) |
| `src/panel-tabs.tsx` | The side panel's tabs (`TAB_CLASS`) |
| `src/sidebar.tsx` | Sidebar rows (`ROW_SELECTED`, `ROW_HOVER`) |
| `src/settings/rows.tsx` | Settings sections and rows |
| `src/page-style.ts`, `src/frame/kit-css.ts`, `src/frame/kit-react.ts` | The look a themed custom page gets: the tokens it's sent (`--k-*`), its base styles and pieces (`k-*` classes), and the same pieces as React components |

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
| Main buttons | `BUTTON_FACE`: 11.5 px mono capitals, 600, +0.05em | `Button` with `size="normal"`, any variant but ghost |

Small, icon and ghost buttons stay in Archivo: they sit in dense rows where capitals would crowd. Text is never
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
- **Icons** are one set, drawn by one renderer (`Icon` in panel-icons.tsx): 16 × 16 outlines, 1.4 px lines with round
  ends, in `currentColor`; 16 px in tabs and beside text, 14 px in the composer and on messages. Any extension may use
  any of them anywhere. An extension's own SVG (`Extension.icons`) is drawn as a mask filled with the text's colour, so
  it follows the theme, hover and accent like the rest. Nothing checks its style: like Obsidian, Kothar trusts the
  developer to match, and its code already runs with full access, so an icon adds no risk of its own.

## Motion

| Rule | Value | Where |
|---|---|---|
| Easing | `--ease`: `cubic-bezier(0.16, 1, 0.3, 1)`; Motion's `EASE_OUT` is the same curve | styles.css, controls.tsx |
| Press | `--fast` 150 ms | styles.css |
| Hover, colour, Motion's default | `--base` 220 ms; `TRANSITION` 0.22 s | styles.css, controls.tsx |
| Menus and tooltips | 80 ms fade, no rise (they open dozens of times a day) | `MOTION.menu` |
| A card arriving under a reply (Memory's saves) | `--base` 220 ms rise of 4 px, once | styles.css `note-rise` |
| Tooltip to tooltip | 150 ms glide (`GLIDE_MS`); a closing tooltip's ghost holds 120 ms, then fades over 100 ms | `Hint`, controls.tsx |
| Hover washes | on at once, off over 150 ms (`--hover-in`, `--hover-out`) | styles.css base rules |

- **Buttons** (`press` utility): on hover a main button lifts 1 px with a hard 1 px line under it, like a key; on
  press it drops back and shrinks to 98%.
- **Known gaps:** see the [audit](INTERACTIONS.md#audit-and-backlog).
- **Tooltip to tooltip:** once a tooltip shows, the next trigger's opens at once (the Provider's skip delay) and its
  box glides from the old one's place and size to its own while its text fades in, so sweeping across a toolbar
  never blinks. A closing tooltip leaves a ghost (a copy hidden from screen readers) for 120 ms to bridge the gap
  between triggers; a click or key closes with no ghost. Only the first tooltip waits for the open delay.
- **Hover washes trail:** a button, link, menu item, tab or anything with a `hover:` class lights at once under the
  pointer and fades out over 150 ms (zero-specificity base rules, so an element's own `transition-*` utility wins).
  This is the fallback; lists move to the shared gliding highlight as they're touched (see above).
- **Reduced motion:** `MotionConfig reducedMotion="user"` in `main.tsx` stops Motion's animations and the tooltip
  glide and ghost (tooltips swap at once); hover washes switch with no fade; `press` drops its lift and scale; shimmer
  and indeterminate bars only run under `prefers-reduced-motion: no-preference`.
- **No overscroll:** `overscroll-behavior: none` on `html` and `body`.
- Nothing decorative loops. The only loops are status: the streaming caret, Working… shimmer and install bars.
- **Loops are cheap:** every endless animation uses `steps()` at about 20 frames a second, never a smooth curve, and
  holds still while the window is unfocused or hidden (`window-focus.ts` sets `html[data-unfocused]`). Smooth loops
  repainted every display frame for as long as a chat ran: with three running chats, about 25% CPU against 4% stepped
  and 0.5% paused (kothar-ci). `window-focus.test.ts` checks both.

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
     `k-row`, `k-badge`, `k-empty`, `k-label` (`label-k`) and `k-icon` (the same paths as `Icon`, from icon-paths.ts).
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
pointer across the screen shows nothing; once one shows, its neighbours open at once and glide. A card or row that
opens something gets no tooltip: what it is and what it does are on it, and the details are where it opens.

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
it's a line under the field. A summary card's hint sits on its title alone, for a name the title shortens (a subagent's
whole name), never over the card. What a hint used to explain at length goes on screen as a short muted line instead:
Learned's first line, Memory's group headings, the Git pop-out's branch line and what to do with a
subagent's work, the import screen's group lines.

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
