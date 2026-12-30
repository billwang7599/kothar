import './katex.css'
import katex, { type KatexOptions } from 'katex'
import type rehypeKatex from 'rehype-katex'

type Hast = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: Hast[] }

/** KaTeX's HTML as the tree Markdown is drawn from. Attributes keep the names they're written with. */
const fromDom = (nodes: NodeListOf<ChildNode>): Hast[] =>
  [...nodes].map((node) => {
    if (!(node instanceof Element)) return { type: 'text', value: node.nodeValue ?? '' }
    const properties = Object.fromEntries(
      [...node.attributes].map(({ name, value }) => (name === 'class' ? ['className', value.split(/\s+/).filter(Boolean)] : [name, value])),
    )
    return { type: 'element', tagName: node.localName, properties, children: fromDom(node.childNodes) }
  })

const textOf = (node: Hast): string => node.value ?? (node.children ?? []).map(textOf).join('')

function draw(tex: string, options: KatexOptions): Hast[] {
  const template = document.createElement('template')
  try {
    template.innerHTML = katex.renderToString(tex, options)
  } catch (error) {
    // KaTeX shows what it can't read by itself, but a few inputs still make it throw: those look the same.
    const properties = { className: ['katex-error'], style: `color:${options.errorColor}`, title: String(error) }
    return [{ type: 'element', tagName: 'span', properties, children: [{ type: 'text', value: tex }] }]
  }
  return fromDom(template.content.childNodes)
}

/**
 * Draws a text's formulas with KaTeX, and brings KaTeX's styles (katex.css): what markdown.tsx loads late, the first
 * time a text has math. It does what rehype-katex does for Kothar's Markdown, where a formula is always `code` with
 * text in it, without that library's general HTML readers and writers (~8 KB). katex-late.test.ts compares the two.
 */
function drawMath(options: KatexOptions) {
  const walk = (parent: Hast) => {
    parent.children = parent.children?.flatMap((node) => {
      // A display formula, and a ```math block, is a <pre> around its <code>.
      const block = node.tagName === 'pre'
      const classes = (block ? node.children?.[0] : node)?.properties?.className
      const has = (name: string) => Array.isArray(classes) && classes.includes(name)
      const display = has('math-display') || (block && has('language-math'))
      if (display || has('math-inline') || has('language-math')) return draw(textOf(node), { ...options, displayMode: display })
      if (node.children) walk(node)
      return [node]
    })
  }
  return walk
}

export default drawMath as unknown as typeof rehypeKatex
