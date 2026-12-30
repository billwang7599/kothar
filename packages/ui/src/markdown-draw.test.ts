import { expect, test } from 'vitest'
import styleToObject from 'style-to-object'
import katex from 'katex'
import { styleObject } from './markdown-draw.ts'

// Every style KaTeX writes for formulas that use its sizes, colours, struts, boxes and stretched parts, read as the CSS
// parser reads it.
test('reads every style KaTeX writes as a whole CSS parser does', () => {
  const formulas = [
    String.raw`\sqrt[3]{\frac{a}{b}} \overbrace{a+b}^{n} \xrightarrow[below]{above} \widehat{abc}`,
    String.raw`\color{#1e90ff} x \textcolor{red}{y} \colorbox{yellow}{$z$} \fcolorbox{red}{#fff}{w} \boxed{q}`,
    String.raw`\rule[2pt]{1em}{0.4pt} \kern{-1em} \raisebox{1pt}{a} \Huge{b} \mathbb{R} \cancel{5} \phase{-78^\circ}`,
    String.raw`\left( \begin{array}{c|c} a & b \\ \hline c & d \end{array} \right) \tag{1}`,
    String.raw`\frac{1}{`,
  ]
  const html = formulas.map((tex) => katex.renderToString(tex, { displayMode: true, throwOnError: false, errorColor: 'var(--red)' })).join('')
  const styles = new Set([...html.matchAll(/ style="([^"]*)"/g)].map((m) => m[1]!))
  expect(styles.size).toBeGreaterThan(30)
  for (const style of styles) {
    const whole: Record<string, string> = {}
    styleToObject(style, (name, value) => void (whole[name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())] = value))
    expect(styleObject(style), style).toEqual(whole)
  }
})

test('leaves out what is not a declaration', () => {
  expect(styleObject('')).toEqual({})
  expect(styleObject(' ; color ; :red; height: ; Width : 1em;')).toEqual({ width: '1em' })
})
