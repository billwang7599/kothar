import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'

const css = readFileSync(join(import.meta.dirname, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

test('a row in a gliding list darkens one step while held, at once, unless its ⋯ is the one pressed (INTERACTIONS.md [03])', () => {
  const rule = /:where\(\[data-glide-row\]:active:not\(:has\(\[data-more-button\]:active\)\)\)\s*\{([^}]*)\}/.exec(css)
  expect(rule).not.toBeNull()
  expect(rule![1]).toMatch(/background-color:\s*color-mix\(in srgb, var\(--text\) 7%, transparent\)/)
  expect(rule![1]).toMatch(/transition-duration:\s*0ms/)
})

test("Firefox, which draws no scrollbar gutter, gives the sidebar's list the same 14 px on its right as padding (N-16)", () => {
  const block = /@supports not selector\(::-webkit-scrollbar\)\s*\{\s*nav\[data-reorder\]\s*\{([^}]*)\}/.exec(css)
  expect(block).not.toBeNull()
  expect(block![1]).toMatch(/padding-right:\s*14px/)
  // Where ::-webkit-scrollbar works (Chromium, WebKit), the gutter itself is 14 px, so both stop rows at the same place.
  expect(css).toMatch(/\.scroll-inset::-webkit-scrollbar\s*\{[^}]*width:\s*14px/)
})

test('a mouse-driven scroll-inset box always draws its clear scrollbar, so WebKit keeps the 14 px a stable gutter would', () => {
  const supported = css.slice(css.indexOf('@supports selector(::-webkit-scrollbar)'), css.indexOf('@supports not selector(::-webkit-scrollbar)'))
  // Not on touch: there the phone's own scrollbar takes no room, and touch.css pads for it.
  expect(supported).toMatch(/@media not \(pointer: coarse\)\s*\{\s*\.scroll-inset\s*\{\s*overflow-y:\s*scroll;/)
  expect(supported).toMatch(/\.scroll-inset::-webkit-scrollbar-track\s*\{[^}]*background:\s*transparent/)
})

test('Firefox keeps the same room in every scroll-inset box, its own scrollbar included, so one that always shows never adds to it', () => {
  const at = css.indexOf('.scroll-inset:not(.grid, .overflow-auto)')
  const rule = css.slice(at, css.indexOf('@media (prefers-reduced-motion', at))
  // Only where ::-webkit-scrollbar isn't drawn, not on touch (touch.css pads there), and under the utilities' layer.
  expect(css.slice(0, at)).toMatch(/@layer base\s*\{\s*@supports not selector\(::-webkit-scrollbar\)\s*\{\s*@media not \(pointer: coarse\)\s*\{\s*$/)
  // The same px as the bars WebKit and Chromium draw.
  expect(rule).toMatch(/^[^{]*\{\s*--bar:\s*14px;\s*container-type:\s*inline-size/)
  expect(rule).toMatch(/&\.scroll-inset-tight\s*\{\s*--bar:\s*10px/)
  // The sidebar's list and Settings carry the room as padding, so they get none on top.
  expect(rule).toMatch(/&:is\(\[data-reorder\], \[class\*='supports-'\]\)\s*\{\s*--bar:\s*0px/)
  // 100cqi has the scrollbar in it and 100% doesn't: what the bar takes comes off the margin.
  expect(rule).toMatch(/margin-right:\s*calc\(var\(--bar\) - 100cqi \+ 100%\)/)
})

test('a switch shades one step under the pointer, off and on, from the stylesheet alone (N-08)', () => {
  const off = /\[role='switch'\]:enabled:hover\s*\{([^}]*)\}/.exec(css)
  expect(off![1]).toMatch(/--switch-off:\s*color-mix\(in srgb, var\(--faint\) 68%, transparent\)/)
  const on = /\[role='switch'\]\[data-state='checked'\]:enabled:hover\s*\{([^}]*)\}/.exec(css)
  expect(on![1]).toMatch(/background-color:\s*color-mix\(in srgb, var\(--accent\) 88%, black\)/)
  // At rest it's the faint grey at 50%, so hover is a step deeper.
  expect(css).toMatch(/--switch-off:\s*color-mix\(in srgb, var\(--faint\) 50%, transparent\)/)
})

test('an amber chip (Allow all, the shield on Allow all) takes the ink wash under the pointer and while open, as a shadow (N-03)', () => {
  const rule = /\[data-warning-chip\]:is\(:hover:not\(:disabled\), \[data-state='open'\]\)\s*\{([^}]*)\}/.exec(css)
  expect(rule).not.toBeNull()
  // A shadow, not a background, so the amber stays under it and nothing is laid out again.
  expect(rule![1]).toMatch(/box-shadow:\s*inset 0 0 0 99px color-mix\(in srgb, var\(--text\) 7%, transparent\)/)
})

test('the hover and held rules use runtime colours, never the build-only --color-* names, which draw nothing in the app', () => {
  for (const sel of [/\[data-glide-row\]:active/, /\[data-warning-chip\]/, /\[role='switch'\]\[data-state='checked'\]/]) {
    const at = css.search(sel)
    expect(at).toBeGreaterThan(-1)
    expect(css.slice(at, css.indexOf('}', at))).not.toMatch(/var\(--color-/)
  }
})
