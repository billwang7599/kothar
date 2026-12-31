/**
 * The page kit's stylesheet: what a themed custom page (an html view with theme) gets so it looks like the rest of
 * Kothar without copying its look by hand. Three parts, all in the kothar cascade layer:
 *
 * - Static tokens: spacing, and the font weights worked out from the user's (--k-weight). The theme's own tokens (colours, fonts, sizes,
 *   radii, shadows, motion) arrive separately as --k-* custom properties (page-style.ts) and follow the app live.
 * - Base styles: plain HTML (text, headings, links, buttons, fields, checkboxes, tables, code, rules, scrollbars,
 *   focus rings) drawn in Kothar's style.
 * - Ready-made pieces: a few classes matching Kothar's own components (k-button and its variants, k-switch, k-card,
 *   k-row, k-badge, k-meter, k-empty, k-label, k-icon). The React runtime's 'kothar' module draws the same classes.
 *
 * The page's own CSS always wins: everything here sits in a cascade layer (unlayered rules beat layered ones whatever
 * their specificity) and inside :where() (no specificity at all). The layer is declared between Tailwind's base and
 * components layers, so on a Tailwind page these styles beat Tailwind's reset but lose to its utilities.
 */
import { ICON_PATHS } from '../icon-paths.ts'

const BASE = `
:root {
  --k-space-1: 4px;
  --k-space-2: 8px;
  --k-space-3: 12px;
  --k-space-4: 16px;
  --k-space-5: 20px;
  --k-space-6: 24px;
  /* The body text's weight (--k-weight, the user's pick) and heavier ones that keep their distance from it, as the app's. */
  --k-weight-regular: var(--k-weight, 400);
  --k-weight-medium: min(900, calc(var(--k-weight, 400) + 100));
  --k-weight-semibold: min(900, calc(var(--k-weight, 400) + 200));
  --k-weight-bold: min(900, calc(var(--k-weight, 400) + 300));
  --k-weight-heavy: min(900, calc(var(--k-weight, 400) + 400));
  --k-accent-hover: color-mix(in srgb, var(--k-accent) 88%, black);
  /* A lifted surface (a card), as the app's --elevated: the page follows the app's scheme (its color-scheme meta). */
  --k-elevated: light-dark(color-mix(in srgb, var(--k-bg) 45%, white), color-mix(in srgb, var(--k-panel) 96%, var(--k-text)));
}

:where(*, ::before, ::after) {
  box-sizing: border-box;
  border-color: var(--k-border);
}

:where(html) {
  font: var(--k-text-ui) / 1.45 var(--k-font);
  font-weight: var(--k-weight-regular);
  font-stretch: 100%;
  color: var(--k-text);
  background: transparent;
  -webkit-font-smoothing: antialiased;
}

/* Shown only while its box is being scrolled, as in the app (scrollbars.ts). */
:where(*) {
  scrollbar-width: thin;
  scrollbar-color: var(--k-border) transparent;
}

:where(body) {
  margin: 0;
  padding: var(--k-space-3);
}

:where(:focus-visible) {
  outline: 2px solid var(--k-accent);
  outline-offset: 2px;
}

:where(::selection) {
  background: color-mix(in srgb, var(--k-accent) 32%, transparent);
}

:where(h1, h2, h3, h4, h5, h6) {
  margin: 20px 0 6px;
  line-height: 1.25;
  font-weight: var(--k-weight-bold);
  font-stretch: 104%;
  text-wrap: balance;
}

:where(h1) {
  font-size: 19px;
  font-weight: var(--k-weight-heavy);
}

:where(h2) {
  font-size: 16px;
  font-weight: var(--k-weight-heavy);
}

:where(h3, h4, h5, h6) {
  font-size: var(--k-text-body);
}

:where(p, ul, ol, dl, table, pre, blockquote, figure) {
  margin: 0 0 10px;
}

:where(body > :first-child, .k-card > :first-child) {
  margin-top: 0;
}

:where(ul, ol) {
  padding-left: 20px;
}

:where(small) {
  font-size: var(--k-text-sm);
}

:where(a[href]) {
  color: var(--k-accent);
  text-decoration: underline;
  text-decoration-thickness: 1px;
  text-underline-offset: 2px;
  transition: text-decoration-thickness var(--k-base) var(--k-ease);
}

:where(a[href]:hover) {
  text-decoration-thickness: 2px;
}

:where(code, kbd, samp) {
  font-family: var(--k-mono);
  font-variant-ligatures: none;
}

:where(code) {
  font-size: 0.88em;
  background: var(--k-raised);
  border-radius: var(--k-radius-sm);
  padding: 1px 4px;
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
}

:where(kbd) {
  font-size: var(--k-text-xs);
  padding: 0 4px;
  border: 1px solid var(--k-border);
  border-radius: var(--k-radius-sm);
  background: var(--k-raised);
}

:where(pre) {
  padding: 10px 12px;
  overflow-x: auto;
  font: 12.5px / 1.5 var(--k-mono);
  font-variant-ligatures: none;
  background: var(--k-panel);
  border: 1px solid var(--k-border);
  border-radius: var(--k-radius);
}

:where(pre code) {
  font: inherit;
  background: none;
  padding: 0;
}

:where(hr) {
  margin: var(--k-space-3) 0;
  border: none;
  border-top: 1px solid var(--k-border);
}

:where(blockquote) {
  margin-left: 0;
  margin-right: 0;
  padding-left: 12px;
  border-left: 2px solid var(--k-accent);
  color: var(--k-muted);
}

:where(table) {
  border-collapse: collapse;
  font-size: var(--k-text-ui);
}

:where(th, td) {
  padding: 4px 10px;
  border: 1px solid var(--k-border);
  text-align: left;
}

:where(th) {
  background: var(--k-panel);
  font: var(--k-weight-semibold) var(--k-text-xs) / 1.4 var(--k-mono);
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

:where(button, .k-button) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: var(--k-control);
  padding: 0 12px;
  border: 1px solid var(--k-border);
  border-radius: var(--k-radius);
  background: var(--k-raised);
  color: var(--k-text);
  box-shadow: var(--k-shadow-raised);
  font: var(--k-weight-semibold) 11.5px / 1 var(--k-mono);
  letter-spacing: 0.05em;
  text-transform: uppercase;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  transition-property: background-color, border-color, color, box-shadow, translate, scale;
  transition-duration: var(--k-base);
  transition-timing-function: var(--k-ease);
}

:where(button:not(:disabled):hover, .k-button:hover) {
  background: var(--k-hover);
  translate: 0 -1px;
  box-shadow: 0 1px 0 color-mix(in srgb, var(--k-text) 45%, transparent);
}

:where(button:not(:disabled):active, .k-button:active) {
  translate: 0 0;
  scale: 0.98;
  box-shadow: var(--k-shadow-sunken);
  transition-duration: var(--k-fast);
}

:where(button:disabled) {
  color: var(--k-faint);
  background: transparent;
  box-shadow: none;
  cursor: default;
}

:where(.k-primary:not(:disabled)) {
  border-color: var(--k-accent);
  background: var(--k-accent);
  color: var(--k-on-accent);
}

:where(.k-primary:not(:disabled):hover) {
  background: var(--k-accent-hover);
}

:where(.k-danger:not(:disabled)) {
  color: var(--k-red);
}

:where(.k-danger:not(:disabled):hover) {
  border-color: var(--k-red);
  background: color-mix(in srgb, var(--k-red) 10%, transparent);
}

/* Small, icon and ghost buttons stay in the body font: they sit in dense rows where capitals would crowd. */
:where(.k-ghost, .k-small, .k-icon-button) {
  font: inherit;
  letter-spacing: normal;
  text-transform: none;
  translate: none;
  scale: none;
  transition-property: background-color, border-color, color, box-shadow;
}

:where(.k-ghost) {
  border-color: transparent;
  background: transparent;
  color: var(--k-muted);
  box-shadow: none;
}

:where(.k-ghost:not(:disabled):hover) {
  background: var(--k-raised);
  color: var(--k-text);
  box-shadow: none;
}

:where(.k-ghost:not(:disabled):active) {
  background: var(--k-hover);
  box-shadow: none;
}

:where(.k-small) {
  height: 24px;
  padding: 0 8px;
  font-size: var(--k-text-sm);
}

:where(.k-icon-button) {
  width: 24px;
  height: 24px;
  padding: 0;
}

:where(.k-small:not(:disabled):hover, .k-icon-button:not(:disabled):hover) {
  translate: none;
}

:where(input:not([type='checkbox'], [type='radio'], [type='range'], [type='color'], [type='file']), textarea, select) {
  min-width: 0;
  height: var(--k-control);
  padding: 0 8px;
  border: 1px solid var(--k-border);
  border-radius: var(--k-radius);
  background: var(--k-bg);
  color: var(--k-text);
  box-shadow: var(--k-shadow-sunken);
  font: inherit;
  outline: none;
}

:where(textarea) {
  height: auto;
  padding: 6px 8px;
  line-height: 1.45;
}

:where(input:focus, textarea:focus, select:focus) {
  border-color: var(--k-accent);
}

:where(input:read-only, textarea:read-only) {
  box-shadow: none;
}

:where(::placeholder) {
  color: var(--k-faint);
}

:where(input[type='checkbox'], input[type='radio'], input[type='range'], progress, meter) {
  accent-color: var(--k-accent);
}

:where(label:has(> input:not(:disabled)), summary, select:not(:disabled), input[type='checkbox']:not(:disabled), input[type='radio']:not(:disabled)) {
  cursor: pointer;
}

/* A switch: <input type="checkbox" role="switch" class="k-switch">. Square, like Kothar's. */
:where(.k-switch) {
  appearance: none;
  position: relative;
  flex-shrink: 0;
  width: 34px;
  height: 20px;
  margin: 0;
  border: 1px solid var(--k-border);
  border-radius: var(--k-radius-sm);
  background: var(--k-hover);
  box-shadow: var(--k-shadow-sunken);
  cursor: pointer;
  transition: background-color var(--k-fast) var(--k-ease), border-color var(--k-fast) var(--k-ease);
}

:where(.k-switch)::before {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: 1px;
  background: var(--k-muted);
  box-shadow: var(--k-shadow-raised);
  transition: translate var(--k-fast) var(--k-ease), background-color var(--k-fast) var(--k-ease);
}

:where(.k-switch:checked) {
  border-color: var(--k-accent);
  background: var(--k-accent);
}

:where(.k-switch:checked)::before {
  translate: 14px 0;
  background: var(--k-on-accent);
}

:where(.k-switch:disabled) {
  opacity: 0.5;
  cursor: default;
}

/* A card: a group of rows or any content, as a Settings group. */
:where(.k-card) {
  display: flex;
  flex-direction: column;
  padding: var(--k-space-3) 14px;
  border: 1px solid var(--k-border);
  border-radius: var(--k-radius-lg);
  background: var(--k-elevated);
  box-shadow: var(--k-shadow-raised);
}

:where(.k-card:has(> .k-row)) {
  padding-block: 0;
}

:where(.k-card + .k-card) {
  margin-top: var(--k-space-3);
}

/* A row: an optional icon, a title with a muted subtitle under it, and whatever goes at its end (a switch, a button,
   a badge). Rows in a card are split by hairlines. A long title wraps at word boundaries; the subtitle wraps under it. */
:where(.k-row) {
  display: flex;
  align-items: center;
  gap: var(--k-space-3);
  min-height: 44px;
  padding: 10px 0;
}

:where(.k-row + .k-row) {
  border-top: 1px solid var(--k-border);
}

:where(.k-row-text) {
  display: flex;
  flex: 1 1 160px;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  overflow-wrap: break-word;
}

:where(.k-row-subtitle) {
  color: var(--k-muted);
  font-size: var(--k-text-sm);
}

:where(.k-row > .k-icon) {
  color: var(--k-muted);
}

/* A badge: a short word beside a name, in mono capitals. Tones: k-accent, k-green, k-amber, k-red. */
:where(.k-badge) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  border: 1px solid var(--k-border);
  border-radius: var(--k-radius-sm);
  color: var(--k-muted);
  font: var(--k-weight-semibold) var(--k-text-xs) / 1.3 var(--k-mono);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  white-space: nowrap;
}

:where(.k-badge.k-accent) {
  --k-tone: var(--k-accent);
}

:where(.k-badge.k-green) {
  --k-tone: var(--k-green);
}

:where(.k-badge.k-amber) {
  --k-tone: var(--k-amber);
}

:where(.k-badge.k-red) {
  --k-tone: var(--k-red);
}

:where(.k-badge:is(.k-accent, .k-green, .k-amber, .k-red)) {
  color: var(--k-tone);
  border-color: color-mix(in srgb, var(--k-tone) 45%, var(--k-border));
  background: color-mix(in srgb, var(--k-tone) 8%, transparent);
}

/* A bar for how full or how far, as Kothar's Meter: <div class="k-meter" role="meter" aria-label="Storage"
   aria-valuenow="30" style="--k-value: 0.3"></div>, filling to --k-value (0 to 1). Tones: k-amber, k-red, k-faint;
   k-small makes it 4 px. Without --k-value add k-indeterminate: a band slides across while a job runs. */
:where(.k-meter) {
  --k-tone: var(--k-accent);
  position: relative;
  display: block;
  height: 6px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--k-raised);
}

:where(.k-meter.k-small) {
  height: 4px;
}

:where(.k-meter.k-amber) {
  --k-tone: var(--k-amber);
}

:where(.k-meter.k-red) {
  --k-tone: var(--k-red);
}

:where(.k-meter.k-faint) {
  --k-tone: var(--k-faint);
}

:where(.k-meter)::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: var(--k-tone);
  transform-origin: left;
  transform: scaleX(clamp(0, var(--k-value, 0), 1));
  transition: transform var(--k-base) var(--k-ease), background-color var(--k-fast) var(--k-ease);
}

:where(.k-meter.k-indeterminate)::after {
  width: 33.333%;
  transform: none;
  animation: k-indeterminate 1.2s steps(24) infinite;
}

@keyframes k-indeterminate {
  from {
    translate: -100%;
  }
  to {
    translate: 300%;
  }
}

/* An empty state: centred and quiet, an optional icon over a line or two. */
:where(.k-empty) {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 32px var(--k-space-4);
  color: var(--k-muted);
  text-align: center;
}

:where(.k-empty > :is(strong, .k-empty-title)) {
  color: var(--k-text);
  font-weight: var(--k-weight-semibold);
}

:where(.k-empty > p) {
  margin: 0;
  max-width: 40ch;
}

:where(.k-empty > .k-icon) {
  width: 20px;
  height: 20px;
  margin-bottom: 2px;
  color: var(--k-faint);
}

/* A section label: Kothar's mono kicker, as over a sidebar group or a Settings section. */
:where(.k-label) {
  display: block;
  margin: var(--k-space-4) 0 var(--k-space-2);
  color: var(--k-faint);
  font: var(--k-weight-semibold) var(--k-text-xs) / 1.3 var(--k-mono);
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

:where(body > .k-label:first-child) {
  margin-top: 0;
}

/* An icon: <span class="k-icon" data-icon="brain"></span>, any of Kothar's, drawn in the text's colour. */
:where(.k-icon) {
  display: inline-block;
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  vertical-align: -3px;
  background-color: currentColor;
  -webkit-mask: var(--k-icon) center / contain no-repeat;
  mask: var(--k-icon) center / contain no-repeat;
}

@media (prefers-reduced-motion: reduce) {
  :where(*, ::before, ::after) {
    transition-duration: 0ms !important;
  }

  :where(button, .k-button):where(:hover, :active) {
    translate: none;
    scale: none;
  }

  :where(.k-meter.k-indeterminate)::after {
    animation: none;
  }
}
`

/** An icon's path as an SVG data URL, drawn as Kothar draws it: a 16 × 16 outline, 1.4 px lines with round ends. */
export const iconUrl = (path: string) =>
  `url("data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='black' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round'><path d='${path}'/></svg>`,
  )}")`

/** One rule per icon, giving .k-icon[data-icon=<name>] its mask. */
export const ICON_CSS = Object.entries(ICON_PATHS)
  .map(([name, path]) => `:where(.k-icon[data-icon='${name}']) { --k-icon: ${iconUrl(path)}; }`)
  .join('\n')

/** The layer order, then the kit's styles in the kothar layer. */
export const KIT_CSS = `@layer theme, base, kothar, components, utilities;\n@layer kothar {\n${BASE}\n${ICON_CSS}\n}\n`
