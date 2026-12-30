import type { ComponentType, CSSProperties, Key, ReactElement, ReactNode } from 'react'
import { Fragment, jsx, jsxs } from 'react/jsx-runtime'
import { find, hastToReact, html, svg } from 'property-information'

/** A node of the HTML tree Markdown becomes (hast), as loosely as this reads it. */
export type HtmlNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HtmlNode[] }
type Components = Record<string, ComponentType<never> | string | undefined>

/** An inline style as React takes it. The only ones here are KaTeX's (`height:0.8em;vertical-align:-0.2em`): no quotes, comments or URLs. */
export function styleObject(style: string): CSSProperties {
  const out: Record<string, string> = {}
  for (const part of style.split(';')) {
    const at = part.indexOf(':')
    const name = part.slice(0, Math.max(at, 0)).trim().toLowerCase()
    const value = part.slice(at + 1).trim()
    if (name && value) out[name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())] = value
  }
  return out
}

const TABLE_PARTS = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr'])

function draw(node: HtmlNode, components: Components, schema: typeof html, key?: Key): ReactNode {
  if (node.type === 'text') return node.value
  if (node.type !== 'element' && node.type !== 'root') return undefined
  const tag = node.tagName
  if (tag === 'svg') schema = svg
  const type = tag === undefined ? Fragment : ((Object.hasOwn(components, tag) && components[tag]) || tag)
  const props: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(node.properties ?? {})) {
    if (value === null || value === undefined || Number.isNaN(value)) continue
    const info = find(schema, name)
    const shown = Array.isArray(value) ? value.join(' ') : value
    if (name === 'align' && (tag === 'td' || tag === 'th')) continue
    if (name === 'style') props.style = styleObject(String(value))
    else props[info.space ? hastToReact[info.property] || info.property : info.attribute] = shown
  }
  if ((tag === 'td' || tag === 'th') && node.properties?.align) props.style = { textAlign: node.properties.align }
  // Each element is keyed by its tag and how many came before it, so a paragraph added above a table leaves the table be.
  const counts: Record<string, number> = {}
  const children: ReactNode[] = []
  for (const child of node.children ?? []) {
    const name = child.tagName
    const drawn = draw(child, components, schema, name && `${name}-${(counts[name] = (counts[name] ?? -1) + 1)}`)
    // React warns about any blank text between a table's parts.
    if (drawn !== undefined && !(typeof drawn === 'string' && tag && TABLE_PARTS.has(tag) && !drawn.trim())) children.push(drawn)
  }
  if (typeof type !== 'string' && type !== Fragment) props.node = node
  const many = children.length > 1
  if (many || children[0]) props.children = many ? children : children[0]
  return (many ? jsxs : jsx)(type as never, props, key)
}

/**
 * The HTML tree as React elements, with a component in place of the tags that have one (given its `node` too). It's
 * hast-util-to-jsx-runtime without the parts Markdown has no use for: MDX, dev-mode positions, a CSS parser with its error
 * reports, ~9 kB of launch code. markdown-processor.test.tsx holds the two to the same output.
 */
export const drawTree = (root: HtmlNode, components: Components) => draw(root, components, html) as ReactElement
