// A page as agents read it: Chrome's accessibility tree (Accessibility.getFullAXTree), trimmed to what a reader needs.
// Wrappers with no name of their own (generic, none, paragraph, the ignored ones) give way to their children; a
// control's own text, the text boxes inside an input and list bullets go; what's left is one line per thing, indented
// under the landmark, list item, row or dialog it's in. Each control gets a short ref (e12) that stays the same for the
// same element while the tab lives, so browser_act can name it; the ref maps to the element's backendDOMNodeId in its
// frame's session. Plain data in and text out (readFrames takes the CDP call as a parameter), so it can be tested without
// a browser.

export type AXValue = { type?: string; value?: unknown }
export type AXProperty = { name: string; value: AXValue }
export type AXNode = {
  nodeId: string
  ignored?: boolean
  role?: AXValue
  name?: AXValue
  description?: AXValue
  value?: AXValue
  properties?: AXProperty[]
  childIds?: string[]
  parentId?: string
  backendDOMNodeId?: number
  frameId?: string
}

// One frame's tree, and the frames inside it, by the backendDOMNodeId of the <iframe> that holds each. session: the
// CDP session the frame's elements are reached through (a cross-site iframe has its own); '' for the page's.
export type FrameTree = { session: string; nodes: AXNode[]; children?: Map<number, FrameTree> }

// What a ref points at.
export type RefTarget = { session: string; backendNodeId: number }

// Refs for one tab: the same element keeps its ref across snapshots, so an agent's earlier refs still work after the
// page changes around them. New elements get the next number, and a number is never given twice. A page that never
// loads a new document (a single-page app) would keep a ref for every element it ever showed, so each read forgets the
// refs that weren't in it or the read before: an agent's refs from its last snapshot still work, older ones for
// elements long gone don't.
export class Refs {
  private next = 1
  private read = 0
  private byKey = new Map<string, string>()
  private byRef = new Map<string, RefTarget & { seen: number }>()
  of(target: RefTarget): string {
    const key = `${target.session}:${target.backendNodeId}`
    let ref = this.byKey.get(key)
    if (!ref) {
      ref = `e${this.next++}`
      this.byKey.set(key, ref)
    }
    this.byRef.set(ref, { session: target.session, backendNodeId: target.backendNodeId, seen: this.read })
    return ref
  }
  get(ref: string): RefTarget | undefined {
    const found = this.byRef.get(ref.replace(/^\[|\]$/g, ''))
    return found && { session: found.session, backendNodeId: found.backendNodeId }
  }
  // How many refs are kept.
  get size() {
    return this.byRef.size
  }
  // One whole read of the page is done: forget the refs neither it nor the read before gave out.
  sweep() {
    for (const [ref, { session, backendNodeId, seen }] of this.byRef) {
      if (seen >= this.read - 1) continue
      this.byRef.delete(ref)
      this.byKey.delete(`${session}:${backendNodeId}`)
    }
    this.read++
  }
  // A frame's session is another now, with the same document in it; or, with none given, a new one: its refs go.
  move(from: string, to?: string) {
    for (const [ref, target] of [...this.byRef]) {
      if (target.session !== from) continue
      this.byKey.delete(`${from}:${target.backendNodeId}`)
      if (to === undefined) this.byRef.delete(ref)
      else {
        target.session = to
        this.byKey.set(`${to}:${target.backendNodeId}`, ref)
      }
    }
  }
  // A new document: every element is new, and old refs must not reach the elements that happen to reuse their ids.
  clear() {
    this.byKey.clear()
    this.byRef.clear()
  }
}

// Roles that are something to act on, so they get a ref (and anything focusable does too).
const CONTROLS = new Set([
  'button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'listbox', 'option', 'menuitem',
  'menuitemcheckbox', 'menuitemradio', 'tab', 'switch', 'slider', 'spinbutton', 'treeitem', 'scrollbar', 'gridcell',
  'columnheader', 'rowheader', 'textField', 'TextField', 'PopUpButton', 'ToggleButton', 'disclosureTriangle',
  'DisclosureTriangle', 'video', 'audio', 'Video', 'Audio',
])
// Left out with everything under them.
const DROPPED = new Set(['InlineTextBox', 'ListMarker', 'LineBreak', 'presentation'])
// Give way to their children unless they have a name.
const WRAPPERS = new Set([
  'none', 'generic', 'GenericContainer', 'LabelText', 'paragraph', 'Section', 'group', 'div', 'Div', 'Pre', 'time',
  'Abbr', 'Ruby', 'emphasis', 'strong', 'subscript', 'superscript', 'mark', 'code', 'deletion', 'insertion', 'blockquote',
  'Canvas', 'figure', 'Figcaption', 'LayoutTable', 'LayoutTableRow', 'LayoutTableCell', 'list', 'DescriptionList',
  'term', 'definition', 'DescriptionListTerm', 'DescriptionListDetail', 'form', 'search', 'article', 'region', 'log',
  'status', 'note', 'Legend', 'legend', 'caption', 'superscript', 'sectionheader', 'sectionfooter',
])
// Roles whose children are its own text or text boxes: shown on the one line.
const LEAVES = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton', 'slider', 'image', 'img', 'option', 'checkbox', 'radio', 'switch', 'progressbar', 'meter'])

const ROLE_NAMES: Record<string, string> = { RootWebArea: 'page', Iframe: 'iframe', IframePresentational: 'iframe', img: 'image', StaticText: 'text' }

// Longest name or text on one line, in characters; the rest is cut with an ellipsis.
const MAX_NAME = 400
// Passed down as the parent's name from a named control: text inside it is part of that name (or its label instead).
const CONTROL_TEXT = '\u0000control'

// Text that only separates other text ("|" between links, the brackets around a count): it says nothing on its own line.
const SEPARATOR = /^[|()[\]·•,/–—]+$/

export type Line = { depth: number; text: string }

const prop = (node: AXNode, name: string) => node.properties?.find((p) => p.name === name)?.value?.value
const str = (value: unknown) => (typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value))
const clip = (text: string) => {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > MAX_NAME ? `${one.slice(0, MAX_NAME - 1)}…` : one
}
const quote = (text: string) => JSON.stringify(clip(text))

// A link's address, short: the path alone when it's on the page's own origin.
export function shortUrl(url: string, base?: string) {
  if (!base) return url
  try {
    const at = new URL(url)
    const from = new URL(base)
    if (at.origin !== from.origin || at.protocol === 'file:') return url
    return `${at.pathname}${at.search}${at.hash}` || '/'
  } catch {
    return url
  }
}

// scope: only the element (by its frame's session and backendDOMNodeId) and what's in it. inView: whether an element is
// on screen (false: left out with everything in it; undefined: not known, so kept). A read that's only part of the
// page (scope or inView, or cut: a page too big to read whole) doesn't forget refs it didn't give out: the rest of the
// page is still there.
export type RenderOptions = { refs: Refs; scope?: RefTarget; cut?: boolean; inView?: (session: string, backendNodeId: number) => boolean | undefined }

// The lines of a frame's tree (and the frames in it), from its root's children down; with scope, from that element
// down, or none when it isn't in the tree.
export function render(frame: FrameTree, options: RenderOptions): Line[] {
  const lines: Line[] = []
  if (options.scope) {
    const found = frameOf(frame, options.scope)
    if (found) walkFrame(found.frame, 0, options, lines, found.node)
  } else walkFrame(frame, 0, options, lines)
  if (!options.scope && !options.inView && !options.cut) options.refs.sweep()
  return lines
}

// The frame that holds the element, and its node there.
export function frameOf(frame: FrameTree, target: RefTarget): { frame: FrameTree; node: AXNode } | undefined {
  if (frame.session === target.session) {
    const node = frame.nodes.find((n) => n.backendDOMNodeId === target.backendNodeId)
    if (node) return { frame, node }
  }
  for (const child of frame.children?.values() ?? []) {
    const found = frameOf(child, target)
    if (found) return found
  }
  return undefined
}

function walkFrame(frame: FrameTree, depth: number, options: RenderOptions, lines: Line[], start?: AXNode) {
  const byId = new Map(frame.nodes.map((n) => [n.nodeId, n]))
  const root = frame.nodes.find((n) => !n.parentId || !byId.has(n.parentId))
  if (!root) return
  const base = str(prop(root, 'url'))
  const inView = options.inView
  let lastText: { line: Line; parent: string | undefined; whole: string } | undefined
  const controlNames = new Set(frame.nodes.filter((n) => CONTROLS.has(str(n.role?.value))).map((n) => str(n.name?.value).trim()))
  // The text under a node, all of it run together without spaces, to tell a name made of its contents (a table cell's,
  // a list item's) from one of its own.
  const contents = new Map<string, string>()
  const textUnder = (node: AXNode): string => {
    let text = contents.get(node.nodeId)
    if (text !== undefined) return text
    const role = str(node.role?.value)
    if (DROPPED.has(role)) text = ''
    else if (role === 'StaticText') text = str(node.name?.value)
    else text = (node.childIds ?? []).map((id) => byId.get(id)).map((child) => (child ? textUnder(child) : '')).join('')
    text = text.replace(/\s+/g, '')
    contents.set(node.nodeId, text)
    return text
  }
  const visit = (node: AXNode, depth: number, parentName: string) => {
    const role = str(node.role?.value)
    if (DROPPED.has(role)) return
    if (inView && node.backendDOMNodeId !== undefined && inView(frame.session, node.backendDOMNodeId) === false) return
    const children = () => (node.childIds ?? []).map((id) => byId.get(id)).filter((n): n is AXNode => !!n)
    let name = str(node.name?.value).trim()
    if (role === 'StaticText') {
      // A control's own text is already its name.
      if (!name || name === parentName || parentName === CONTROL_TEXT || SEPARATOR.test(name)) return
      // A heading's own text is already in its name, beside the links in it.
      if (byId.get(node.parentId ?? '')?.role?.value === 'heading' && parentName.includes(name)) return
      // A <label>'s text is the name of the field it labels, on that field's own line.
      if (byId.get(node.parentId ?? '')?.role?.value === 'LabelText' && controlNames.has(name)) return
      // Text of one element split into pieces (by a <b>, say) reads as one line when nothing came between.
      const last = lines.at(-1)
      if (last && last === lastText?.line && lastText.parent === node.parentId) {
        lastText.whole = `${lastText.whole} ${name}`
        last.text = `text ${quote(lastText.whole)}`
        return
      }
      const line = { depth, text: `text ${quote(name)}` }
      lines.push(line)
      lastText = { line, parent: node.parentId, whole: name }
      return
    }
    if (role === 'Iframe' || role === 'IframePresentational') {
      const inner = node.backendDOMNodeId === undefined ? undefined : frame.children?.get(node.backendDOMNodeId)
      lines.push({ depth, text: `iframe${name ? ` ${quote(name)}` : ''}${inner ? '' : ' (not loaded)'}` })
      if (inner) walkFrame(inner, depth + 1, options, lines)
      return
    }
    const focusable = prop(node, 'focusable') === true
    const control = CONTROLS.has(role) || (focusable && role !== 'RootWebArea' && !node.ignored && !WRAPPERS.has(role))
    // A link or button with no text (an icon, a vote arrow) is named by its title, else its picture's alt text.
    let namedBy: AXNode | undefined
    if (!name && control && (role === 'link' || role === 'button')) {
      const image = (node.childIds ?? []).map((id) => byId.get(id)).find((n) => n && ['image', 'img'].includes(str(n.role?.value)))
      name = str(node.description?.value).trim()
      if (!name && image && str(image.name?.value).trim()) {
        name = str(image.name?.value).trim()
        namedBy = image
      }
    }
    if (node.ignored || (WRAPPERS.has(role) && !name && !control) || role === 'RootWebArea') {
      for (const child of children()) visit(child, depth, parentName)
      return
    }
    // A container named by its contents ("1052 points by terramex | 290 comments" on a table cell) would say all of it
    // again in the lines under it: the lines say it, with the links' refs, so the container goes nameless. Not a
    // heading (its name is the line worth reading), nor one whose whole contents is the one text, which stays its name.
    const kids = children()
    const ownText = kids.length === 1 && kids[0]!.role?.value === 'StaticText'
    if (name && !control && role !== 'heading' && !ownText && kids.length && textUnder(node) === name.replace(/\s+/g, '')) {
      name = ''
      if (WRAPPERS.has(role)) {
        for (const child of kids) visit(child, depth, parentName)
        return
      }
    }
    const parts = [ROLE_NAMES[role] ?? role]
    if (role === 'heading') parts[0] = `heading${prop(node, 'level') ? ` ${str(prop(node, 'level'))}` : ''}`
    if (name) parts.push(quote(name))
    const value = str(node.value?.value)
    if (value && value !== name) parts.push(`= ${quote(value)}`)
    for (const flag of ['checked', 'pressed', 'selected', 'expanded']) {
      const on = prop(node, flag)
      if (on === true || on === 'true') parts.push(`[${flag}]`)
      else if (on === 'mixed') parts.push(`[${flag}=mixed]`)
      else if (flag === 'expanded' && (on === false || on === 'false')) parts.push('[collapsed]')
    }
    if (prop(node, 'disabled') === true) parts.push('[disabled]')
    if (prop(node, 'required') === true) parts.push('[required]')
    if (prop(node, 'focused') === true) parts.push('[focused]')
    if (control && node.backendDOMNodeId !== undefined) {
      parts.push(`[${options.refs.of({ session: frame.session, backendNodeId: node.backendDOMNodeId })}]`)
    }
    if (role === 'link') {
      const url = str(prop(node, 'url'))
      if (url) parts.push(shortUrl(url, base))
    }
    const at = lines.length
    lines.push({ depth, text: parts.join(' ') })
    if (LEAVES.has(role)) return
    for (const child of children()) if (child !== namedBy) visit(child, depth + 1, control && name ? CONTROL_TEXT : name)
    // A container with one line under it says it on its own line: "listitem: link "World" [e3]".
    const under = lines.length - at - 1
    if (under === 1 && !control && !name) {
      const only = lines.pop()!
      lines[at]!.text = `${lines[at]!.text}: ${only.text}`
    } else if (under === 0 && !control && !name && role !== 'separator') {
      lines.pop()
    }
  }
  if (start) return visit(start, depth, '')
  for (const child of (root.childIds ?? []).map((id) => byId.get(id)).filter((n): n is AXNode => !!n)) visit(child, depth, '')
}

export const format = (lines: Line[]) => lines.map((l) => `${'  '.repeat(l.depth)}- ${l.text}`)

// Lines that name what sits around the controls (a heading, a landmark, a dialog), kept in an interactive read.
const SIGNPOSTS = /^(heading( \d)?|navigation|main|banner|contentinfo|complementary|dialog|alertdialog|form|search|menu|menubar|tablist|toolbar|table|grid|iframe)\b/

// Only what can be acted on (lines with a ref), with the headings, landmarks and dialogs they sit under, so a page's
// controls come without its prose. Each kept line moves up to sit under its nearest kept parent.
export function interactive(lines: Line[]): Line[] {
  const kept: Line[] = []
  // The kept lines above, by their depth in the full read, nearest last.
  const stack: { depth: number; at: number }[] = []
  for (const line of lines) {
    while (stack.length && stack.at(-1)!.depth >= line.depth) stack.pop()
    if (!/\[e\d+\]/.test(line.text) && !SIGNPOSTS.test(line.text)) continue
    kept.push({ depth: stack.length, text: line.text })
    stack.push({ depth: line.depth, at: kept.length - 1 })
  }
  // A signpost with nothing kept under it says nothing about the controls, unless it's a heading; dropping one can
  // leave the one it sat in empty too.
  let shown = kept
  for (let before = -1; before !== shown.length; ) {
    before = shown.length
    shown = shown.filter((line, i) => /\[e\d+\]/.test(line.text) || line.text.startsWith('heading') || (shown[i + 1]?.depth ?? -1) > line.depth)
  }
  return shown
}

// A tab's last whole tree (its own document's, not its frames'), kept so the next read can re-read only the parts of
// the page that changed (track.ts TRACK says which elements) and put them in, rather than the whole tree again: on a
// heavy page the whole tree is 12-15 MB from Chrome and most of a read. Node ids are Chrome's, the same in every read
// of a document, so a part read on its own fits where the old one was. A changed part is read one of three ways: whole
// (deep: what's in it changed), its node with only its new children whole (shallow: children came or went), or its
// node alone (own: its focus, value or name changed).
export type Parts = { deep: string[]; shallow: string[]; own: string[] }

// Kept nodes lose, in place, what neither render nor AXCache reads: why a node is ignored, Chrome's internal role, and
// the sources of a name but those it's made of (contents, as true) or that point at another element (their
// backendDOMNodeIds), all as nativeSourceValue; and nodes with the same role share one role object. On kothar-ci a kept
// Hacker News thread (35,699 nodes) held 24.4 MB, now 13.5; Python docs (43,694) 25.5, now 16.2. It takes ~10-25 ms on
// such a tree, so page-reader.ts runs it once the event loop is free, not on the way to the next read.
const CONTENTS = Object.freeze({ type: 'contents', value: true })
type Source = { type?: string; superseded?: boolean; value?: unknown; nativeSourceValue?: { relatedNodes?: { backendDOMNodeId?: number }[] }; attributeValue?: { relatedNodes?: { backendDOMNodeId?: number }[] } }
// A text's children (its InlineTextBoxes, a quarter of a heavy page's nodes) go too: render never goes below a text,
// whose name is its text. lean takes them off the text (childIds); withoutTextBoxes drops the nodes themselves.
export function lean(nodes: Iterable<AXNode>, roles = new Map<unknown, AXValue>()) {
  for (const node of nodes as Iterable<AXNode & { ignoredReasons?: unknown; chromeRole?: unknown }>) {
    if (node.ignoredReasons !== undefined) node.ignoredReasons = undefined
    if (node.chromeRole !== undefined) node.chromeRole = undefined
    const role = node.role
    if (role?.value === 'StaticText' && node.childIds !== undefined) node.childIds = undefined
    if (role !== undefined) {
      const same = roles.get(role.value)
      if (same === undefined) roles.set(role.value, role)
      else if (same !== role && same.type === role.type && Object.keys(same).length === Object.keys(role).length) node.role = same
    }
    const name = node.name as { sources?: Source[] } | undefined
    const sources = name?.sources
    if (!sources) continue
    let kept: Source[] | undefined
    for (const source of sources) {
      if (source.superseded) continue
      let related: { backendDOMNodeId: number }[] | undefined
      for (const list of [source.nativeSourceValue?.relatedNodes, source.attributeValue?.relatedNodes]) {
        if (list) for (const r of list) if (r.backendDOMNodeId !== undefined) (related ??= []).push({ backendDOMNodeId: r.backendDOMNodeId })
      }
      const contents = source.type === 'contents' && !!source.value
      if (!contents && !related) continue
      ;(kept ??= []).push(related ? { ...(contents && CONTENTS), nativeSourceValue: { relatedNodes: related } } : CONTENTS)
    }
    name!.sources = kept
  }
}

// The nodes but those under a text (lean): a new list, the nodes themselves as they are.
export function withoutTextBoxes(nodes: AXNode[]): AXNode[] {
  const texts = new Set<string>()
  for (const node of nodes) if (node.role?.value === 'StaticText') texts.add(node.nodeId)
  return nodes.filter((node) => node.parentId === undefined || !texts.has(node.parentId))
}

// What render and AXCache read of a node, and no more, as the Kothar Chrome extension sends a tree it was asked to trim
// (TRIM_PARAM; agent.js trimTree does the same): a heavy page's tree comes as about a third of what Chrome gives.
// Chrome ignores a parameter it doesn't know, so the same call works on any Chrome's own endpoint, untrimmed.
export const TRIM_PARAM = 'kotharTrim'

export class AXCache {
  // Built on first use, not when the tree is read: a page opened and never read again pays nothing for it.
  private given?: AXNode[]
  private built?: Map<string, AXNode>
  // Each element's node, by backendDOMNodeId; and the nodes each element names (a <label>, an aria-labelledby target).
  private byBackend = new Map<number, string>()
  private labels = new Map<number, Set<string>>()
  private readonly roles = new Map<unknown, AXValue>()
  // Whether these are only the first nodes of a page too big to keep (big-page.ts).
  readonly cut: boolean
  constructor(nodes: AXNode[], cut = false) {
    this.given = nodes
    this.cut = cut
  }
  // Drops what reads don't use from the kept nodes (lean). Safe at any time, even mid-read: nothing a read uses changes.
  lean() {
    if (this.given) {
      lean(this.given, this.roles)
      this.given = withoutTextBoxes(this.given)
      return
    }
    const nodes = this.built
    if (!nodes) return
    lean(nodes.values(), this.roles)
    for (const node of nodes.values()) if (node.parentId !== undefined && nodes.get(node.parentId)?.role?.value === 'StaticText') nodes.delete(node.nodeId)
  }
  private get nodes(): Map<string, AXNode> {
    if (!this.built) {
      this.built = new Map(this.given!.map((n) => [n.nodeId, n]))
      this.given = undefined
      this.index()
    }
    return this.built
  }
  private set nodes(nodes: Map<string, AXNode>) {
    this.built = nodes
  }
  get size() {
    return this.nodes.size
  }
  list(): AXNode[] {
    return [...this.nodes.values()]
  }
  node(id: string) {
    return this.nodes.get(id)
  }
  idOf(backendNodeId: number) {
    // Built first: the index is made with the nodes.
    void this.nodes
    return this.byBackend.get(backendNodeId)
  }
  private index() {
    this.byBackend = new Map()
    this.labels = new Map()
    for (const node of this.nodes.values()) {
      if (node.backendDOMNodeId !== undefined) this.byBackend.set(node.backendDOMNodeId, node.nodeId)
      for (const by of namedBy(node)) {
        let named = this.labels.get(by)
        if (!named) this.labels.set(by, (named = new Set()))
        named.add(node.nodeId)
      }
    }
  }
  // Whether every node that would be read again has all its children here: of a cut tree, one at the cut hasn't, and
  // reading it would bring in the rest of the page.
  holds(parts: Parts): boolean {
    const full = (node: AXNode) => node.role?.value === 'StaticText' || (node.childIds ?? []).every((id) => this.nodes.has(id))
    return [...parts.shallow, ...parts.own].every((id) => full(this.nodes.get(id)!)) && parts.deep.every((id) => this.subtree(id).every(full))
  }
  // The node and everything under it.
  subtree(id: string): AXNode[] {
    const out: AXNode[] = []
    const stack = [id]
    while (stack.length) {
      const node = this.nodes.get(stack.pop()!)
      if (!node) continue
      out.push(node)
      for (const child of node.childIds ?? []) stack.push(child)
    }
    return out
  }
  private ancestors(id: string): string[] {
    const out: string[] = []
    for (let up = this.nodes.get(id)?.parentId; up !== undefined && this.nodes.has(up); up = this.nodes.get(up)?.parentId) out.push(up)
    return out
  }
  // What to read for these changed nodes: none read twice, and with them each node named by its contents around them
  // (a link, a cell, a heading: text changed inside changes its name) and each a changed element names (a field its
  // <label> names), their own nodes alone. Undefined when it should be read whole: a node it doesn't have, the page's
  // root to read whole, or more than maxShare of the tree.
  plan(changed: Parts, maxShare = 0.5): Parts | undefined {
    const all = [...changed.deep, ...changed.shallow, ...changed.own]
    if (all.some((id) => !this.nodes.has(id))) return undefined
    const deep = new Set(changed.deep)
    const inDeep = (id: string, strict = false) => (!strict && deep.has(id)) || this.ancestors(id).some((up) => deep.has(up))
    const deepRoots = [...deep].filter((id) => !inDeep(id, true))
    if (deepRoots.some((id) => !this.nodes.get(id)!.parentId)) return undefined
    let size = 0
    for (const id of deepRoots) size += this.subtree(id).length
    if (size > this.nodes.size * maxShare) return undefined
    const shallow = new Set(changed.shallow.filter((id) => !inDeep(id)))
    const own = new Set<string>()
    const named = (node: AXNode | undefined) => {
      if (node?.backendDOMNodeId !== undefined) for (const id of this.labels.get(node.backendDOMNodeId) ?? []) own.add(id)
    }
    for (const id of changed.own) own.add(id)
    for (const id of all) {
      for (const up of this.ancestors(id)) {
        if (contentsNamed(this.nodes.get(up)!)) own.add(up)
        named(this.nodes.get(up))
      }
      named(this.nodes.get(id))
    }
    for (const id of deepRoots) for (const node of this.subtree(id)) named(node)
    return {
      deep: deepRoots,
      shallow: [...shallow],
      own: [...own].filter((id) => !shallow.has(id) && !inDeep(id)),
    }
  }
  // Puts in the nodes read again: each read whole part, each node read alone, and the new children read whole. What
  // no longer hangs from the root goes, and a node that moved takes its new parent. False when the result doesn't
  // hold together (a node reached twice, no root): the tree is then left as it may be, to be read whole.
  apply(fresh: AXNode[]): boolean {
    lean(fresh, this.roles)
    for (const node of fresh) this.nodes.set(node.nodeId, node)
    const root = [...this.nodes.values()].find((n) => !n.parentId || !this.nodes.has(n.parentId))
    if (!root || root.parentId) return false
    const kept = new Map<string, AXNode>([[root.nodeId, root]])
    const stack = [root]
    while (stack.length) {
      const node = stack.pop()!
      for (const id of node.childIds ?? []) {
        let child = this.nodes.get(id)
        if (!child) continue
        if (kept.has(id)) return false
        if (child.parentId !== node.nodeId) child = { ...child, parentId: node.nodeId }
        kept.set(id, child)
        stack.push(child)
      }
    }
    this.nodes = kept
    this.index()
    return true
  }
}

// The elements a node's name comes from (a <label>, aria-labelledby), by backendDOMNodeId.
function namedBy(node: AXNode): number[] {
  const out: number[] = []
  for (const source of (node.name as { sources?: { superseded?: boolean; nativeSourceValue?: { relatedNodes?: { backendDOMNodeId?: number }[] }; attributeValue?: { relatedNodes?: { backendDOMNodeId?: number }[] } }[] } | undefined)?.sources ?? []) {
    if (source.superseded) continue
    for (const related of [...(source.nativeSourceValue?.relatedNodes ?? []), ...(source.attributeValue?.relatedNodes ?? [])]) {
      if (related.backendDOMNodeId !== undefined) out.push(related.backendDOMNodeId)
    }
  }
  return out
}

// Whether a node's name is made of what's in it.
function contentsNamed(node: AXNode) {
  const role = str(node.role?.value)
  if (role === 'StaticText' || role === 'InlineTextBox' || role === 'RootWebArea') return false
  return !!(node.name as { sources?: { type?: string; superseded?: boolean; value?: unknown }[] } | undefined)?.sources?.some((s) => s.type === 'contents' && !s.superseded && s.value)
}

// A CDP call, as CdpClient.send makes it; a parameter so the frame reading below can be tested with a fake.
export type Send = (method: string, params?: object, sessionId?: string) => Promise<any>

export type FrameNode = { frame: { id: string; url?: string; urlFragment?: string; loaderId?: string }; childFrames?: FrameNode[] }

// Frames inside frames are read this deep, no deeper.
const MAX_FRAME_DEPTH = 6

// One document's tree: the session it's reached through, its frame (undefined: the tab's own document), and whether
// it's that session's own root (read without a frame id). readFrames reads each with getFullAXTree unless given how.
export type Doc = { session: string; frameId?: string; own: boolean }
export type ReadDoc = (doc: Doc) => Promise<AXNode[]>

// Reads a tab's tree and every frame's in it: a same-site iframe through the tab's own session (by its frame id), a
// cross-site one through the session its own target was attached on (children: frame id → session). An iframe whose
// tree can't be read is left out, and shows as not loaded. Chrome leaves a cross-site frame out of its parent's frame
// tree, so one that isn't in it is found by its <iframe> (DOM.getFrameOwner), as Puppeteer finds it, and read beside
// the rest rather than after.
// readDoc: how each document's tree is read (page-reader.ts: only what changed, when its last tree was kept).
export async function readFrames(send: Send, sessionId: string, children: Map<string, string> = new Map(), readDoc?: ReadDoc): Promise<FrameTree> {
  const readTree: ReadDoc =
    readDoc ?? (async ({ session, frameId, own }) => (await send('Accessibility.getFullAXTree', own ? {} : { frameId }, session)).nodes)
  const readFrame = async (node: FrameNode, session: string, own: boolean, depth: number): Promise<FrameTree> => {
    // A frame with a session of its own is that session's root: its tree is read without a frame id.
    const nodes = depth === 0 && session === sessionId ? await top : await readTree({ session, frameId: node.frame.id, own })
    const tree: FrameTree = { session, nodes, children: new Map() }
    if (depth >= MAX_FRAME_DEPTH) return tree
    // Every frame at once: a page with many iframes (ads, embeds) costs one round trip per level, not one per frame.
    const read = async (child: FrameNode) => {
      try {
        const { backendNodeId } = await send('DOM.getFrameOwner', { frameId: child.frame.id }, session)
        const childSession = children.get(child.frame.id)
        if (childSession) {
          const { frameTree } = await send('Page.getFrameTree', {}, childSession)
          return [backendNodeId, await readFrame(frameTree, childSession, true, depth + 1)] as const
        }
        return [backendNodeId, await readFrame(child, session, false, depth + 1)] as const
      } catch {
        // Gone, or not ready: shown as not loaded.
        return undefined
      }
    }
    for (const found of await Promise.all((node.childFrames ?? []).map(read))) if (found) tree.children!.set(found[0], found[1])
    return tree
  }
  // The frames and the tab's own tree at once: the tree doesn't wait on the frames.
  const top = readTree({ session: sessionId, own: true })
  // Not left unhandled while the frame tree is asked for: readFrame below awaits it.
  top.catch(() => {})
  const { frameTree } = await send('Page.getFrameTree', {}, sessionId)
  const listed = new Set<string>()
  const list = (node: FrameNode): void => void (listed.add(node.frame.id), node.childFrames?.forEach(list))
  list(frameTree)
  const unlisted = [...children].filter(([id]) => !listed.has(id))
  const [tree, ...found] = await Promise.all([
    readFrame(frameTree, sessionId, true, 0),
    ...unlisted.map(async ([frameId, childSession]) => {
      try {
        const [{ backendNodeId }, { frameTree: own }] = await Promise.all([send('DOM.getFrameOwner', { frameId }, sessionId), send('Page.getFrameTree', {}, childSession)])
        return [backendNodeId as number, await readFrame(own, childSession, true, 1)] as const
      } catch {
        return undefined
      }
    }),
  ])
  // Under the frame whose tree has its <iframe>: the tab's own document, or a same-site frame in it.
  const holder = (tree: FrameTree, owner: number): FrameTree | undefined =>
    tree.session === sessionId && tree.nodes.some((n) => n.backendDOMNodeId === owner)
      ? tree
      : [...(tree.children?.values() ?? [])].map((child) => holder(child, owner)).find(Boolean)
  for (const each of found) if (each) (holder(tree!, each[0]) ?? tree!).children!.set(each[0], each[1])
  return tree!
}

// The default size of one snapshot, in characters (about 3,400 tokens); a longer page goes on with a cursor.
export const SNAPSHOT_CHARS = 12_000

// The lines from cursor on that fit in maxChars (at least one), and the cursor for the rest, if any.
export function paginate(lines: string[], { cursor = 0, maxChars = SNAPSHOT_CHARS }: { cursor?: number; maxChars?: number } = {}) {
  const from = Math.max(0, Math.min(cursor, lines.length))
  let size = 0
  let to = from
  while (to < lines.length && (to === from || size + lines[to]!.length + 1 <= maxChars)) size += lines[to++]!.length + 1
  return { lines: lines.slice(from, to), ...(to < lines.length && { next: to }), total: lines.length }
}

// What changed between two snapshots of a tab: the lines that are new, each marked "+", under the lines they sit in
// (unmarked, for context), and how many lines went. Lines are compared whole, refs and all, so an element that only
// moved shows as new where it is now.
export function changes(before: string[], after: string[]): { lines: string[]; added: number; removed: number } {
  const left = new Map<string, number>()
  for (const line of before) left.set(line, (left.get(line) ?? 0) + 1)
  const added = new Set<number>()
  after.forEach((line, i) => {
    const count = left.get(line) ?? 0
    if (count) left.set(line, count - 1)
    else added.add(i)
  })
  const removed = [...left.values()].reduce((a, b) => a + b, 0)
  const depthOf = (line: string) => line.length - line.trimStart().length
  const shown = new Set<number>()
  const lines: string[] = []
  for (const i of [...added].sort((a, b) => a - b)) {
    // Its parents, nearest last, that aren't shown yet.
    const context: number[] = []
    let depth = depthOf(after[i]!)
    for (let j = i - 1; j >= 0 && depth > 0; j--) {
      if (depthOf(after[j]!) < depth) {
        depth = depthOf(after[j]!)
        if (!shown.has(j) && !added.has(j)) context.unshift(j)
        else break
      }
    }
    for (const j of context) {
      shown.add(j)
      lines.push(` ${after[j]}`)
    }
    shown.add(i)
    lines.push(`+${after[i]}`)
  }
  return { lines, added: added.size, removed }
}
