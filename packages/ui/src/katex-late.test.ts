// @vitest-environment jsdom
import { Fragment, jsx, jsxs } from 'react/jsx-runtime'
import { renderToStaticMarkup } from 'react-dom/server'
import { toJsxRuntime } from 'hast-util-to-jsx-runtime'
import katex from 'katex'
import rehypeKatex from 'rehype-katex'
import { afterEach, expect, test, vi } from 'vitest'
import drawMath from './katex-late.ts'
import { KATEX_OPTIONS } from './math.ts'

type Hast = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: Hast[] }
type Step = (options: typeof KATEX_OPTIONS) => (tree: Hast, file: { message: () => void }) => void

const el = (tagName: string, className: string[], children: Hast[]): Hast => ({ type: 'element', tagName, properties: { className }, children })
const text = (value: string): Hast => ({ type: 'text', value })

// A formula each way Markdown makes one, with ordinary code and nested elements around it.
const tree = (tex: string): Hast => ({
  type: 'root',
  children: [
    text('before '),
    el('p', [], [text('so '), el('code', ['language-math', 'math-inline'], [text(tex)]), text(' grows')]),
    el('pre', [], [el('code', ['language-math', 'math-display'], [text(tex)])]),
    el('ul', [], [el('li', [], [el('pre', [], [el('code', ['language-math'], [text(`${tex}\n`)])]), el('code', ['language-math'], [text(tex)])])]),
    el('pre', [], [el('code', ['language-ts'], [text('const x = 1')])]),
    el('pre', [], []),
  ],
})

function html(step: unknown, tex: string) {
  const root = tree(tex)
  ;(step as Step)(KATEX_OPTIONS)(root, { message: () => {} })
  return renderToStaticMarkup(toJsxRuntime(root as never, { Fragment, jsx, jsxs, ignoreInvalidStyle: true }))
}

afterEach(() => vi.restoreAllMocks())

test.each([
  'x^2 + y_1',
  '\\frac{1}{\\sqrt{1 + \\sqrt[3]{x}}} \\le \\left( \\sum_{i=0}^{n} i \\right)',
  '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}',
  '\\begin{cases} 1 & x < 0 \\\\ 0 & \\text{if } x \\ge 0 \\end{cases}',
  '\\begin{array}{c|c} a & b \\\\ \\hline c & d \\end{array}',
  '\\underbrace{a + b}_{c} \\overrightarrow{AB} \\widehat{xyz} \\boxed{q} \\cancel{z}',
  '\\color{red} x \\quad \\textcolor{#00f}{y} \\hspace{2em} \\rule{1em}{2pt}',
  '\\mathbb{R} \\mathcal{L} \\mathfrak{g} \\operatorname{rank} \\not= \\tag{3}',
  'a < b & "c" > \'d\'',
  '\\frac{1}{',
  '\\nosuchcommand{x}',
  '\\href{https://example.com}{x}',
  '日本語 \\text{é ü}',
  '',
])('a formula draws exactly as rehype-katex draws it: %s', (tex) => {
  expect(html(drawMath, tex)).toBe(html(rehypeKatex, tex))
})

test('a formula KaTeX throws on shows its source in the error colour, and the rest of the text still draws', () => {
  vi.spyOn(katex, 'renderToString').mockImplementation(() => {
    throw new TypeError('no such luck')
  })
  const drawn = html(drawMath, 'x^2')
  expect(drawn).toBe(html(rehypeKatex, 'x^2'))
  expect(drawn).toContain('<span class="katex-error" style="color:var(--red)" title="TypeError: no such luck">x^2</span>')
  expect(drawn).toContain('const x = 1')
})
