// TRACK, run in the page by the browser tools (page-reader.ts) to re-read only what changed. In a file of its own so a
// test can run it in jsdom: plain text, imported by nothing in the page.

// The most changed nodes a read takes one by one before it reads the whole tree instead.
const PARTS_MAX = 200

// Run in the page (Kothar's isolated world, so the page never sees it): what changed since it last looked, to re-read
// only those parts of the tree (AXCache). 'start' (just before a whole read) begins watching the DOM's changes, and
// notes each field's state, what has focus and what's modal; 'base' (just after it: the tab's calls run in order, and
// this one runs in the page while Kothar is still taking in the tree) notes each element shown or not and the page's
// text, and if the DOM changed in between, the next 'take' is 'whole', as what the change showed or hid elsewhere
// could have been noted as it is after rather than as the tree has it. 'take' gives each node to read again with how
// (READ_DEEP: it and all in it; READ_SHALLOW: it, and its children that are new; READ_OWN: it alone, though new
// children are read too), as [node, how, node, how, …], and starts again from now; or 'whole' when that can't be told
// (nothing watched, a modal dialog came or went, the text changed with nothing to show for it, too much changed). Each
// open shadow root is watched as the document is: what's in it is in the tree under its host. Where a host's children
// show is up to its shadow tree's slots, so a change to which children it has, to a slot, or to the shadow tree's own
// children, reads the host deep; a shadow root that came since the last look, too. A document's roots are looked for
// in 'start' only once it's known to have some: on the first read of one that does, 'base' finds them, unwatched
// during the read, so the next read is whole, and watched from then on. Children added or removed: their
// parent, shallow. Text changed: the text, deep. An attribute: the element, deep, unless it's only class, style or
// data-*, which change the element's tree only through style; what style shows or hides (a :hover menu, a class on an
// ancestor) is found by looking at every element (checkVisibility): it, deep, and its parent, shallow. A field's value
// or check, and focus (into shadow trees): the element alone (a <select>, deep, for its options). The <head> never
// counts, nor focus on the page itself. A closed shadow root can't be reached from here, as before.
export const READ_DEEP = 0
export const READ_SHALLOW = 1
export const READ_OWN = 2
export const TRACK = `(mode) => {
  const k = (globalThis.kotharWatch ??= {})
  const doc = document
  const shown = (el) => el.checkVisibility({ visibilityProperty: true })
  const state = (el) => el.value + '|' + el.checked + el.indeterminate + el.selectedIndex
  const style = /^(class|style|data-.*)$/
  const options = { subtree: true, childList: true, attributes: true, characterData: true }
  const hostOf = (node) => {
    const root = node.getRootNode()
    return root instanceof ShadowRoot ? root.host : undefined
  }
  const add = (map, node, how) => node && map.set(node, Math.min(map.get(node) ?? 9, how))
  const note = (records) => {
    for (const r of records) {
      const t = r.target
      if (t instanceof ShadowRoot) {
        add(k.changed, t.host, ${READ_DEEP})
        continue
      }
      if (doc.head && doc.head.contains(t)) continue
      const how = r.type === 'childList' ? ${READ_SHALLOW} : r.type === 'attributes' && style.test(r.attributeName) ? ${READ_OWN} : ${READ_DEEP}
      add(k.changed, t, how)
      if (r.type === 'childList' && t.shadowRoot) add(k.changed, t, ${READ_DEEP})
      if (r.type === 'attributes' && r.attributeName === 'slot' && t.parentElement && t.parentElement.shadowRoot) add(k.changed, t.parentElement, ${READ_DEEP})
      if (t.localName === 'slot') add(k.changed, hostOf(t), ${READ_DEEP})
    }
  }
  // Each element in the document and in the open shadow roots in it; a root not watched yet is watched from now, and
  // its host given to found (fn's false stops the walk, and gives false).
  const each = (fn, found) => {
    const roots = [doc]
    for (let i = 0; i < roots.length; i++) {
      for (const el of i ? roots[i].querySelectorAll('*') : doc.getElementsByTagName('*')) {
        if (fn(el) === false) return false
        const root = el.shadowRoot
        if (!root) continue
        roots.push(root)
        if (!k.roots.has(root)) {
          k.roots.add(root)
          k.list.push(root)
          k.watch.observe(root, options)
          if (found) found(el)
        }
      }
    }
    return true
  }
  const deepActive = () => {
    let el = doc.activeElement
    while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement
    return el
  }
  const modalOf = () => {
    for (const root of [doc, ...k.list]) {
      const found = root.querySelector(':modal')
      if (found) return found
    }
    return null
  }
  const rest = () => {
    k.forms = new Map()
    for (const root of [doc, ...k.list]) for (const el of root.querySelectorAll('input, textarea, select')) k.forms.set(el, state(el))
    k.active = deepActive()
    k.modal = modalOf()
    k.changed = new Map()
  }
  if (mode === 'start') {
    if (k.watch) k.watch.disconnect()
    k.watch = new MutationObserver(note)
    k.watch.observe(doc, options)
    k.roots = new WeakSet()
    k.list = []
    // Only a document known to have shadow roots is walked for them here, ahead of the tree's read; on any other the
    // read doesn't wait for a walk, and 'base' finds the roots.
    if (k.shadow) each(() => {})
    rest()
    k.based = false
    return true
  }
  if (mode === 'base') {
    if (!k.watch) return false
    note(k.watch.takeRecords())
    k.shown = new WeakMap()
    // A shadow root that came since 'start' may not be in the tree as it was read.
    let late = false
    each((el) => void k.shown.set(el, shown(el)), () => (late = k.shadow = true))
    k.moved = k.changed.size > 0 || late
    k.text = doc.body ? doc.body.innerText : ''
    k.based = true
    return true
  }
  if (!k.watch || !k.based) return 'whole'
  if (k.moved) {
    k.watch.disconnect()
    k.watch = undefined
    return 'whole'
  }
  note(k.watch.takeRecords())
  const found = k.changed
  each(
    (el) => {
      const now = shown(el)
      const was = k.shown.get(el)
      if (was !== undefined && was !== now) add(found, el, ${READ_DEEP}), add(found, el.parentElement, ${READ_SHALLOW})
      k.shown.set(el, now)
    },
    (host) => add(found, host, ${READ_DEEP}),
  )
  // What the walk's new roots had changed in them before they were watched is in the host's deep read.
  note(k.watch.takeRecords())
  for (const [el, was] of k.forms) if (el.isConnected && state(el) !== was) add(found, el, el.tagName === 'SELECT' ? ${READ_DEEP} : ${READ_OWN})
  const active = deepActive()
  if (active !== k.active) for (const el of [k.active, active]) if (el && el !== doc.body && el !== doc.documentElement) add(found, el, ${READ_OWN})
  const modal = modalOf() !== k.modal
  const now = doc.body ? doc.body.innerText : ''
  const text = now !== k.text
  k.text = now
  rest()
  if (modal || (text && !found.size) || found.size > ${PARTS_MAX}) return 'whole'
  const out = []
  for (const [node, how] of found) {
    if (node === doc || node === doc.documentElement || node === doc.body) {
      if (how === ${READ_DEEP}) return 'whole'
    }
    if (node.isConnected && node !== doc) out.push(node, how)
  }
  return out
}`
