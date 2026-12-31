// What the browser tools run in the page, as text: Kothar's own helpers in its isolated world (HELPERS), and the scripts
// behind single actions. Apart from what sends them, so a script reads as one.
import { TRACK } from './track.ts'

// Put in Kothar's world once per document (makeWorld), so each use sends only its name.
export const HELPERS = () => `globalThis.kothar = { idle: ${IDLE}, track: ${TRACK} }`

// Run in the page (Kothar's own isolated world): resolves once its main thread is free and its DOM is still, so what
// an action or a load set going (a framework's render, a response's handler, a fetch started a moment later) has
// happened: two turns in a row of the page's own task queue that each came round at once (nothing else ran between)
// with no change to the DOM. Turns are MessageChannel messages, not timers, which Chrome slows to once a second in a
// background tab; capMs is the most it waits. A request the page starts meanwhile reaches Kothar before this answers.
const IDLE = `(capMs) => new Promise((resolve) => {
  const until = performance.now() + capMs
  let changed = 0
  let seen = 0
  let calm = 0
  let last = performance.now()
  const watch = new MutationObserver((records) => { changed += records.length })
  watch.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
  const { port1, port2 } = new MessageChannel()
  port1.onmessage = () => {
    const now = performance.now()
    calm = now - last < 4 && changed === seen ? calm + 1 : 0
    seen = changed
    last = now
    if (calm < 2 && now < until) return port2.postMessage(0)
    watch.disconnect()
    port1.close()
    resolve(changed)
  }
  port2.postMessage(0)
})`

// Run on the element about to be clicked, with the point: null when the click would reach it (it, something in it, or
// its label is on top), else what's on top, short. Only in the page's top frame, where the point is in the document's
// own terms.
export const COVERED = `function (x, y) {
  if (window !== window.top || !(this instanceof Element)) return null
  const root = this.getRootNode()
  const hit = (typeof root.elementFromPoint === 'function' ? root : document).elementFromPoint(x, y)
  if (!hit || hit === this || this.contains(hit) || hit.contains(this)) return null
  const label = hit.closest('label')
  if (label && label.control === this) return null
  // Named by what's on top as a whole (the banner, not the button in it): the nearest dialog, or fixed or sticky layer.
  let el = hit.closest('dialog, [role=dialog], [role=alertdialog], [aria-modal=true]')
  for (let at = hit; !el && at && at !== document.body; at = at.parentElement) {
    if (/^(fixed|sticky)$/.test(getComputedStyle(at).position)) el = at
  }
  el = el || hit
  const id = el.id ? '#' + el.id : ''
  const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : ''
  const text = (el.getAttribute('aria-label') || el.innerText || '').replace(/\\s+/g, ' ').trim()
  return '<' + el.tagName.toLowerCase() + id + cls + '>' + (text ? ' "' + (text.length > 60 ? text.slice(0, 59) + '…' : text) + '"' : '')
}`

// Run on an element (this) or alone (the page): scrolls by direction (down, up, left, right: most of a screen; top,
// bottom; or pixels, down if positive) or brings the element into view, and says where it got to.
export const SCROLL = `function (how) {
  const el = this instanceof Element ? this : null
  if (el && how === 'into view') {
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    return 'Brought the element into view.'
  }
  const scrolls = (e) => {
    const s = getComputedStyle(e)
    return (/(auto|scroll|overlay)/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 1) || (/(auto|scroll|overlay)/.test(s.overflowX) && e.scrollWidth > e.clientWidth + 1)
  }
  const doc = document.scrollingElement || document.documentElement
  let box = null
  for (let at = el; at && at !== document.body && at !== document.documentElement; at = at.parentElement) if (scrolls(at)) { box = at; break }
  if (!box && !el && doc.scrollHeight <= doc.clientHeight + 1 && doc.scrollWidth <= doc.clientWidth + 1) {
    let best = 0
    for (const e of document.querySelectorAll('*')) {
      if (!scrolls(e)) continue
      const r = e.getBoundingClientRect()
      const area = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0))
      if (area > best) { best = area; box = e }
    }
  }
  const t = box || doc
  const page = t === doc
  const w = page ? innerWidth : t.clientWidth
  const h = page ? innerHeight : t.clientHeight
  const before = [t.scrollLeft, t.scrollTop]
  const px = Number(how)
  if (how === 'top') t.scrollTo({ top: 0, behavior: 'instant' })
  else if (how === 'bottom') t.scrollTo({ top: t.scrollHeight, behavior: 'instant' })
  else if (Number.isFinite(px) && String(how).trim() !== '') t.scrollBy({ top: px, behavior: 'instant' })
  else {
    const by = { down: [0, 0.8 * h], up: [0, -0.8 * h], right: [0.8 * w, 0], left: [-0.8 * w, 0] }[how]
    if (!by) throw new Error('Scroll by down, up, left, right, top, bottom or a number of pixels')
    t.scrollBy({ left: by[0], top: by[1], behavior: 'instant' })
  }
  const what = page ? 'the page' : el && t === el ? 'the element' : el ? 'the box the element is in' : 'the box that scrolls'
  const n = (v) => Math.round(v).toLocaleString('en-US')
  const moved = t.scrollTop !== before[1] || t.scrollLeft !== before[0]
  const across = t.scrollWidth > t.clientWidth + 1 ? ', ' + n(t.scrollLeft) + ' px across' : ''
  const at = n(t.scrollTop) + '–' + n(t.scrollTop + h) + ' px of ' + n(t.scrollHeight) + across
  return moved ? 'Scrolled ' + what + ': now ' + at + '.' : 'Did not scroll ' + what + ': it is at ' + at + ' already.'
}`

// Run on the dragged element with the one to drop on: HTML drag and drop's events, as the browser fires them, sharing one
// DataTransfer; the drop goes to what's under the drop point when it's in the target. Says whether the page took it.
export const HTML_DRAG = `function (to, [x1, y1, x2, y2]) {
  const data = new DataTransfer()
  const fire = (el, type, x, y) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, dataTransfer: data, clientX: x, clientY: y }))
  const under = document.elementFromPoint(x2, y2)
  const over = under && to.contains(under) ? under : to
  fire(this, 'dragstart', x1, y1)
  fire(this, 'drag', x1, y1)
  fire(over, 'dragenter', x2, y2)
  fire(over, 'dragover', x2, y2)
  const taken = !fire(over, 'drop', x2, y2)
  fire(this, 'dragend', x2, y2)
  return taken
}`

// Run in the page: resolves true once text shows in it (case and spacing aside) or an element matching selector is
// visible, or with gone once it doesn't; false after ms. Woken by the page changing, and a slow check for what changes
// without a mutation (a style animating in).
export const WAIT = `(text, selector, gone, ms) => new Promise((resolve) => {
  const norm = (s) => s.replace(/\\s+/g, ' ').toLowerCase()
  const want = text === null ? null : norm(text)
  const shows = (e) => (e.offsetWidth || e.offsetHeight || e.getClientRects().length) && getComputedStyle(e).visibility !== 'hidden'
  const has = () => want !== null ? norm(document.body ? document.body.innerText : '').includes(want) : [...document.querySelectorAll(selector)].some(shows)
  const met = () => (gone ? !has() : !!has())
  if (met()) return resolve(true)
  let last = 0
  let pending
  const check = () => {
    pending = undefined
    last = Date.now()
    if (met()) finish(true)
  }
  const observer = new MutationObserver(() => {
    if (pending) return
    if (Date.now() - last >= 50) check()
    else pending = setTimeout(check, 50)
  })
  const beat = setInterval(check, 250)
  const timer = setTimeout(() => finish(false), ms)
  const finish = (value) => {
    observer.disconnect()
    clearInterval(beat)
    clearTimeout(timer)
    clearTimeout(pending)
    resolve(value)
  }
  observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
})`

// Run in a document: whether it holds text someone typed and hasn't sent. A field counts once it was edited by hand (or by
// Kothar's typing), not by the page's script, or while it has the cursor; an editor (a message box, say) whenever it has
// text. What's typed to find or pick something (a search box, a combobox) isn't work to lose.
export const UNSENT = `(() => {
  const FIND = '[type=search], [name=q], [role=searchbox], [role=combobox], [aria-autocomplete], [list], [role=search] *, search *'
  const FIELD = 'textarea, input:not([type]), input[type=text], input[type=email], input[type=url], input[type=tel], input[type=number], input[type=password]'
  const shows = (el) => el.getClientRects().length > 0
  const typed = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot && typed(el.shadowRoot)) return true
      if (el.matches(FIELD)) {
        if (!el.value.trim() || el.readOnly || el.disabled || el.matches(FIND)) continue
        if (el.matches(':user-valid, :user-invalid') || (root.activeElement === el && shows(el))) return true
      } else if (el.isContentEditable && el.hasAttribute('contenteditable') && !el.matches(FIND) && el.textContent.trim() && shows(el)) return true
    }
    return false
  }
  return typed(document)
})()`
