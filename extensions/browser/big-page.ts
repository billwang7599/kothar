// Reading a huge page without holding up the core, which has one event loop for every chat. A page of 340,000 nodes is
// 64 MB from Chrome: parsing it in one go took 540 ms of CPU and rendering it 530 more (kothar-ci). So Chrome's answers
// are parsed in slices, with everything else let in between, and what's rendered at once is at most MAX_NODES.
import { type AXNode, type FrameTree, frameOf, type RenderOptions } from './snapshot.ts'

// The most nodes one read shows. Rendering this many takes about 70 ms; the heaviest real pages measured (a long Hacker
// News thread, Python's docs) have 36,000 to 44,000, so they're always read whole.
export const MAX_NODES = 60_000
// What an agent hears when a read stopped there.
export const CUT_NOTE = `Cut after ${MAX_NODES.toLocaleString('en-US')} nodes: too big to read whole. For the rest, read a smaller part with ref or selector, or scroll there and use viewport.`

// How much text is parsed in one go (about 10 ms), and how many nodes are gone through in one.
const SLICE_CHARS = 1_000_000
const SLICE_NODES = 20_000

const letOthersIn = () => new Promise<void>((resolve) => setImmediate(resolve))

const HEAD = '{"nodes":['
const NODE = '{"nodeId":"'

/** The nodes in an Accessibility answer's text, parsed in slices when it's long. */
export async function parseNodes(json: string, slice = SLICE_CHARS): Promise<AXNode[]> {
  // Another layout than Chrome's and the Kothar extension's: parsed whole.
  if (json.length <= slice || !json.startsWith(HEAD + NODE) || !json.endsWith(']}')) return (JSON.parse(json) as { nodes: AXNode[] }).nodes
  const nodes: AXNode[] = []
  const end = json.length - 2
  for (let from = HEAD.length; from < end; ) {
    // Only between two nodes: in a string the quotes would be escaped.
    const next = json.indexOf(`,${NODE}`, from + slice)
    const to = next === -1 ? end : next
    for (const node of JSON.parse(`[${json.slice(from, to)}]`) as AXNode[]) nodes.push(node)
    from = to + 1
    if (from < end) await letOthersIn()
  }
  return nodes
}

// What DOMSnapshot gives of a page's layout, as far as a read uses it (page-reader.ts layoutOf).
export type Snapshot = {
  documents: {
    nodes: { backendNodeId?: number[]; contentDocumentIndex?: { index: number[]; value: number[] } }
    layout: { nodeIndex: number[]; bounds: number[][] }
    scrollOffsetX?: number
    scrollOffsetY?: number
  }[]
}

/** A DOMSnapshot answer's text, parsed; when it's long, only the parts of it a read uses, one at a time. */
export async function parseSnapshot(json: string, slice = SLICE_CHARS): Promise<Snapshot> {
  const whole = () => JSON.parse(json) as Snapshot
  const strings = json.lastIndexOf('],"strings":[')
  if (json.length <= slice || !json.startsWith('{"documents":[{"documentURL":') || strings === -1) return whole()
  // The documents hold numbers only (every text is an index into strings), so a bracket there is always one.
  const documents: Snapshot['documents'] = []
  const texts = json.slice(0, strings).split('{"documentURL":').slice(1)
  for (const text of texts) {
    const part = async (key: string, close: string, from = 0) => {
      const at = text.indexOf(`"${key}":`, from)
      const start = at + key.length + 3
      const end = at === -1 ? -1 : text.startsWith('[]', start) ? start + 2 : text.indexOf(close, start) + close.length
      if (end < start + 2) return undefined
      await letOthersIn()
      return JSON.parse(text.slice(start, end))
    }
    const number = (key: string) => Number(new RegExp(`"${key}":(-?[\\d.e+-]+)`).exec(text.slice(text.lastIndexOf(`"${key}":`)))?.[1] ?? 0)
    const layout = text.indexOf('"layout":{')
    const backendNodeId = await part('backendNodeId', ']')
    const contentDocumentIndex = await part('contentDocumentIndex', '}')
    const nodeIndex = await part('nodeIndex', ']', layout)
    const bounds = await part('bounds', ']]', layout)
    if (layout === -1 || !backendNodeId || !nodeIndex || nodeIndex.length !== bounds?.length) return whole()
    documents.push({
      nodes: { backendNodeId, ...(contentDocumentIndex && { contentDocumentIndex }) },
      layout: { nodeIndex, bounds },
      scrollOffsetX: number('scrollOffsetX'),
      scrollOffsetY: number('scrollOffsetY'),
    })
  }
  return { documents }
}

const sizeOf = (frame: FrameTree): number => [...(frame.children?.values() ?? [])].reduce((size, child) => size + sizeOf(child), frame.nodes.length)

/**
 * The tree with at most max nodes: the first ones in the page's order that the view shows (its element and what's in
 * it, only what's on screen), frames' in their place. A tree with no more than that is given back as it is.
 */
export async function cutTree(tree: FrameTree, { scope, inView }: Pick<RenderOptions, 'scope' | 'inView'> = {}, max = MAX_NODES): Promise<{ tree: FrameTree; cut: boolean }> {
  if (sizeOf(tree) <= max) return { tree, cut: false }
  const from = scope ? frameOf(tree, scope) : { frame: tree, node: undefined }
  if (!from) return { tree, cut: false }
  let left = max
  let cut = false
  let done = 0
  const walk = async (frame: FrameTree, start?: AXNode): Promise<FrameTree> => {
    const byId = new Map<string, AXNode>()
    for (const node of frame.nodes) {
      byId.set(node.nodeId, node)
      if (++done % SLICE_NODES === 0) await letOthersIn()
    }
    const root = frame.nodes.find((n) => !n.parentId || !byId.has(n.parentId))
    const part: Required<FrameTree> = { session: frame.session, nodes: [], children: new Map() }
    if (!root) return part
    // The document's own node comes first even when the read starts lower: links are shortened by its address.
    if (start && start !== root) part.nodes.push(root)
    const stack = [start ?? root]
    while (stack.length) {
      if (++done % SLICE_NODES === 0) await letOthersIn()
      const node = stack.pop()!
      if (inView && node.backendDOMNodeId !== undefined && inView(frame.session, node.backendDOMNodeId) === false) continue
      if (left === 0) {
        cut = true
        break
      }
      left--
      part.nodes.push(node)
      const inner = node.backendDOMNodeId === undefined ? undefined : frame.children?.get(node.backendDOMNodeId)
      if (inner) part.children.set(node.backendDOMNodeId!, await walk(inner))
      // Nothing under a text is ever shown (its InlineTextBoxes).
      if (node.role?.value !== 'StaticText') {
        for (const id of node.childIds?.toReversed() ?? []) {
          const child = byId.get(id)
          if (child) stack.push(child)
        }
      }
    }
    return part
  }
  return { tree: await walk(from.frame, from.node), cut }
}
