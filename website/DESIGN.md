# Website design system

The look of kothar.sh: the homepage (`/`, features included) and the Wiki (`/docs/`). We call it the **specimen**
look, after the type-specimen sheet it started from: a muted-blue field, paper and ink, thin paired column
lines, numbered sections, and an edge-to-edge KOTHAR wordmark. Over it sits a calm layer (see
[Calm surfaces](#calm-surfaces)): light and dark, soft glows, glass surfaces with hairline borders, key caps, and
restrained hover motion.

This file and the code are kept together. Every token below names the CSS variable and the file it lives in. If you
change one, change the other in the same PR. The desktop app wears the same look; its
tokens, type and motion are in [`packages/ui/DESIGN.md`](../packages/ui/DESIGN.md). This file covers only `website/`.

| File | What it holds |
|---|---|
| `src/styles/site.css` | Tokens, base, links, buttons, numbered sections, figures, the wordmark, reveals (the homepage) |
| `src/styles/theme.css` | The Wiki: Starlight's colour, font and motion variables mapped to the same palette |
| `src/layouts/Site.astro` | Head and social tags (the preview's are in `src/lib/social.mjs`), fonts, the pre-paint script (`.js`, `.motion`, `.still`), footer, star count |
| `src/components/Nav.astro` | The homepage's sticky nav |
| `src/components/StarlightHeader.astro` | The Wiki's header, matched to the nav |
| `src/components/Spec.astro` | One numbered section, with its figures or shortcut |
| `src/lib/memory-cost.mjs` | Draws the Wiki's memory cost graph and table where `memory.md` has their comments |
| `src/data/memory-cost.json` | Their numbers and the homepage's, from the benchmark's replay (`scripts/memory-cost.mjs`) |
| `src/components/Particles.astro` | The motes behind the hero and the closing band (see Calm surfaces) |
| `src/scripts/particles.ts` | Draws the motes on their canvas; pauses them off screen and while the tab is hidden |
| `src/components/cards/` | The engine cards: `cards.ts` (clips, posters, labels), `clips.ts` (player); clips in `src/assets/cards/` |
| `src/scripts/site.ts` | Reveals, smooth in-page jumps (the (K) mark's scroll to the top included) |
| `src/pages/index.astro` | The homepage and its own layout rules |
| `src/pages/features.astro` | Sends the old `/features/` address to `/#features` (and `/features/#x` to `/#x`) |

## Colour

The homepage has light and dark. Light is paper, with a blue field at the top and an ink band at the bottom. Dark is
a deepened ink, with the field's blue as a glow rather than a fill. `Site.astro`'s pre-paint script sets
`html[data-theme]`: the Wiki's theme menu choice if one was made (Starlight's `starlight-theme` in localStorage), else
the system's, followed live. Without JS the page is light. The Wiki has light (paper) and dark (ink), chosen by
Starlight's theme menu.

Palette tokens are in `:root` in `src/styles/site.css` and never change between themes:

| Token | Hex | Use |
|---|---|---|
| `--field` | `#8a9dc4` | The muted blue: the hero, page heads, the nav at the very top, the closing band's labels |
| `--ink` | `#0e1016` | Text, the solid button, the closing band and footer, the wordmark |
| `--ink-2` | `#262a35` | The solid button on hover |
| `--ink-soft` | `#2b2f39` | Body copy on paper and field |
| `--ink-muted` | `#4a4f5c` | Captions, card engine names, secondary text |
| `--paper` | `#edece6` | The page |
| `--card` | `#f7f6f2` | Engine cards and figure frames |
| `--chip` | `#e2e0d8` | Inline code and user bubbles inside a card |
| `--line` | `rgb(14 16 22 / 0.16)` | Grid lines and hairlines. On ink (`.inked`) it becomes `rgb(237 236 230 / 0.1)` |
| `--line-strong` | `rgb(14 16 22 / 0.25)` | Figure borders |
| `--blue` | `#2563d9` | Focus rings, a card's running state, the Approve button in a card |
| `--amber` | `#9a6400` | A card's waiting state |
| `--green` | `#3f7a4a` | A card's done state |
| `--on-ink-soft` | `#c9c8c2` | Body copy on ink |
| `--on-ink-muted` | `#a9a8a2` | Secondary text on ink |

**Theme roles** say which part of the palette each part of the page wears; `:root[data-theme='dark']` swaps them.
Use these, not the palette, for anything that should follow the theme:

| Role | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `--paper` | `#0b0c11` | The page |
| `--fg` / `--fg-soft` / `--fg-muted` | `--ink` / `--ink-soft` / `--ink-muted` | `--paper` / `--on-ink-soft` / `--on-ink-muted` | Text, body copy, captions |
| `--solid-bg` / `--solid-fg` / `--solid-hover` | ink / paper / `--ink-2` | paper / ink / `#fff` | The main button and the nav's Download |
| `--hero-bg` | `--field` | `#0b0d13` | The hero and the nav above it |
| `--band` | `--ink` | `#07080c` | The closing band and footer (`.inked`) |
| `--surface` | `rgb(247 246 242 / 0.78)` | `rgb(255 255 255 / 0.035)` | Glass: figures, key caps, the scrolled nav |
| `--hairline` / `--hairline-strong` | ink at 12% / 20% | paper at 9% / 18% | Glass borders; a key cap's edge |
| `--highlight` | white at 80% | white at 9% | The 1 px lit top edge of glass |
| `--glow` | white at 40% | `--field` at 30% | Soft light: the dark main button's hover |
| `--haze` / `--haze-2` | near-white blue at 45% / deep field blue at 22% | `--field` at 10% / `--blue` at 12% | The still glow under the motes: high behind the headline / low right |
| `--mote` | white | the field's blue lifted toward paper | Near motes (an RGB triple, read by `particles.ts`) |
| `--mote-far` | a deep blue (`52 70 120`) | `--field` | Far motes, so depth reads in light as well as dark |
| `--mote-accent` | white | a bright Kothar blue | The halo under a few near motes and around the pointer |
| `--mote-alpha` | 1 | 0.8 | How strong the motes are (the closing band: 0.5) |
| `--glow-hover` | `--field` at 35% | `--field` at 22% | The light under a hovered figure |
| `--word-fade` | `--ink` | paper at 28% | The foot of the hero's wordmark |

`.inked` resets `--fg` and the hairlines to their on-ink values, so anything inside the band reads in both themes.
The engine cards stay light in dark: their clips are of the app's light theme.

Screenshots stay as they are: the app's dark theme on a `#121315` mat (`.shot`).

The Wiki's palette is in `src/styles/theme.css` and uses Starlight's variables:

| Starlight variable | Light (paper) | Dark (ink) |
|---|---|---|
| `--sl-color-black` (page) | `#edece6` | `#0e1016` |
| `--sl-color-white` (strongest text) | `#0e1016` | `#edece6` |
| `--sl-color-gray-2` (body text) | `#2b2f39` | `#c9c8c2` |
| `--sl-color-gray-3` (muted) | `#4a4f5c` | `#a9a8a2` |
| `--sl-color-gray-5` (hairlines) | `#cfcdc4` | `#2c2f38` |
| `--sl-color-gray-6` (code, panels) | `#e2e0d8` | `#181b22` |
| `--sl-color-accent` | `#2563d9` | `#8a9dc4` (the field) |
| `--sl-color-accent-low` | `#d3dbec` | `#1d2a45` |
| `--sl-color-accent-high` | `#163d87` | `#d3dbec` |

The Wiki is one flat page, like the homepage. The header, the sidebar and the mobile "On this page" bar
all sit on `--sl-color-black` (no tinted panels), and every Starlight hairline is `--sl-color-gray-5`.

**Wiki sidebar** (theme.css):
- The current page has no filled pill. It's in `--sl-color-white` at weight 600, and its stretch of the rail is drawn
  2 px thick.
- Hovering a page darkens its stretch of the rail.
- Group labels are mono capitals (like `.k`) with small, muted carets.
- On narrow screens the menu button is a flat square, not a floating disc. The menu's footer
  (`StarlightMobileMenuFooter.astro`) uses the nav's mono capital tabs and the ink Download button.

## Type

| Role | Font | Variable | Licence | Where it comes from |
|---|---|---|---|---|
| Wordmark, headings, body | **Archivo** (variable: weight 100–900, width 62–125%) | `--display` (site.css), `--sl-font` (theme.css) | SIL OFL 1.1 | `@fontsource-variable/archivo/wdth.css` |
| Labels, nav, buttons, code | **IBM Plex Mono** 400 and 600 | `--mono` (site.css), `--sl-font-mono` (theme.css) | SIL OFL 1.1 | `@fontsource/ibm-plex-mono/400.css`, `600.css` |

Both fonts are **self-hosted**. They're npm packages, imported in `src/layouts/Site.astro` and in `customCss` in
`astro.config.mjs`. Astro copies the `.woff2` files into `dist/_astro/`, and the site serves them itself. Never add a
Google Fonts link or any other font CDN. The site makes no requests to Google.

Scale (sizes in px, as drawn in windows up to 1440 px wide; `clamp` ranges go from 430 px to 1440 px). Past that every
size grows with the window: display type (the headline, the claim, section numbers and headings, the ask) by `--u`, the
rest by `--t`. See [Large screens](#large-screens).

| Element | Size | Weight / width | Where |
|---|---|---|---|
| Wordmark | Fills the content width (SVG `textLength`) | 900 / 125% | `.word` in site.css |
| Hero headline | `clamp(32px, 4.4vw, 64px)`, line height 0.98, capitals | 900 / 112% | `h1` in index.astro |
| Section number | `clamp(56px, 7vw, 104px)`; 52 px on phones | 900 / 125% | `.big` in site.css |
| Hero claim (subline) | `clamp(17px, 1.5vw, 21px)` | 700 / 104% | `.claim` in index.astro |
| Section heading | `clamp(28px, 2.8vw, 40px)`, line height 1.06 | 800 / 104% | `.spec .copy h2` in site.css |
| Body | 16 px / 1.5 | 400 / 100% | `body` in site.css |
| Hero facts line | 15 px; 14 px on phones | 400 | `.facts` in index.astro |
| Button | 13 px mono, capitals, +0.04em | 600 | `.btn` in site.css |
| Nav | 12 px mono, capitals, +0.06em | 600 | `.bar` in Nav.astro |
| Label (`.k`) | 11 px mono, capitals, +0.06em | 600 | `.k` in site.css |
| Fine print, captions | 11–12 px mono | 400 | `.fine`, `.fig figcaption` in site.css |

Labels in square brackets (`[ENG]`, `[01]`) are part of the look. They're always mono capitals.

Shape (these grow by `--t` too): glass surfaces (figures, engine cards) are rounded `--radius` (14 px), buttons and the nav's Download
`--radius-s` (8 px), key caps and the small Pause buttons `--radius-key` (6 px). The wordmark, the column lines and the
bands stay square.

## Grid and spacing

- **Content width:** `--max` (1360 px, growing by `--u` past 1440 px), with a `--gutter` margin on each side (20 px; 16 px under 640 px). Every band
  uses `.w` for its content.
- **Column lines:** `.lines` draws thin paired vertical lines (1 px each, `--inset` apart: 10 px) across the content width,
  plus a right edge. There are `--cols` columns: 6 wide, 4 under 1000 px, 2 under 640 px. Each band has its own lines
  in the same rhythm, so they line up from band to band. On ink, `--line` gets lighter automatically (`.inked`).
- **Bands:** `.field` (blue), paper (the default), and `.inked` (ink). A page goes field → paper → ink.
- **Insets:** content inside a band sits `--inset` (10 px) in from a column line (`padding-left` on `.num` and `.copy`), so
  text never touches a line. The paired lines use the same token, so text always starts on the second one.
- **Rhythm:** sections are `clamp(80px, 8.5vw, 128px)` above and `clamp(84px, 9vw, 136px)` below (64/68 px on
  phones), with a `--line` hairline between them and none after the last. The contents row ends in a 1.5 px ink rule.
  A section heading starts level with the number's tag and has 20 px below it, 28 px above the key caps, 26 px above
  "Read more". The hero spaces its lines out the same way, and stacked columns (under 1000 px) are 28 px apart.

### Large screens

Past 1440 px wide the whole page grows with the window, so it fills a big monitor the way it fills a laptop. At 1440 px
and below nothing changes. Two tokens in site.css do it; both are 1 px up to 1440 px, and a size is a count of them
(`calc(16 * var(--t))`):

| Token | Value | Use |
|---|---|---|
| `--u` | `clamp(1px, min(100vw / 1440, 100vh / 760), 2.2px)` | Layout and display type: `--max`, the headline, claim, headings, section spacing. As the top of a `clamp`: `clamp(32px, 4.4vw, calc(64 * var(--u)))` |
| `--t` | `calc(0.0625rem + 0.6 * (var(--u) - 1px))` | Reading type and what hugs it: body, labels, buttons, the nav, insets, radii |

| Window | `--u` | Content width | Headline | Body |
|---|---|---|---|---|
| 1440 × 900 | 1 | 1360 | 63 | 16 |
| 1920 × 1080 | 1.33 | 1813 | 84 | 19 |
| 2560 × 1440 | 1.78 | 2418 | 113 | 23 |
| 3440 × 1440 | 1.89 | 2577 | 121 | 25 |
| 3840 × 2160 | 2.2 (the most) | 2992 | 141 | 28 |

- **Height counts.** The `100vh / 760` limit keeps the headline, the buttons and the tops of the cards on screen in short,
  wide windows; ultrawide windows get wider margins instead of a hero that doesn't fit.
- **Reading type grows more slowly** than the layout, so lines run to about 60–65 characters, and browser zoom still
  enlarges it. `--t` starts from `rem`, so a larger default text size enlarges it at every width.
- **New sizes** use one of the two tokens, never a bare `px` (hairlines, shadows and hover lifts of 1–3 px excepted) and
  never a new media query for wide windows.
- The figures' `sizes` in `Spec.astro` follow `--max`; change them together. The engine-card clips are 704 px wide and the
  figures 1120–1400 px, so on a 2x screen wider than about 1800 px they're drawn above their own size. Record new ones larger.
- The Wiki's header and reading layout don't grow, so past 1440 px the homepage's nav is a little larger than the Wiki's.

## Numbered sections

`src/components/Spec.astro`, styled by `.spec`, `.num`, `.copy` and `.fig` in site.css. Each one has three columns
in the ratio 1 : 2 : 3:

1. **Number:** the tag in brackets (`[ENG]`), then the big two-digit number.
2. **Words:** the feature's name as the heading (`h2`, one or two words, the same as in the contents row, with no label
   above it), one or two sentences, optionally **figures** (below), optionally a **shelf** (`.shelf`: a `dl` of
   hairline rows, a mono-caps name and real examples after it, stacked on phones) for what a feature offers, optionally a real
   shortcut as key caps (`.keys`), and a "Read more →" link (`.more`) to the Wiki page. Community extensions uses the
   shelf for the Marketplace's four categories; name only things that exist in the Marketplace catalog today.
3. **Figure:** a glass frame (`.fig`) with a head row (`[ENG] Fig. 01` and where in the app it's from), the
   screenshot, and a caption.

**Figures (`.stats`):** two measured numbers side by side between hairlines, each over what it was measured at in small
mono, then one muted line that says what they're compared with and where Kothar does worse, linking to how they were
tested. Only for numbers from our public benchmark, read from its data file, never typed in. Memory has the only one; it
takes the place of a shortcut there, so the section stays short.

Under 1000 px the columns stack, and the number sits on one line beside its tag. The features are one
`<section id="features">` of these, listed at its top in a **contents row** (`.toc`) of `[NN] Label` links, which
jump to each section. Number sections in order, with two digits. The row ends with an unnumbered "Who makes this"
link (`.toc-end`, muted) to the closing band, which is not a feature and takes no number.
There is no separate Features page; `/features/` sends readers to `#features`.

**Three features, no more:** Engines (`#engines`), Memory (`#memory`) and Community extensions (`#extensions`), one for each
part of the pitch. Anything else folds into the one it belongs to rather than getting a section: approvals and usage
are in Engines, spaces and subagents in Memory. The sections they replaced keep working as links: `OLD_ANCHORS` in
`site.ts` sends `#spaces` and `#workers` to `#memory`, and `#approvals`, `#permissions` and `#usage` to `#engines`, and
corrects the address.

## Components

### Nav (`Nav.astro`)

- Sticky, 56 px high (`--nav-h`, growing by `--t`).
- Over the blue field at the top of the page (`.top`, under 8 px scrolled), it is the field colour. Once the page
  scrolls, it turns paper with a `--line` hairline, over 220 ms.
- Layout: the `(K)` mark on the left; Wiki, GitHub and an ink Download button on the right. There are no page tabs:
  the features follow the hero on the same page.
- The `(K)` mark links to `#top`: it smooth-scrolls to the top like any in-page jump and leaves no hash in the
  address (instant with reduced motion).
- Under 640 px: the mark, Wiki and GitHub. Download is in the hero.
- The Wiki's header (`StarlightHeader.astro`) matches it, with Starlight's search and theme menu added. There the
  mark goes to the homepage, and its tabs are Features (`/#features`) and Wiki. From 50rem it's three columns: the
  mark and tabs, the search centred in the window (it narrows before the sides would touch it), then the theme menu,
  GitHub and Download. Below 50rem only the mark, the search icon and the menu button show.

### Buttons (`.btn` in site.css)

- Square corners and a 1.5 px border.
- 42 px high, with 13 px mono capitals (both by `--t`). On phones a label wraps if large default text needs it.
- Variants:
  - `.solid`: ink, for the main action
  - `.line`: outline, on the field
  - `.paper`: paper fill, on ink
  - `.ghost-light`: outline, on ink
- **Hover:** the button lifts 2 px and a hard 2 px shadow appears under it, like a key. **Press:** it drops back and
  shrinks to 98%. **Focus:** a 2 px `--blue` ring, 3 px out.
- **Star on GitHub:** the star fills on hover. The count slot (`.count`) is always there, so the width never
  changes. The count fades in only if GitHub's API answers with one or more stars (`Site.astro`).
- **Download** always links to `DOWNLOAD` in `src/lib/release.ts`, which is
  `/download`: `worker/download.ts` redirects it to the newest release's DMG. Never hard-code a version.

### Links

- `.ul`: nav and contents links. An underline draws in from the left on hover and focus.
- Links in running copy, `.fine` and the footer are always underlined. The line thickens on hover.
- `.more`: "Read more →" links. The arrow steps 4 px right on hover.

### Engine cards (`components/cards/`)

The hero has four cards, one per engine: Claude Code, Codex, OpenCode and any ACP agent (pi's card is retired while pi is
hidden; its clip stays in `assets/cards/`). Each plays a short clip
of a chat in the real app on a demo project (`cards.ts`), each a different moment: Claude Code stops at an approval
card and the user approves; Codex says what it plans and is steered away from it mid-turn; OpenCode edits docs; the user queues a follow-up for pi with ⌥↩, and it
runs when the turn ends; an ACP agent's write outside its space is refused (Denied). The engine behind the demo is scripted; the names are the real ones.

- **Clips:** light theme, the conversation of a 380 px window (352 × 224 CSS px, no header or composer) at 2x,
  7–13 s. The recording leaves out the composer's key hint ("⌥↩ to queue…"), which would sit at the crop's foot while
  a turn runs. Nothing on a card reads as a failure. Each opens on the request, held about 2 s before anything moves,
  and ends on the final reply. MP4 (H.264), each under 1 MB, with a WebP poster of the final frame. Re-record them with
  `site-media/tools/media.mjs engine-card-cc engine-card-cx engine-card-oc engine-card-pi engine-card-acp`, then
  `site-media/tools/trim-cards.mjs <checkout>`, which cuts the empty chat off each clip's start and copies the light
  takes here.
- **Playing in step:** `clips.ts` starts the cards shown at this width together from 0 (hidden cards don't count),
  each holds its last frame when it ends, and 1.5 s after the last one ends they all restart together. Scrolling the
  row out of view pauses them; back in view restarts them from 0. The videos have no `loop`. The bar's button reads
  Pause or Play and pauses or plays every clip on the page.
- **Without JS, or with reduced motion (`html.still`):** nothing plays; each card shows its poster.
- **Narrow windows:** 5 cards above 1100 px, 3 down to 640 px (CC, CX, PI), and 1 on phones (CC), full width, so its
  words stay readable. A CSS counter numbers only the cards shown.

### Screenshots (`.fig`, `.shot`)

- They're real screenshots of the app's dark theme on a demo project, framed as figures. The caption says so.
- Store them in `src/assets/` as WebP or PNG, and render them with Astro's `<Image>` with `widths` and `sizes`.
- Crop to what the section is about. Paint out any stray text at the crop's edge, and never show a real account or
  email.
- A small popover (`narrow: true`) sits near its real size on the dark mat instead of being stretched.
- Where motion is the point, a figure is a clip (`clip` on the section): Fig. 01 records one chat switching from Claude
  Code to Codex (`site-media/tools/flows/engine-switch.mjs`, dark take, ≤15 s, under 1 MB). Its `img` is the poster,
  the final frame. `clips.ts` plays it like the cards, and its caption has its own Pause button, which pauses every
  clip. Fig. 03 records the Plan extension on two engines (`fig02-plan.mjs`, the same rules): Claude Code ticks off
  two steps, the chat switches to Codex, and Codex finishes the plan in the same tab. Its Plan tab sits in the left
  sidebar, so it docks beside the chat in a 700 px window. Fig. 02 is a still from `memory-recall.mjs`.
- Write an `alt` that says what's on screen.

### The cost graph (`memory-cost.mjs`, `.cost` in theme.css)

On the Wiki's Memory page: total cost by message, Kothar against plain Claude Code.

- **Real points only.** `src/data/memory-cost.json` holds every tenth message of the replay, the crossover and the last
  one. Regenerate it with `scripts/memory-cost.mjs`; its totals must match `bench/RESULTS.md`.
- The SVG draws only lines and stretches to the plot (`preserveAspectRatio="none"`, strokes that don't scale). The words
  are HTML over it, so they stay the same size on a phone. No client JavaScript.
- Kothar's line is `--sl-color-accent`, the other `--sl-color-gray-3`, the grid `--sl-color-gray-5`. Each line is labelled at
  its end with its total, so there's no legend. A dotted line marks where Kothar becomes cheaper.
- It has one `aria-label` that says what the graph shows, totals included. The table under it has the numbers.

### The wordmark (`.word`)

- One SVG `<text>` stretched to the content width with `textLength`, so it scales with the window and can't
  overflow it.
- In the hero, a 5-unit gap cuts across it like a stencil bridge. It's a mask (`#word-cut`), not a painted band, so
  the motes show through it. The band's bottom edge crops the wordmark, and the engine cards sit on its top edge.
- The closing band repeats it as an outline in `--field`.

### The icon

- The app icon, the favicons and the Wiki's favicon are one mark: a black (`--ink`) Archivo K on a `--field` tile, cut
  across by the same stencil bridge as the wordmark. The nav's `(K)` is text, not the icon.
- Sources: `packages/desktop/assets/icon.svg` (with `icon-16.svg` and `icon-32.svg` for the smallest sizes, which drop
  the grid and thicken the cut) and `packages/ui/public/favicon.svg`. `packages/desktop/scripts/build-icons.sh`
  renders the app's PNG and ICNS and copies the favicons into `website/public/` (`favicon.svg`, `favicon.png`,
  `apple-touch-icon.png`). Edit the sources and rerun it; don't edit the copies.
- If `--field` or `--ink` changes, change the icon's hex values with it.

### Link preview (`social/`, `src/lib/social.mjs`)

What Messages, Slack, X, Discord, LinkedIn and WhatsApp show when someone shares a kothar.sh link. Without one,
Messages screenshots the page itself.

- **The design ("The picker"):** 1200 × 630 in the homepage's dark look: `#0b0d13` with the dark hero's haze, the
  closing band's glow from the top centre, the column lines, and the motes (below). `(K) Kothar` and `[ENG] Same chat`
  in 24 px mono capitals along the top; in the middle a `--card` model picker (`--radius`, the dark `--lift` and a soft
  field-blue glow) reading `Engine`, the engine's name in Archivo 800 / 104%, 50 px, and `▾`; under it
  `New engine. Every message kept.` in 22 px mono capitals, `--on-ink-muted`; at the foot the KOTHAR wordmark outlined
  in `--field` at 5 (the closing band's 1.2 vanishes once an app shrinks the picture). Nothing smaller than 20 px: apps show the picture at a third of its
  size or less.
- **The motes:** the homepage's field (`src/scripts/particles.ts`, "Motes") with the dark hero's colours and strength
  (`--mote`, `--mote-far`, `--mote-accent`, `--mote-alpha` 0.8), one mote per 7000 px² (108), the same depths, sizes and
  halos. For a clip that loops, they're seeded and each drifts round a small circle at its speed on the site, once per
  loop, and twinkles a whole number of times; no pointer, so no parallax.
- **The clip:** 10 s, looping. Every 2.5 s the name rolls up to the next engine (Claude Code → Codex → OpenCode → Any
  ACP agent) with `--ease`, the picker easing to the new name's width, while the motes drift. The loop ends on the
  frame it starts with. The still is the Codex moment, and works on its own.
- **Where it moves:** Messages downloads a direct MP4 in `og:video` and plays it muted and looping in the bubble.
  Discord shows it as a video with the still as poster. X, Slack, LinkedIn and WhatsApp show the still. So the
  homepage carries `og:video`; the Wiki carries only the still. No animated GIF or WebP as `og:image`: X uses a GIF's
  first frame and the others aren't dependable.
- **Limits it keeps:** the PNG under 300 KB (WhatsApp drops bigger ones), the MP4 under 1 MB (Messages caps a preview's
  files at 10 MB together), H.264 Main, yuv420p, faststart, no audio.
- **Rendering:** `social/preview.html` draws it. `social/render.mjs` sets every frame with `frame(t)` and screenshots
  it, so renders are reproducible, then encodes with ffmpeg (the still as 256 colours with a fine ordered dither: the
  glow's gradients make a full-colour one too big); `--publish` copies the still and clip to `public/social/`. Bump
  `VERSION` in `src/lib/social.mjs` with any new render: apps cache a preview by its address.
- This is the one other thing that loops, beside the engine cards' clips and Fig. 01's, and it never plays on the site.

## Calm surfaces

A layer over the specimen that keeps the page quiet and lets the screenshots lead. The cues were taken from studying
raycast.com's feel only; none of its assets, copy, illustrations, layouts or colours are used. Kothar keeps its own
wordmark, blue-and-ink palette and type.

- **Calm dark:** a near-black page (`--bg`) built from Kothar's ink, never pure black, with paper text.
- **The motes (`Particles.astro`, `.motes`, `particles.ts`):** behind the hero and the closing band, a field of fine
  particles drifts slowly at depth over a faint, still glow (`--haze`, `--haze-2`). It reads as dust or distant stars,
  never as an effect. The rules that keep it calm and cheap:
  - **Ambient only.** Motes wander on their own and wrap at the edges. They never gather into a shape, a word or the
    wordmark: particles converging into the title belong only to the app's startup, never to the site.
  - **Depth:** each mote's depth (0.25–1, weighted toward far) sets its size, brightness and speed (2–6 px/s at the
    nearest), and far ones wear `--mote-far`. A few near ones carry a soft halo. Each twinkles slowly by a quarter.
  - **Pointer:** motes shift with the mouse by up to 14 px, near ones most (eased over about a second), and those
    within 180 px brighten a little. Mouse and pen only; touch gets the plain drift.
  - It stays behind everything (`z-index: -1` inside the band's `.lines` stacking context) and never costs body copy
    contrast. Paper sections (the features) stay plain. It fades out over the band's top 120 px, under the nav.
  - **Cost:** a 2D canvas capped at 1.5× device pixels; one mote per 7,000 px² of band (40–220, so about 60 on a
    phone); no blur filters. It doesn't draw while off screen (IntersectionObserver) or while the tab is hidden.
  - Under reduced motion (`html.still`) it draws one still frame, redrawn only on a resize or theme switch.
  - Each band sets its own `--mote*` values; `.inked` uses the dark ones at half strength. One field per band; don't
    add a cursor spotlight, grain or a second moving layer on top.
- **Soft glows:** the closing band's top centre (`.close`) and a faint light under a hovered figure. They don't move.
- **Glass:** figures and the scrolled nav are translucent (`--surface`) with a 12–14 px blur, a 1 px `--hairline`
  border, a 1 px lit top edge (`inset 0 1px 0 var(--highlight)`) and a soft shadow (`--lift`).
- **Engine cards** are lit panes: the clip's own paper, a hairline, a long soft shadow, and in dark a little of the
  field's light around them.
- **Key caps (`kbd`):** Engines and Community extensions each name one real shortcut from the app (⌘⇧↩, ⌘⇧X), drawn as glass caps with a
  lit top and a darker foot. The `<p class="keys">` has an `aria-label` that says the keys in words; the caps
  themselves are hidden from screen readers. Only put a shortcut here that the app has today.
- **Spacing:** sections breathe more (see Rhythm) so each feature reads alone.
- **Motion:** see Motion. Hovers lift by 2–3 px and light up; that's all.

## Every visual earns its place

Each image or clip on the homepage has to prove the claim it sits next to, at the size a visitor sees it, within a few
seconds. A visual that only shows a screen exists doesn't pass. Today's homepage has four engine cards, each playing a
short clip of one engine at work, and one visual per feature (Engines, Memory, Community extensions). The audit of
2026-11-30, with its six numbered figures, was about an older page and is gone; check each new visual against this rule
at 1400 px and 420 px before it ships.

## Motion

| Rule | Value | Where |
|---|---|---|
| Easing, arriving or responding | `--ease`: `cubic-bezier(0.16, 1, 0.3, 1)` | site.css |
| Easing, jumps | Cubic ease-in-out | `site.ts` |
| Press | `--fast`: 150 ms | site.css |
| Hover, focus, colour | `--base`: 220 ms | site.css |
| Reveals | `--slow`: 500 ms, staggered 80 ms per child (`--i`) | site.css, `site.ts` |
| Smooth jumps | 300–600 ms, longer for longer distances | `site.ts` |

- **Everything lasts 150–600 ms. Nothing loops, except the engine cards' clips, the figures' clips and the motes'
  slow drift (paused off screen and still under reduced motion).**
- **Hover:** an engine card lifts 3 px and a figure 2 px, each with its shadow deepening and, for figures, a faint
  field light under it (`--base`). Lifts use the `translate` property, never `transform`, so they never fight a
  reveal's own fade and rise. Hovering a feature presses its key caps by 1 px, one after another (60 ms apart).
- **The nav** turns from the hero's colour to glass over `--base` once the page scrolls.
- **Reveals:** a block marked `data-reveal` fades in and rises 16 px, child by child, the first time it scrolls
  into view (`.in`). This applies to hero lines, cards, sections and the closing band. The hidden state exists only
  under `html.motion`. If `site.ts` doesn't run within 2.5 s, `Site.astro` drops `.motion`, so nothing stays hidden.
- **Smooth jumps:** clicks on same-page `#` links (contents, "Who makes this", the `(K)` mark, Back to top) scroll in 300–600 ms.
  - They stop `scroll-padding-top` (the nav's 56 px plus 16 px) below the top, so headings never land under the nav.
  - The URL hash updates, and the target takes focus.
  - Any wheel, touch or key input stops the jump.
  - Without JS, `scroll-behavior: smooth` takes over.
  - The Wiki uses the browser's own smooth scroll (`theme.css`).
- **Reduced motion:** the head script adds `html.still`. Nothing reveals or plays, the cards show their posters,
  jumps are instant, every transition is 0 ms, and nothing lifts or presses on hover. Check this in any new code.
- **Panes keep their scroll:** the Wiki's sidebar (the menu on narrow screens) and its right-hand contents have
  `overscroll-behavior: contain` (theme.css), so reaching their end never scrolls the page behind them.
- **No overscroll:** `html, body { overscroll-behavior: none }`, in both site.css and theme.css. There's no
  rubber-band past the top or bottom of a page.

## Breakpoints and width

The design is checked at **1440, 900 and 430 px**. Breakpoints:

| Width | What changes |
|---|---|
| ≤ 1100 px | 3 engine cards |
| ≤ 1000 px | Numbered sections stack; 4 column lines |
| ≤ 640 px | Phone: 1 card, 2 column lines, 16 px gutter, a short nav. The hero's facts line moves under the buttons |

**Nothing may scroll sideways, at any width.** `overflow-x: clip` on `html` and `body` is only a safety net. The
real rule is that nothing is wider than the window: the wordmark is an SVG sized to the content, grid children use
`minmax(0, 1fr)` and `min-width: 0`, and long words in cards are cut off with an ellipsis. When you add something,
turn the safety net off in devtools and check that `document.documentElement.scrollWidth` equals the window width at
all three sizes.

## Copy

- **Bold claims live only in the hero, in the headline and subline. The line right under them must back them up
  with facts. Everywhere else: no overclaims.** Today's hero:
  - Headline: "Switch agents. Keep everything."
  - Subline (the claim): "The last agent orchestrator you'll ever need."
  - Facts: "Claude Code, Codex, OpenCode, Antigravity and any ACP agent in one Mac app. Switch engines mid-chat and
    keep your history. Community extensions from the Marketplace work with every one of them." This line is also the meta, og and twitter description.
- **Never call Kothar "open source".** It's under FSL-1.1-ALv2, so say "source-available". The extension API is MIT.
- **No user, download or star counts** in the copy. The Star button's live count is the only exception, and it
  comes from GitHub.
- Write only what's true on `main`. Each section links to its Wiki page for the detail.
- Use Kothar's words: Kothar, space, chat, subagent, extension, engine. Never "mod" or "worker".
- The closing section is the builder's story, with Star and Download. It is not a repeat of the hero.

## The closing band

`#maker` in index.astro: the page's ending, kept apart from the numbered features so it never reads as a fourth one.

- **No number, no tag, no column lines.** It's `.inked` without `.lines` (its own `isolation: isolate` keeps the motes
  behind), so nothing runs through it and nothing sits on the left edge.
- **The break:** a full-width 1 px rule at its top, lit `--field` in the middle and fading to nothing at both ends,
  with a soft `--field` glow centred under it. It reads in dark too, where the page above is nearly as dark.
- **One centred column:** the "Who makes this" label in `--field`, a larger heading (`clamp(30px, 3.6vw, 52px)`),
  the story (36em max), then the ask, Star and Download under a short on-ink rule.
- The quieter motes and the outline wordmark stay behind it.
- Plain sentences. No exclamation marks or superlatives outside the hero.
