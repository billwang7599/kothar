// @vitest-environment jsdom
import { build } from 'rolldown'
import { expect, test } from 'vitest'
import { svgNames } from './svg-names.ts'

// Every kind of SVG KaTeX draws: roots, stretched arrows and braces, accents, lines, boxes, delimiters, phase angles.
const FORMULAS = [
  String.raw`\sqrt{x} \sqrt[3]{\frac{a}{\frac{b}{\frac{c}{d}}}}`,
  String.raw`\overbrace{a+b}^{n} \underbrace{c+d}_{m} \overgroup{AB} \undergroup{AB}`,
  String.raw`\overrightarrow{AB} \overleftrightarrow{AB} \xrightarrow[below]{above} \xleftrightarrow{abc} \xmapsto{x} \xhookrightarrow{y}`,
  String.raw`\widehat{abc} \widetilde{abc} \vec{v} \overline{x} \utilde{AB} \widecheck{ab}`,
  String.raw`\cancel{5} \bcancel{5} \xcancel{ABC} \sout{abc} \boxed{x^2} \fbox{y} \angl{n}`,
  String.raw`\left( \begin{matrix} a \\ b \\ c \\ d \\ e \\ f \end{matrix} \right) \left\{ \begin{array}{c} a \\ b \\ c \\ d \end{array} \right.`,
  String.raw`\phase{-78^\circ} \oiint \begin{CD} A @>a>> B \\ @VbVV @AAcA \\ C @= D \end{CD}`,
]
const ENTRY = `
  import { unified } from 'unified'
  import remarkParse from 'remark-parse'
  import { remarkMathRead } from './src/remark-read.ts'
  import remarkRehype from 'remark-rehype'
  import rehypeKatex from 'rehype-katex'
  import { Fragment, jsx, jsxs } from 'react/jsx-runtime'
  import { renderToStaticMarkup } from 'react-dom/server'
  import { toJsxRuntime } from 'hast-util-to-jsx-runtime'
  const processor = unified().use(remarkParse).use(remarkMathRead).use(remarkRehype).use(rehypeKatex, { throwOnError: true })
  export const draw = (text) => renderToStaticMarkup(toJsxRuntime(processor.runSync(processor.parse(text)), { Fragment, jsx, jsxs, ignoreInvalidStyle: true }))
`

/** Markdown with math, drawn by the code a build makes: the window's own way there, through the browser's parser. */
async function built(plugins: unknown[]) {
  const { output } = await build({
    input: 'entry',
    cwd: import.meta.dirname,
    write: false,
    platform: 'browser',
    transform: { define: { 'process.env.NODE_ENV': '"production"' } },
    output: { format: 'iife', name: 'made', codeSplitting: false },
    plugins: [
      ...(plugins as never[]),
      { name: 'entry', resolveId: (id) => (id === 'entry' ? `${import.meta.dirname}/entry.js` : null), load: (id) => (id.endsWith('ui/entry.js') ? ENTRY : null) },
    ],
  })
  const { draw } = new Function(`${output[0].code}; return made`)() as { draw: (text: string) => string }
  return { draw, size: output[0].code.length }
}

test("KaTeX's SVGs draw the same with the short table of names as with the whole one", async () => {
  const [whole, short] = await Promise.all([built([]), built([svgNames()])])
  // The short one is in use, or the comparison says nothing.
  expect(whole.size - short.size).toBeGreaterThan(8_000)
  for (const formula of FORMULAS) {
    const drawn = short.draw(`$$\n${formula}\n$$`)
    expect(drawn).toContain('<svg')
    expect(drawn).toBe(whole.draw(`$$\n${formula}\n$$`))
  }
  expect(short.draw(String.raw`$\cancel{5}$`)).toContain('stroke-width=')
  expect(short.draw(String.raw`$\sqrt{5}$`)).toContain('viewBox=')
})
