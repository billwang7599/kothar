import { afterEach, expect, it, vi } from 'vitest'
import { CUT_NOTE, cutTree, MAX_NODES, parseNodes, parseSnapshot } from './big-page.ts'
import { AXCache, type AXNode, format, type FrameTree, Refs, render } from './snapshot.ts'

afterEach(() => vi.restoreAllMocks())

const node = (nodeId: string, parentId: string | undefined, role: string, name: string, childIds: string[] = []): AXNode => ({
  nodeId, ...(parentId && { parentId }), role: { value: role }, name: { value: name }, childIds, backendDOMNodeId: Number(nodeId),
  properties: role === 'RootWebArea' ? [{ name: 'url', value: { value: 'https://shop.test/' } }] : role === 'link' ? [{ name: 'url', value: { value: `https://shop.test/${nodeId}` } }] : [],
})
// A page of links, each with its text. Chrome gives nodes level by level, not in the page's order.
const page = (links: number): AXNode[] => {
  const ids = Array.from({ length: links }, (_, i) => String(10 + i * 2))
  return [
    node('1', undefined, 'RootWebArea', 'Shop', ids),
    ...ids.map((id, i) => node(id, '1', 'link', `Item ${i}`, [String(Number(id) + 1)])),
    ...ids.map((id, i) => node(String(Number(id) + 1), id, 'StaticText', `Item ${i}`)),
  ]
}
const shown = (tree: FrameTree, more: object = {}) => format(render(tree, { refs: new Refs(), ...more }))

it("parses a long answer a slice at a time, letting others in between, into what parsing it whole gives", async () => {
  const nodes = page(300)
  // What could be taken for the start of a node, in a name.
  nodes[5]!.name = { value: 'a,{"nodeId":"9"},{' }
  const json = JSON.stringify({ nodes })
  const parse = vi.spyOn(JSON, 'parse')
  let turns = 0
  let going = true
  const count = () => void (going && (turns++, setImmediate(count)))
  setImmediate(count)
  const read = await parseNodes(json, 2000)
  going = false
  expect(Math.max(...parse.mock.calls.map(([text]) => String(text).length))).toBeLessThan(2500)
  expect(turns).toBeGreaterThan(10)
  expect(read).toEqual(nodes)
  // Short, or laid out some other way: whole.
  expect(await parseNodes(json)).toEqual(nodes)
  expect(await parseNodes(JSON.stringify({ more: 1, nodes }), 2000)).toEqual(nodes)
  expect(await parseNodes('{"nodes":[]}', 1)).toEqual([])
})

it("takes from a long layout answer only what a read uses, the same as parsing it whole", async () => {
  const doc = (n: number, frames?: object, scroll?: object) => ({
    documentURL: 1, title: 2, frameId: 3, contentWidth: 800,
    nodes: { parentIndex: Array(n).fill(0), backendNodeId: Array.from({ length: n }, (_, i) => i + 1), ...(frames && { contentDocumentIndex: frames }), attributes: Array(n).fill([]) },
    layout: { nodeIndex: Array.from({ length: n }, (_, i) => i), styles: Array(n).fill([]), bounds: Array.from({ length: n }, (_, i) => [0, i * 1.5, 1e-7, -4]), text: [], stackingContexts: { index: [] } },
    textBoxes: { layoutIndex: [1], bounds: [[9, 9, 9, 9]], start: [0], length: [1] },
    ...scroll,
  })
  const whole = { documents: [doc(50, { index: [7], value: [1] }, { scrollOffsetX: 0, scrollOffsetY: 312.5 }), doc(3), doc(0)], strings: ['"backendNodeId":[1]', '],"strings":[', '{"documentURL":'] }
  const used = ({ nodes, layout, scrollOffsetX = 0, scrollOffsetY = 0 }: any) => ({
    nodes: { backendNodeId: nodes.backendNodeId, ...(nodes.contentDocumentIndex && { contentDocumentIndex: nodes.contentDocumentIndex }) },
    layout: { nodeIndex: layout.nodeIndex, bounds: layout.bounds }, scrollOffsetX, scrollOffsetY,
  })
  const clean = { ...whole, strings: ['Shop'] }
  expect(await parseSnapshot(JSON.stringify(clean), 10)).toEqual({ documents: clean.documents.map(used) })
  // A page's own text that looks like the answer's layout changes nothing.
  expect((await parseSnapshot(JSON.stringify(whole), 10)).documents.map(used)).toEqual(whole.documents.map(used))
  // Another layout: parsed whole.
  expect(await parseSnapshot('{"documents":[{"other":1}],"strings":[]}', 10)).toEqual({ documents: [{ other: 1 }], strings: [] })
})

it('gives a page that fits back as it is, and of a bigger one its first nodes in the page\'s order', async () => {
  const tree: FrameTree = { session: '', nodes: page(10) }
  const same = await cutTree(tree, {}, 21)
  expect(same).toEqual({ tree, cut: false })
  expect(same.tree).toBe(tree)
  const { tree: part, cut } = await cutTree(tree, {}, 7)
  expect(cut).toBe(true)
  expect(part.nodes).toHaveLength(7)
  expect(shown(part, { cut })).toEqual(shown(tree).slice(0, 3))
})

it('of a page too big, still reads any one element, or only what is on screen, wherever it is', async () => {
  const tree: FrameTree = { session: '', nodes: page(10) }
  const last = { session: '', backendNodeId: 28 }
  const one = await cutTree(tree, { scope: last }, 5)
  expect(one.cut).toBe(false)
  // The link's address is still shortened by the page's.
  expect(shown(one.tree, { scope: last })).toEqual(['- link "Item 9" [e1] /28'])
  const inView = (_session: string, id: number) => id === 1 || id >= 26
  const screen = await cutTree(tree, { inView }, 5)
  expect(screen.cut).toBe(false)
  expect(shown(screen.tree, { inView })).toEqual(['- link "Item 8" [e1] /26', '- link "Item 9" [e2] /28'])
  // One that isn't there finds nothing, as on any page.
  const gone = { session: '', backendNodeId: 999 }
  expect(shown((await cutTree(tree, { scope: gone }, 5)).tree, { scope: gone })).toEqual([])
})

it("counts a frame's nodes in its place, and leaves out the text boxes under a text", async () => {
  const outer = [node('1', undefined, 'RootWebArea', 'Shop', ['2', '4']), node('2', '1', 'Iframe', 'Pay'), node('4', '1', 'link', 'After', ['5']), node('5', '4', 'StaticText', 'After', ['6']), node('6', '5', 'InlineTextBox', 'After')]
  const tree: FrameTree = { session: '', nodes: outer, children: new Map([[2, { session: 'C', nodes: page(2) }]]) }
  // The page, its <iframe>, the frame's five, the link and its text: nine, without the text box.
  const fits = await cutTree(tree, {}, 9)
  expect(fits.cut).toBe(false)
  expect(shown(fits.tree)).toEqual(shown(tree))
  const { tree: part, cut } = await cutTree(tree, {}, 5)
  expect(cut).toBe(true)
  expect(shown(part)).toEqual(['- iframe "Pay"', '  - link "Item 0" [e1] /10'])
})

it('of a cut tree, reads again only parts it has whole', async () => {
  const { tree } = await cutTree({ session: '', nodes: page(10) }, {}, 7)
  const kept = new AXCache(tree.nodes, true)
  const parts = { deep: [], shallow: [], own: [] }
  expect(kept.holds({ ...parts, deep: ['10'], own: ['11'] })).toBe(true)
  // The page's own node has children that were left out.
  expect(kept.holds({ ...parts, shallow: ['1'] })).toBe(false)
  expect(kept.holds({ ...parts, deep: ['1'] })).toBe(false)
})

it('says where it stopped in one line', () => {
  expect(CUT_NOTE).not.toContain('\n')
  expect(CUT_NOTE).toContain(MAX_NODES.toLocaleString('en-US'))
})
