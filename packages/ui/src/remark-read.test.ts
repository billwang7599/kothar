import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { expect, test } from 'vitest'
import { remarkGfmRead, remarkMathRead } from './remark-read.ts'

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

test('reads tables, task lists, strikethrough, autolinks, footnotes and math, as remark-gfm and remark-math did', () => {
  const processor = unified().use(remarkParse).use(remarkGfmRead).use(remarkMathRead, { singleDollarTextMath: true })
  const tree = processor.runSync(processor.parse(text)) as Node
  const seen = types(tree)
  for (const type of ['table', 'tableRow', 'tableCell', 'delete', 'link', 'footnoteReference', 'footnoteDefinition', 'inlineMath', 'math']) {
    expect(seen, type).toContain(type)
  }
  const items: Node[] = []
  const walk = (node: Node) => (node.type === 'listItem' ? items.push(node) : node.children?.forEach(walk))
  walk(tree)
  expect(items.map((item) => item.checked)).toEqual([true, false])
})

test('registers no Markdown writer, so mdast-util-to-markdown stays out of the window', () => {
  const processor = unified().use(remarkParse).use(remarkGfmRead).use(remarkMathRead)
  processor.freeze()
  const data = processor.data() as Record<string, unknown[] | undefined>
  expect(data.toMarkdownExtensions).toBeUndefined()
  expect(data.micromarkExtensions).toHaveLength(2)
  expect(data.fromMarkdownExtensions).toHaveLength(2)
})

test('a single $ is text unless asked for, as in remark-math', () => {
  const processor = unified().use(remarkParse).use(remarkMathRead, { singleDollarTextMath: false })
  const seen = types(processor.parse('costs $5 and $10') as Node)
  expect(seen).not.toContain('inlineMath')
})
