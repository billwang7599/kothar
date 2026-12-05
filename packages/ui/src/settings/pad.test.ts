// Settings' side padding never collapses (DESIGN.md → Narrow widths): at 560 px, in a browser that reserves the
// 14 px scrollbar and in one that doesn't (Firefox, overlay scrollbars), text keeps at least 12 px to each edge.
// The page and both dialogs (work folder, extension setup) use these classes; the last test checks they still do.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { compile } from 'tailwindcss'
import { describe, expect, it } from 'vitest'
import { DIALOG_PAD, PAGE_PAD, SCROLLBAR } from './pad.ts'

const require = createRequire(import.meta.url)
const WEBKIT = 'supports-[selector(::-webkit-scrollbar)]:'

/** The px a side gets from `classes` at a width, with or without ::-webkit-scrollbar. Later rules win, in the order
 *  Tailwind writes them: plain, @supports, max-[600px], then @supports with max-[600px] (checked below). */
function side(classes: string, prop: 'pr' | 'pl', width: number, webkit: boolean): number {
  let best = { rank: -1, px: 0 }
  for (const token of classes.split(/\s+/)) {
    let rest = token
    let rank = 0
    if (rest.startsWith(WEBKIT)) {
      if (!webkit) continue
      rest = rest.slice(WEBKIT.length)
      rank += 1
    }
    if (rest.startsWith('max-[600px]:')) {
      if (width >= 600) continue
      rest = rest.slice('max-[600px]:'.length)
      rank += 2
    }
    const m = new RegExp(`^${prop}-(\\d+)$`).exec(rest)
    if (m && rank >= best.rank) best = { rank, px: Number(m[1]) }
  }
  return best.px + (prop === 'pr' && webkit ? SCROLLBAR : 0)
}

describe('Settings padding', () => {
  for (const [name, classes, wide, narrow] of [
    ['page', PAGE_PAD, 32, 16],
    ['dialog', DIALOG_PAD, 16, 16],
  ] as const) {
    it(`${name}: the same edge in every browser, and at least 12 px at 560 px`, () => {
      for (const webkit of [true, false]) {
        expect(side(classes, 'pl', 1280, webkit)).toBe(wide)
        expect(side(classes, 'pr', 1280, webkit)).toBe(wide)
        expect(side(classes, 'pl', 560, webkit)).toBe(narrow)
        expect(side(classes, 'pr', 560, webkit)).toBe(narrow)
        expect(side(classes, 'pr', 560, webkit)).toBeGreaterThanOrEqual(12)
      }
    })
  }

  it('every class is one Tailwind writes, in the order the resolver above assumes', async () => {
    const index = require.resolve('tailwindcss/index.css')
    const tw = await compile('@import "tailwindcss";', {
      base: dirname(index),
      loadStylesheet: async (id, base) => {
        const path = id === 'tailwindcss' ? index : require.resolve(id, { paths: [base] })
        return { content: readFileSync(path, 'utf8'), base: dirname(path), path }
      },
    })
    const tokens = `${PAGE_PAD} ${DIALOG_PAD}`.split(/\s+/)
    const css = tw.build(tokens)
    const at = (cls: string) => css.indexOf(`.${cls.replace(/[^\w-]/g, (c) => `\\${c}`)}`)
    for (const t of tokens) expect(at(t), t).toBeGreaterThan(-1)
    const order = ['pr-32', `${WEBKIT}pr-18`, 'max-[600px]:pr-16', `${WEBKIT}max-[600px]:pr-2`].map(at)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(css).toContain('@supports selector(::-webkit-scrollbar)')
  })

  it('the page and both dialogs use them', () => {
    const read = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8')
    expect(read('../settings.tsx')).toContain('${PAGE_PAD}')
    expect(read('./work-folder.tsx')).toContain('${DIALOG_PAD}')
    expect(read('./extensions.tsx')).toContain('${DIALOG_PAD}')
    // No hard-coded side padding left beside them.
    for (const f of ['../settings.tsx', './work-folder.tsx', './extensions.tsx'])
      expect(read(f)).not.toMatch(/scroll-inset[^"`]*\b(pr-2|pr-18)\b/)
  })
})
