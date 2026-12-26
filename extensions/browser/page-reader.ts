// A tab's page as text for the agent: its snapshot, only what changed, or the lines that hold some text. A big document
// is kept between reads, so the next one asks Chrome only for what changed.
import { CUT_NOTE, cutTree, MAX_NODES, parseNodes, parseSnapshot, type Snapshot } from './big-page.ts'
import type { CdpClient, Page } from './client.ts'
import { evaluate } from './page-eval.ts'
import { AXCache, type AXNode, changes, type Doc, format, type FrameTree, interactive, paginate, type Parts, readFrames, type RefTarget, render, SNAPSHOT_CHARS, TRIM_PARAM } from './snapshot.ts'
import { type Connection, docKey, type DocState, makeWorld, type Tab, tabOf, worldOf } from './tab-connections.ts'
import { READ_DEEP, READ_SHALLOW } from './track.ts'

// A tree this big or bigger is kept between reads so the next re-reads only what changed (AXCache); a smaller one is
// as quick to read whole. Of a page too big to read whole (MAX_NODES) only its first nodes are kept. A kept tree that
// changes took this far past MAX_NODES, or a cut one this far under it, is given up and the page read whole.
const KEEP_NODES = 1500
const CUT_DRIFT = 0.25

// Accessibility.queryAXTree answers only once Chrome next draws the document, which it doesn't for a tab behind
// another, a window out of sight or a cross-site frame off screen (getPartialAXTree and getFullAXTree answer at once).
// A read that waits longer than QUERY_MS for one reads its document whole instead, and the document is taken as
// undrawn: from then on a part that needs a query is read whole at once, never waited on, while one query at a time
// (the probe) asks again in the background. The document is drawn again once a probe answers within QUERY_MS. A
// probe is given up after UNDRAWN_MS.
const QUERY_MS = 200
const UNDRAWN_MS = 5 * 60_000

// The most lines a find shows.
const FIND_MAX = 50

// Which part of the page a read takes: one element and what's in it (scope, named by label in the reply), only what's on
// screen (viewport), and only what can be acted on (interactive). None of them: the whole page.
export type View = { scope?: RefTarget; label?: string; viewport?: boolean; interactive?: boolean }
const keyOf = (view: View) => (view.scope ? `${view.scope.session}:${view.scope.backendNodeId}` : '') + (view.viewport ? ':v' : '') + (view.interactive ? ':i' : '')

// A box as x, y, width, height; and a page's layout (big-page.ts Snapshot; each document's boxes are in its own
// coordinates, from its top) by element: its box and document, each <iframe> (backend node id) with the document in it,
// and how far each document is scrolled.
type Rect = { x: number; y: number; w: number; h: number }
type Layout = { boxes: Map<number, { doc: number; box: number[] }>; frames: [number, number][]; scrolls: [number, number][] }

export const layoutOf = (snapshot: Snapshot): Layout => {
  const layout: Layout = { boxes: new Map(), frames: [], scrolls: [] }
  snapshot.documents.forEach((d, doc) => {
    const ids = d.nodes.backendNodeId ?? []
    layout.scrolls[doc] = [d.scrollOffsetX ?? 0, d.scrollOffsetY ?? 0]
    d.layout.nodeIndex.forEach((node, i) => {
      const id = ids[node]
      const box = d.layout.bounds[i]
      if (id !== undefined && box && (box[2]! > 0 || box[3]! > 0)) layout.boxes.set(id, { doc, box })
    })
    const owners = d.nodes.contentDocumentIndex
    owners?.index.forEach((node, i) => ids[node] !== undefined && layout.frames.push([ids[node]!, owners.value[i]!]))
  })
  return layout
}

// Where a box and the part of its document on screen overlap, in the coordinates of the document inside the box (an
// <iframe>'s, scrolled by scroll): null, when they don't.
export const framePart = (box: number[], shown: Rect | null, [sx, sy]: [number, number]): Rect | null => {
  if (!shown) return null
  const [bx, by, bw, bh] = box as [number, number, number, number]
  // Strictly inside, so a box only touching the edge isn't on screen, but a line (no width or height) within it is.
  if (!(bx < shown.x + shown.w && bx + bw > shown.x && by < shown.y + shown.h && by + bh > shown.y)) return null
  const x = Math.max(bx, shown.x)
  const y = Math.max(by, shown.y)
  return { x: x - bx + sx, y: y - by + sy, w: Math.min(bx + bw, shown.x + shown.w) - x, h: Math.min(by + bh, shown.y + shown.h) - y }
}

// An Accessibility call that answers with nodes, however many.
const nodesFrom = async (client: CdpClient, method: string, params: object, session: string, timeoutMs?: number) =>
  parseNodes((await client.sendRaw(method, params, session, timeoutMs)).json)

// The tab's snapshot as lines, refs kept from earlier ones; with a view, only that part of it. cut: there's more than
// one read shows.
const lines = async (connection: Connection, page: Page, view: View = {}) => {
  const [frames, screen] = await Promise.all([framesOf(connection, page, !view.scope && !view.viewport), view.viewport ? onScreen(connection.client, page) : undefined])
  await screen?.across(frames.tree)
  const part = { ...(view.scope && { scope: view.scope }), ...(screen && { inView: screen.inView }) }
  const shown = await cutTree(frames.tree, part)
  const cut = frames.cut || shown.cut
  const rendered = render(shown.tree, { refs: tabOf(connection, page).refs, ...part, cut })
  return { lines: format(view.interactive ? interactive(rendered) : rendered), where: screen?.where, cut }
}
// The tab's tree and its frames': each document's (the tab's own, and each frame's) from the last read with only what
// changed since read again (TRACK, AXCache), when that was kept; else read whole, watching what changes from now on
// if it's big. fromTop: the read starts at the page's top, so a kept tree that's only the page's first nodes will do
// (cut: one was used).
const framesOf = async (connection: Connection, page: Page, fromTop: boolean): Promise<{ tree: FrameTree; cut: boolean }> => {
  const tab = tabOf(connection, page)
  const before = tab.reading
  const reading = (async () => {
    await before?.catch(() => {})
    const send = (method: string, params?: object, sessionId?: string) => connection.client.send(method, params, sessionId)
    const keeps: Promise<unknown>[] = []
    const seen = new Set<string>()
    let cut = false
    const tree = await readFrames(send, page.sessionId, page.children, async (doc) => {
      const read = await readDoc(connection, page, tab, doc, keeps, seen, fromTop)
      cut ||= read.cut
      return read.nodes
    })
    // A frame no longer on the page lets go of what was kept for it.
    for (const key of tab.docs?.keys() ?? []) if (!seen.has(key)) tab.docs!.delete(key)
    return { frames: { tree, cut }, keep: Promise.all(keeps) }
  })()
  const done = reading.then((r) => r.keep)
  tab.reading = done
  try {
    return (await reading).frames
  } finally {
    void done.finally(() => {
      if (tab.reading === done) tab.reading = undefined
    }).catch(() => {})
  }
}

// One document's tree (the tab's own, or a frame's): the kept one with only what changed read again, else read whole.
// keeps: what's kept of it once TRACK's 'base' is back, off the read's path (the tab's next read waits for it).
const readDoc = async (connection: Connection, page: Page, tab: Tab, { session, frameId, own }: Doc, keeps: Promise<unknown>[], seen: Set<string>, fromTop: boolean): Promise<{ nodes: AXNode[]; cut: boolean }> => {
  const client = connection.client
  const mine = frameId === undefined
  let doc: DocState = tab
  if (!mine) {
    const key = docKey(session, frameId)
    seen.add(key)
    tab.docs ??= new Map()
    doc = tab.docs.get(key) ?? {}
    tab.docs.set(key, doc)
  }
  const worldIn = () => (mine ? worldOf(connection, page) : (doc.world ??= makeWorld(client, session, frameId!)))
  // A world that can't be reached went with its document: made again next time.
  const lost = (world: Promise<number | undefined> | undefined) => {
    if (!mine && doc.world === world) doc.world = undefined
  }
  const kept = doc.tree
  doc.tree = undefined
  if (kept && (fromTop || !kept.cut) && !(mine && page.dialog)) {
    const world = doc.world
    const contextId = await worldIn()
    const now = contextId === undefined ? undefined : await changed(client, session, contextId, kept, doc).catch(() => (lost(world), undefined))
    if (now) {
      doc.tree = kept
      return { nodes: now, cut: kept.cut }
    }
  }
  // Watching starts in the page around the tree's read (TRACK 'start' and 'base'): Chrome runs a session's calls in
  // order. Not on a document too small to keep (read whole as quickly), nor on a frame's first read: most frames (ads,
  // embeds) are small, and making a world in each first would hold up the page's first read.
  const world = doc.small || (!mine && doc.small === undefined) ? undefined : worldIn()
  const contextId = await world
  const track = (mode: string) =>
    contextId === undefined ? Promise.resolve(false) : evaluate<unknown>(client, session, `kothar.track('${mode}')`, 5000, contextId).catch(() => (lost(world), false))
  const watching = track('start')
  const reading = nodesFrom(client, 'Accessibility.getFullAXTree', { ...(!own && { frameId }), [TRIM_PARAM]: true }, session)
  const based = track('base')
  const nodes = await reading
  doc.small = nodes.length < KEEP_NODES
  // A big frame's world, made now for its next read, off this one's path.
  if (!doc.small && !mine) void worldIn()
  // Kept once 'base' is back, off the read's own path: the tree is returned at once, and the next read waits for
  // this. Not if the document changed meanwhile (its world changes with it).
  const at = doc.world
  keeps.push(
    Promise.all([watching, based]).then(async ([on, base]) => {
      if (on !== true || base !== true || doc.small) return
      const first = await cutTree({ session, nodes })
      if (doc.world === at) {
        const tree = new AXCache(first.tree.nodes, first.cut)
        doc.tree = tree
        // Off the next read's path: it waits for this keep, while the trim can run as it waits on Chrome.
        setImmediate(() => tree.lean())
      }
    }),
  )
  return { nodes, cut: false }
}

// A document's tree now: the kept one with each part the page says changed (TRACK, in Kothar's world in it: contextId)
// read again on its own and put in its place (AXCache). Undefined when it should be read whole instead.
const changed = async (client: CdpClient, session: string, contextId: number, tree: AXCache, doc: DocState): Promise<AXNode[] | undefined> => {
  const group = 'kothar-track'
  const trim = { [TRIM_PARAM]: true }
  // Each element's part of the tree, it and all in it; undefined when the document isn't being drawn (QUERY_MS).
  const queries = async (backends: number[]): Promise<AXNode[][] | undefined> => {
    if (!backends.length) return []
    const ask = () => Promise.all(backends.map((backendNodeId) => nodesFrom(client, 'Accessibility.queryAXTree', { backendNodeId, ...trim }, session, UNDRAWN_MS)))
    // Answered in time, or not.
    const timed = (asked: Promise<AXNode[][]>) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), QUERY_MS)))
      return Promise.race([asked, late]).finally(() => clearTimeout(timer))
    }
    const probing = (asked: Promise<unknown>) => {
      const probe: Promise<unknown> = asked.catch(() => {}).finally(() => {
        if (doc.probe === probe) doc.probe = undefined
      })
      doc.probe = probe
    }
    if (doc.undrawn) {
      if (!doc.probe) {
        const asked = ask()
        probing(asked)
        void timed(asked).then((answer) => answer && (doc.undrawn = undefined), () => {})
      }
      return undefined
    }
    const asked = ask()
    const answer = await timed(asked)
    if (answer === undefined) {
      doc.undrawn = true
      probing(asked)
    }
    return answer
  }
  try {
    const { result, exceptionDetails } = await client.send<{ result: { objectId?: string; subtype?: string }; exceptionDetails?: unknown }>(
      'Runtime.evaluate',
      { expression: `kothar.track('take')`, contextId, objectGroup: group },
      session,
      5000,
    )
    if (exceptionDetails || result.subtype !== 'array' || !result.objectId) return undefined
    type Property = { name: string; value?: { objectId?: string; value?: unknown } }
    const { result: properties } = await client.send<{ result: Property[] }>('Runtime.getProperties', { objectId: result.objectId, ownProperties: true }, session)
    const items = properties.filter((p) => /^\d+$/.test(p.name)).sort((a, b) => Number(a.name) - Number(b.name))
    if (!items.length) return tree.list()
    const pairs: [string, number][] = []
    for (let i = 0; i + 1 < items.length; i += 2) {
      const objectId = items[i]!.value?.objectId
      const how = items[i + 1]!.value?.value
      if (!objectId || typeof how !== 'number') return undefined
      pairs.push([objectId, how])
    }
    const backends = await Promise.all(pairs.map(([objectId]) => client.send<{ node: { backendNodeId: number } }>('DOM.describeNode', { objectId }, session).then((r) => r.node.backendNodeId)))
    const parts: Parts = { deep: [], shallow: [], own: [] }
    for (const [i, backendNodeId] of backends.entries()) {
      const how = pairs[i]![1]
      let id = tree.idOf(backendNodeId)
      // A node the tree doesn't have (it wasn't in it, being hidden): its nearest one that is, whose children it now
      // joins, shallow.
      if (id === undefined) {
        id = await nearestKept(client, session, tree, backendNodeId)
        if (id === undefined) return undefined
        parts.shallow.push(id)
      } else (how === READ_DEEP ? parts.deep : how === READ_SHALLOW ? parts.shallow : parts.own).push(id)
    }
    const plan = tree.plan(parts)
    if (!plan || (tree.cut && !tree.holds(plan))) return undefined
    const backendOf = (id: string) => tree.node(id)!.backendDOMNodeId
    const alone = [...plan.shallow, ...plan.own]
    const [whole, single] = await Promise.all([
      queries(plan.deep.map((id) => backendOf(id)!)),
      Promise.all(alone.map((id) => nodesFrom(client, 'Accessibility.getPartialAXTree', { backendNodeId: backendOf(id), fetchRelatives: false, ...trim }, session).then((nodes) => nodes.find((n) => n.nodeId === id)))),
    ])
    if (!whole) return undefined
    const fresh: AXNode[] = []
    const read = new Set<string>()
    for (const [i, nodes] of whole.entries()) {
      const id = plan.deep[i]!
      // Gone from the tree (hidden): fine when its parent is read again, which then no longer has it.
      if (!nodes.length) {
        if (!alone.includes(tree.node(id)!.parentId ?? '')) return undefined
        continue
      }
      if (nodes[0]!.nodeId !== id) return undefined
      for (const node of nodes) {
        fresh.push(node)
        read.add(node.nodeId)
      }
    }
    for (const node of single) {
      if (!node) return undefined
      fresh.push(node)
      read.add(node.nodeId)
    }
    // Children new to the tree, read whole. Chrome's node id for an element is its backendDOMNodeId. A text's
    // children (its InlineTextBoxes) aren't kept (lean).
    const added = single.flatMap((node) => (node!.role?.value === 'StaticText' ? [] : (node!.childIds ?? []))).filter((id) => !tree.node(id) && !read.has(id))
    if (added.some((id) => !/^\d+$/.test(id))) return undefined
    const parts2 = await queries(added.map(Number))
    if (!parts2) return undefined
    for (const nodes of parts2) fresh.push(...nodes)
    if (!tree.apply(fresh)) return undefined
    const drift = tree.size / MAX_NODES - 1
    return drift > CUT_DRIFT || (tree.cut && drift < -CUT_DRIFT) ? undefined : tree.list()
  } finally {
    void client.send('Runtime.releaseObjectGroup', { objectGroup: group }, session).catch(() => {})
  }
}

// The nearest node the tree has around an element it doesn't (one that wasn't shown, say): its ancestors, as Chrome
// gives them with it.
const nearestKept = async (client: CdpClient, session: string, tree: AXCache, backendNodeId: number) => {
  const nodes = await nodesFrom(client, 'Accessibility.getPartialAXTree', { backendNodeId, fetchRelatives: true }, session)
  const byId = new Map(nodes.map((n) => [n.nodeId, n]))
  let at = nodes.find((n) => n.backendDOMNodeId === backendNodeId)
  for (; at; at = at.parentId === undefined ? undefined : byId.get(at.parentId)) if (tree.node(at.nodeId) && at.backendDOMNodeId !== undefined) return at.nodeId
  return undefined
}

// The page's lines and its header, read at once (each is a round trip to Chrome).
const read = async (connection: Connection, page: Page, view: View = {}): Promise<[string[], string]> => {
  const [{ lines: all, where, cut }, head] = await Promise.all([lines(connection, page, view), header(connection, page)])
  const parts = [view.label && `Only ${view.label} and what's in it.`, where, view.interactive && 'Only what can be acted on, under its headings and landmarks.', cut && CUT_NOTE].filter(Boolean)
  return [all, parts.length ? `${head}\n${parts.join(' ')}` : head]
}

// Where each element is (DOMSnapshot's layout boxes), against what's on screen now: the tab's own document and its
// same-site frames in one call, then each cross-site frame on screen through its own session, once the frames are
// read (across). A frame's part on screen is where its <iframe> and the screen overlap, in the frame's own document
// (each document's boxes are its own, from its top, and it may be scrolled). An element with no box (display:
// contents), or in a frame that can't be placed, isn't known, so a read keeps it.
const onScreen = async (client: CdpClient, page: Page) => {
  type Metrics = { cssLayoutViewport: { pageX: number; pageY: number; clientWidth: number; clientHeight: number }; cssContentSize: { height: number } }
  const capture = async (session: string) => parseSnapshot((await client.sendRaw('DOMSnapshot.captureSnapshot', { computedStyles: [] }, session)).json)
  const [snapshot, metrics] = await Promise.all([capture(page.sessionId), client.send<Metrics>('Page.getLayoutMetrics', {}, page.sessionId)])
  const v = metrics.cssLayoutViewport
  // Each session's layout, and the part of each of its documents on screen (null: none of it).
  const layouts = new Map<string, Layout>()
  const shown = new Map<string, Map<number, Rect | null>>()
  const place = (session: string, layout: Layout, doc: number, rect: Rect | null) => {
    layouts.set(session, layout)
    const docs = shown.get(session) ?? new Map<number, Rect | null>()
    shown.set(session, docs)
    docs.set(doc, rect)
    for (const [owner, child] of layout.frames) {
      const at = layout.boxes.get(owner)
      if (at?.doc === doc) place(session, layout, child, framePart(at.box, rect, layout.scrolls[child]!))
    }
  }
  place(page.sessionId, layoutOf(snapshot), 0, { x: v.pageX, y: v.pageY, w: v.clientWidth, h: v.clientHeight })
  const across = async (tree: FrameTree): Promise<void> => {
    await Promise.all(
      [...(tree.children ?? [])].map(async ([owner, child]) => {
        if (child.session !== tree.session) {
          const at = layouts.get(tree.session)?.boxes.get(owner)
          const part = at && shown.get(tree.session)?.get(at.doc)
          // Off screen, its <iframe> is left out with all in it; not placed, it's kept whole.
          if (!at || !part || !framePart(at.box, part, [0, 0])) return
          const own = await capture(child.session).catch(() => undefined)
          if (!own) return
          const layout = layoutOf(own)
          place(child.session, layout, 0, framePart(at.box, part, layout.scrolls[0] ?? [0, 0]))
        }
        await across(child)
      }),
    )
  }
  const inView = (session: string, backendNodeId: number) => {
    const at = layouts.get(session)?.boxes.get(backendNodeId)
    const part = at && shown.get(session)?.get(at.doc)
    if (!at || part === undefined) return undefined
    return !!part && framePart(at.box, part, [0, 0]) !== null
  }
  const height = Math.round(metrics.cssContentSize.height)
  const where = `Only what's on screen: ${Math.round(v.pageY).toLocaleString()}–${Math.round(v.pageY + v.clientHeight).toLocaleString()} px of the page's ${height.toLocaleString()}.`
  return { inView, where, across }
}

export const header = async (connection: Connection, page: Page) => {
  const { url, title } = await connection.pages.describe(page)
  return `Tab: ${title ? `${title} — ` : ''}${url}`
}

// What the agent hears while a JavaScript dialog is open on its tab: the page is frozen until it's answered.
export const dialogText = (page: Page) => {
  const dialog = page.dialog!
  const kind = dialog.type === 'beforeunload' ? 'a "leave this page?"' : `${/^[aeiou]/i.test(dialog.type) ? 'an' : 'a'} ${dialog.type}`
  const answer = dialog.type === 'prompt' ? 'accept (value: the text to enter)' : 'accept'
  return (
    `Tab: ${page.title ? `${page.title} — ` : ''}${page.url}\nThe page opened ${kind} dialog${dialog.message ? `: ${JSON.stringify(dialog.message)}` : ''}` +
    `${dialog.defaultPrompt ? ` (its field holds ${JSON.stringify(dialog.defaultPrompt)})` : ''}. The page is paused until it's answered: ` +
    `browser_act with action ${answer} or dismiss.`
  )
}

// A full snapshot, or a page of one, with the cursor for the rest; with a view, only that part of the page. Only a
// whole read is what the next changes are counted from.
export const snapshotText = async (connection: Connection, page: Page, cursor = 0, view: View = {}, maxChars = SNAPSHOT_CHARS) => {
  if (page.dialog) return dialogText(page)
  const tab = tabOf(connection, page)
  const key = keyOf(view)
  const kept = cursor > 0 && tab.paged?.key === key ? tab.paged : undefined
  const [all, head] = kept ? [kept.lines, kept.head] : await read(connection, page, view)
  if (!kept) {
    if (!key) tab.last = all
    tab.paged = { lines: all, head, key }
  }
  const part = paginate(all, { cursor, maxChars })
  const more =
    part.next !== undefined
      ? `\n[${(part.total - part.next).toLocaleString()} more lines: browser_snapshot with cursor ${part.next}${key ? ' and the same ref, selector, viewport and interactive' : ''}]`
      : ''
  const none = `(nothing${view.interactive ? ' to act on' : ''} ${view.scope ? "in it: it's empty or hidden" : view.viewport ? 'on screen' : 'on the page'})`
  return `${head}\n${part.lines.join('\n') || none}${more}`
}

// What changed since the chat's last snapshot of the tab; a whole snapshot if it has none, or the page is new.
export const changesText = async (connection: Connection, page: Page) => {
  if (page.dialog) return dialogText(page)
  const tab = tabOf(connection, page)
  if (!tab.last) return snapshotText(connection, page)
  const before = tab.last
  const [after, head] = await read(connection, page)
  tab.last = after
  tab.paged = { lines: after, head, key: '' }
  const diff = changes(before, after)
  if (!diff.added && !diff.removed) return `${head}\nNothing on the page changed.`
  const part = paginate(diff.lines)
  const cut = part.next !== undefined ? `\n[more changes: take a browser_snapshot]` : ''
  const gone = diff.removed ? `, ${diff.removed} gone` : ''
  return `${head}\nChanged (+ new lines${gone}):\n${part.lines.join('\n')}${cut}`
}

// The lines of the tab's page that hold text, each with its ref, or the ref of the control it sits in.
export const find = async (connection: Connection, page: Page, text: string) => {
  if (page.dialog) return dialogText(page)
  const wanted = text.replace(/\s+/g, ' ').trim().toLowerCase()
  if (!wanted) throw new Error('Give the text to find')
  const [all, head] = await read(connection, page)
  const depthOf = (line: string) => line.length - line.trimStart().length
  const found: string[] = []
  let total = 0
  all.forEach((line, i) => {
    if (!line.replace(/ \[e\d+\]/g, '').toLowerCase().includes(wanted)) return
    total++
    if (found.length >= FIND_MAX) return
    let shown = line.trim()
    if (!/\[e\d+\]/.test(line)) {
      // Text on its own: the nearest line it sits in that has a ref, to act on.
      let depth = depthOf(line)
      for (let j = i - 1; j >= 0 && depth > 0; j--) {
        if (depthOf(all[j]!) >= depth) continue
        depth = depthOf(all[j]!)
        const ref = /\[(e\d+)\]/.exec(all[j]!)?.[1]
        if (ref) {
          shown = `${shown} (in ${ref})`
          break
        }
      }
    }
    found.push(shown.length > 300 ? `${shown.slice(0, 299)}…` : shown)
  })
  if (!total) return `${head}\nNo ${JSON.stringify(text.trim())} on the page.`
  const more = total > found.length ? `\n[${total - found.length} more: find something longer]` : ''
  return `${head}\n${total} line${total === 1 ? '' : 's'} with ${JSON.stringify(text.trim())}:\n${found.join('\n')}${more}`
}
