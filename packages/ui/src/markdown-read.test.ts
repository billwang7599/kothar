import { expect, test } from 'vitest'
import { markdownExtensions, readMarkdown } from './markdown-read.ts'

type Node = { type: string; checked?: boolean | null; children?: Node[] }
const types = (node: Node, into = new Set<string>()) => {
  into.add(node.type)
  for (const child of node.children ?? []) types(child, into)
  return into
}

const text = [
  '| a | b |',
  '| - | - |',
  '| 1 | 2 |',
  '',
  '- [x] done',
  '- [ ] not yet',
  '',
  '~~gone~~ and https://kothar.sh and a note[^1]',
  '',
  '[^1]: The note.',
  '',
  'Inline $a_1$ and a block:',
  '',
  '$$',
  'E = mc^2',
  '$$',
].join('\n')
const GFM = ['table', 'tableRow', 'tableCell', 'delete', 'link', 'footnoteReference', 'footnoteDefinition']

test('reads tables, task lists, strikethrough, autolinks, footnotes and math, as remark-gfm and remark-math do', () => {
  const tree = readMarkdown(text, true) as Node
  const seen = types(tree)
  for (const type of [...GFM, 'inlineMath', 'math']) expect(seen, type).toContain(type)
  const items: Node[] = []
  const walk = (node: Node) => (node.type === 'listItem' ? items.push(node) : node.children?.forEach(walk))
  walk(tree)
  expect(items.map((item) => item.checked)).toEqual([true, false])
})

test('reads a $ as text unless math is asked for', () => {
  const seen = types(readMarkdown(text, false) as Node)
  for (const type of GFM) expect(seen, type).toContain(type)
  expect(seen).not.toContain('inlineMath')
  expect(seen).not.toContain('math')
})

test('the tables are built once, however many texts are read', () => {
  const [once, again] = [markdownExtensions(true), markdownExtensions(true)]
  expect(again.extensions).toHaveLength(2)
  again.extensions.forEach((table, i) => expect(table).toBe(once.extensions[i]))
  again.mdastExtensions.forEach((table, i) => expect(table).toBe(once.mdastExtensions[i]))
})
