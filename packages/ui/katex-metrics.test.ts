// The build packs KaTeX's letter sizes; math must come out as with the table KaTeX wrote.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import katex from 'katex'
import { expect, test } from 'vitest'
import { findMetrics, pack, packKatex, unpack } from './katex-metrics.ts'

const code = readFileSync(join(dirname(createRequire(import.meta.url).resolve('katex')), 'katex.mjs'), 'utf8')

test('every letter of every font keeps its exact sizes', () => {
  const { metrics } = findMetrics(code)
  expect(Object.keys(metrics)).toContain('Main-Regular')
  expect(unpack(pack(metrics))).toEqual(metrics)
})

test('KaTeX with the packed table draws the same math', async () => {
  const packed = packKatex(code)
  expect(packed.length).toBeLessThan(code.length - 50_000)
  const { default: built } = (await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(packed).toString('base64')}`)) as { default: typeof katex }
  for (const math of ['\\frac{a}{b} + \\sqrt[3]{x^2}', '\\int_0^\\infty e^{-x}\\,dx', '\\mathbb{R} \\mathcal{L} \\mathfrak{g}', '\\left(\\begin{matrix}1&2\\\\3&4\\end{matrix}\\right)', '\\widehat{abc} \\text{né}']) {
    expect(built.renderToString(math)).toBe(katex.renderToString(math))
  }
})
