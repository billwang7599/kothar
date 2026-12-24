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
