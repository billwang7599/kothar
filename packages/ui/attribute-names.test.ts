// @vitest-environment jsdom
import { build } from 'rolldown'
import * as whole from 'property-information'
import { expect, test } from 'vitest'
import { attributeNames, CODE } from './attribute-names.ts'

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
// Everything else Markdown gives an attribute: links, pictures, lists, tasks, tables, code, footnotes.
const TEXTS = [
  '[a link](https://example.com "its title") and ![a picture](a.png "a title") and https://example.com',
  '3. three\n4. four\n\n- [x] done\n- [ ] not done\n  - nested\n\n1. one',
  '| left | middle | right |\n|:--|:-:|--:|\n| a | b | c |',
  '```ts title="x"\nconst a = 1\n```\n\n> quote  \n> break\n\n# heading\n\n~~gone~~ `code`\n\n---',
  'A claim[^1] and again[^1] and more[^note].\n\n[^1]: Its source.\n[^note]: Another.',
  'Broken math: $\\frac{1}{$ and good: $a^2 + \\text{b}$ and $\\color{red} x$',
]
const ENTRY = `
  import { unified } from 'unified'
  import remarkParse from 'remark-parse'
  import { remarkGfmRead, remarkMathRead } from './src/remark-read.ts'
  import remarkRehype from 'remark-rehype'
  import rehypeKatex from 'rehype-katex'
  import { Fragment, jsx, jsxs } from 'react/jsx-runtime'
  import { renderToStaticMarkup } from 'react-dom/server'
  import { toJsxRuntime } from 'hast-util-to-jsx-runtime'
  const processor = unified().use(remarkParse).use(remarkGfmRead).use(remarkMathRead).use(remarkRehype).use(rehypeKatex, { throwOnError: false })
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

test('Markdown and math draw the same with the few names as with the whole library', async () => {
  const [long, short] = await Promise.all([built([]), built([attributeNames()])])
  // The short one is in use, or the comparison says nothing.
  expect(long.size - short.size).toBeGreaterThan(30_000)
  for (const formula of FORMULAS) {
    const drawn = short.draw(`$$\n${formula}\n$$`)
    expect(drawn).toContain('<svg')
    expect(drawn).toBe(long.draw(`$$\n${formula}\n$$`))
  }
  for (const text of TEXTS) expect(short.draw(text)).toBe(long.draw(text))
  expect(short.draw(String.raw`$\cancel{5}$`)).toContain('stroke-width=')
  expect(short.draw(String.raw`$\sqrt{5}$`)).toContain('viewBox=')
  expect(short.draw(TEXTS[4]!)).toContain('aria-describedby="footnote-label"')
})

// So an attribute a plugin of Kothar's starts to set (as dir and ariaLabel are) comes out right too.
test('every HTML and aria name, and any data name, gets the name React knows it by', async () => {
  const few = (await import(`data:text/javascript,${encodeURIComponent(CODE)}`)) as typeof whole
  const drawn = (from: typeof whole, name: string) => {
    const info = from.find(from.html, name)
    return info.space ? (from.hastToReact[info.property] ?? info.property) : info.attribute
  }
  const names = [...Object.keys(whole.html.property), 'dataFileRef', 'dataLine', 'data-footnote-ref', 'dataFootnoteBackref']
  expect(names.length).toBeGreaterThan(200)
  // Microdata, RDFa, plugin and XML names: nothing Markdown makes.
  const never = names.filter((name) => /^(classId|dataType|itemId|typeOf|x(Link|ml))/.test(name))
  expect(names.filter((name) => !never.includes(name) && drawn(few, name) !== drawn(whole, name))).toEqual([])
})
