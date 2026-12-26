// The browser tools agents call, as Kothar extension tools on the Kothar MCP server: a few small ones for the usual
// jobs (open a page, read it, find text on it, click, type, tabs, a screenshot, its console and requests) and browser_cdp, the raw DevTools protocol on the chat's
// own tab, for the rest. All of them drive the space's tabs in the user's Chrome over Kothar's own CDP client
// (client.ts), through the Kothar Chrome extension's relay (relay.ts).
import type { ExtensionHost, ExtensionTool, ExtensionValues, McpToolResult } from '@kothar/extension-api'
import { CdpClient, CdpError, nextReady, type Page, Pages, READY_CAP_MS, settle, unlessDialog } from './client.ts'
import { ConsoleLog, EARLIER_REQUESTS, LOG_MAX, NetworkLog } from './logs.ts'
import { ALL_EVENTS, WATCH_EVENTS } from './relay.ts'
import { createQuiet, type Quiet } from './quiet.ts'
import { createLocalFiles, type LocalFiles, pathIn } from './local-files.ts'
import { checkAddress, checkCdp, checkLoose, checkShown, checkUpload, type Verdict, type Where } from './safety.ts'
import { READ_DEEP, READ_SHALLOW, TRACK } from './track.ts'
import { AXCache, type AXNode, changes, type Doc, type Parts, format, interactive, paginate, type FrameNode, type FrameTree, readFrames, type RefTarget, Refs, render, SNAPSHOT_CHARS, TRIM_PARAM } from './snapshot.ts'

// What the tools need from the extension.
export type ToolsOptions = {
  host: () => ExtensionHost | undefined
  spaceIdOf: (chatId: string) => string | undefined
  // The space's DevTools endpoint on the relay, for a call from this chat. Throws, saying why, when the extension isn't
  // connected.
  endpointOf: (spaceId: string, chatId: string) => Promise<string>
  // Listed in the chat's Activity.
  activity: (chatId: string, title: string, detail?: string) => void
  // Whether the browser can be offered at all now (the extension started).
  ready: () => boolean
  // How long the network must be quiet before a page is read (tests: shorter).
  settleMs?: number
  // The most a page that arrived waits to count as ready, still streaming in (tests: shorter).
  readyCapMs?: number
  // Where the space's downloads go, and whether they're saved now (the setting); none: downloads are turned down.
  downloadsDir?: (spaceId: string) => string | undefined
  allowDownloads?: (spaceId: string) => boolean
  // The space's own folders, whose pages open without asking (local-files.ts).
  foldersOf?: (spaceId: string) => string[]
  // Whether the space's connection passes Fetch's events on, so a navigation's download can be taken off its response
  // (an older Kothar Chrome extension doesn't).
  intercept?: (spaceId: string) => boolean
}

// Once a page is ready, the most to wait for its network to go quiet: a page that keeps fetching is read as it is then.
const QUIET_CAP_MS = 1500
// The most the page is asked to stay busy for (IDLE): a page that never stops (an animation in script, a ticker) is
// read as it is then.
const IDLE_CAP_MS = 100
// When the page can't be asked (its isolated world went with a navigation), the quiet that stands in for its answer.
const IDLE_FALLBACK_MS = 60
// A tree this big or bigger is kept between reads so the next re-reads only what changed (AXCache); a smaller one is
// as quick to read whole.
const KEEP_NODES = 1500

// Put in Kothar's world once per document (makeWorld), so each use sends only its name.
const HELPERS = () => `globalThis.kothar = { idle: ${IDLE}, track: ${TRACK} }`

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


// The longest a browser_cdp answer or its events may be, in characters.
export const CDP_RESULT_CHARS = 8_000
const EVENTS_MAX = 50
// The tallest whole-page screenshot, in CSS pixels; a longer page is cut there, and the reply says so.
const FULL_PAGE_MAX = 8_000

// A document's read state: Kothar's world in it, its last tree while TRACK watches it, and whether it's too small to
// keep. The tab is its own document's; docs holds each of its frames' (by session and frame id), so a frame, same-site
// or cross-site, is read again only where it changed, as the tab's own document is.
// undrawn: Chrome isn't drawing the document (QUERY_MS); probe: the query asked last to find out whether it is again.
type DocState = { world?: Promise<number | undefined>; tree?: AXCache; small?: boolean; undrawn?: boolean; probe?: Promise<unknown> }

// Accessibility.queryAXTree answers only once Chrome next draws the document, which it doesn't for a tab behind
// another, a window out of sight or a cross-site frame off screen (getPartialAXTree and getFullAXTree answer at once).
// A read that waits longer than QUERY_MS for one reads its document whole instead, and the document is taken as
// undrawn: from then on a part that needs a query is read whole at once, never waited on, while one query at a time
// (the probe) asks again in the background. The document is drawn again once a probe answers within QUERY_MS. A
// probe is given up after UNDRAWN_MS.
const QUERY_MS = 200
const UNDRAWN_MS = 5 * 60_000

// A tab as the tools know it: its refs, its last snapshot's lines (for changes), and the read a cursor pages through
// (paged), kept until the tab goes to a new page or an agent acts on it, so later parts are cut from the same read
// rather than a new one: quick on a long page, and nothing shifts between parts on a page that keeps changing.
// console and network: what browser_console and browser_network show, kept from the first time an agent asks on the tab.
// paged.key: which part of the page it read (a scope, on screen only, controls only), so a cursor goes on with the same.
// world: the execution context of Kothar's isolated world in its document (IDLE and TRACK run there), made once per
// document. tree: its document's last tree, while TRACK watches what changes in it; small: its last whole read was
// too small to keep. reading: the read going on, so the next waits for it (two at once would each take what changed
// from the other). docs: each of its frames' documents' read state.
type Tab = DocState & {
  refs: Refs
  last?: string[]
  paged?: { lines: string[]; head: string; key: string }
  console?: ConsoleLog
  network?: NetworkLog
  docs?: Map<string, DocState>
  reading?: Promise<unknown>
}
const docKey = (session: string, frameId: string) => `${session} ${frameId}`

// Which part of the page a read takes: one element and what's in it (scope, named by label in the reply), only what's on
// screen (viewport), and only what can be acted on (interactive). None of them: the whole page.
type View = { scope?: RefTarget; label?: string; viewport?: boolean; interactive?: boolean }
const keyOf = (view: View) => (view.scope ? `${view.scope.session}:${view.scope.backendNodeId}` : '') + (view.viewport ? ':v' : '') + (view.interactive ? ':i' : '')

// A box as x, y, width, height; what DOMSnapshot gives of a document's layout (each document's boxes are in its own
// coordinates, from its top); and that layout by element: its box and document, each <iframe> (backend node id) with
// the document in it, and how far each document is scrolled.
type Rect = { x: number; y: number; w: number; h: number }
type Snapshot = {
  documents: {
    nodes: { backendNodeId?: number[]; contentDocumentIndex?: { index: number[]; value: number[] } }
    layout: { nodeIndex: number[]; bounds: number[][] }
    scrollOffsetX?: number
    scrollOffsetY?: number
  }[]
}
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

// The events browser_console and browser_network need passed on, beyond those every tab passes on (agent.js WATCHABLE).
const CONSOLE_EVENTS = ['Runtime.consoleAPICalled', 'Runtime.exceptionThrown', 'Log.entryAdded']
const NETWORK_EVENTS = ['Network.responseReceived', 'Network.webSocketCreated', 'Network.webSocketClosed']
// How many console messages or requests a list shows unless asked for more, and the most a find shows.
const LIST_DEFAULT = 50
const FIND_MAX = 50
// ids: each tab's short id (t3) by its target id, for browser_tabs. A tab keeps its id while it's open and no id is
// given twice, so another chat opening or closing a tab never makes an agent's id point somewhere else.
// loose: the tabs (by session) the user said may be used though Kothar doesn't hold their local pages to the folders.
type Connection = { endpoint: string; client: CdpClient; pages: Pages; tabs: Map<string, Tab>; ids: Map<string, string>; nextId: number; quiet: Quiet; files: LocalFiles; loose: Set<string> }

// Addresses on this computer or the local network: dev servers, mostly, which speak plain http.
const LOCAL_HOST = /^(localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\]|[\w-]+(?:\.[\w-]+)*\.(?:local|localhost))(:\d+)?(?:[/?#]|$)/i
// Schemes a URL may be given with that have no //: everything else needs it, so localhost:3000 isn't read as one.
const NO_SLASH_SCHEMES = /^(about|data|blob|javascript|mailto|chrome|view-source):/i

/** The address browser_open goes to: as given with a scheme, http:// for a local host, else https://. */
/** The address browser_open goes to: as given with a scheme, http:// for a local host, else https://. */
export function addressOf(url: string) {
  if (/^[a-z][\w+.-]*:\/\//i.test(url) || NO_SLASH_SCHEMES.test(url)) return url
  return `${LOCAL_HOST.test(url) ? 'http' : 'https'}://${url}`
}

export function trimmed(text: string, max = CDP_RESULT_CHARS) {
  return text.length > max ? `${text.slice(0, max)}… (${(text.length - max).toLocaleString()} more characters cut)` : text
}

// Keys browser_act's press understands besides a single character: [key, code, keyCode].
const KEYS: Record<string, [string, string, number]> = {
  Enter: ['Enter', 'Enter', 13],
  Tab: ['Tab', 'Tab', 9],
  Escape: ['Escape', 'Escape', 27],
  Backspace: ['Backspace', 'Backspace', 8],
  Delete: ['Delete', 'Delete', 46],
  Space: [' ', 'Space', 32],
  ArrowUp: ['ArrowUp', 'ArrowUp', 38],
  ArrowDown: ['ArrowDown', 'ArrowDown', 40],
  ArrowLeft: ['ArrowLeft', 'ArrowLeft', 37],
  ArrowRight: ['ArrowRight', 'ArrowRight', 39],
  Home: ['Home', 'Home', 36],
  End: ['End', 'End', 35],
  PageUp: ['PageUp', 'PageUp', 33],
  PageDown: ['PageDown', 'PageDown', 34],
}
const MODIFIERS: Record<string, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 }

// Run on the element about to be clicked, with the point: null when the click would reach it (it, something in it, or
// its label is on top), else what's on top, short. Only in the page's top frame, where the point is in the document's
// own terms.
const COVERED = `function (x, y) {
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

// browser_act's actions.
const ACTIONS = ['click', 'hover', 'check', 'uncheck', 'select', 'type', 'drag', 'upload', 'press', 'scroll', 'wait', 'accept', 'dismiss']
// The most steps one browser_act call runs.
const STEPS_MAX = 20
// How long a wait waits unless told, and the most it may; and the quiet that counts as an idle network (as Playwright's
// networkidle).
const WAIT_DEFAULT_MS = 10_000
const WAIT_MAX_MS = 60_000
const IDLE_QUIET_MS = 500
// The longest browser_eval's script may run.
const EVAL_MAX_MS = 30_000
// How many moves a pointer drag makes between where it starts and where it ends.
const DRAG_STEPS = 8

/** A summary's one line, short. */
const clip = (text: string, max = 80) => {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}

// Async, so await may be used in a script.
const AsyncFunction = (async () => {}).constructor as new (body: string) => unknown

/** Whether script parses as one expression (else it's taken as a function body). */
export function isExpression(script: string) {
  try {
    // Parsed only, never run: the page runs it.
    new AsyncFunction(`return (${script}\n)`)
    return true
  } catch {
    return false
  }
}

// Run on an element (this) or alone (the page): scrolls by direction (down, up, left, right: most of a screen; top,
// bottom; or pixels, down if positive) or brings the element into view, and says where it got to.
const SCROLL = `function (how) {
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
const HTML_DRAG = `function (to, [x1, y1, x2, y2]) {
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
const WAIT = `(text, selector, gone, ms) => new Promise((resolve) => {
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

export function createBrowserTools(options: ToolsOptions) {
  const connections = new Map<string, Promise<Connection>>()
  // Each chat's tab (its target id), so chats in one space each keep to their own.
  const current = new Map<string, string>()
  const settleMs = options.settleMs ?? 200
  const readyCapMs = options.readyCapMs ?? READY_CAP_MS

  const connect = async (spaceId: string, chatId: string): Promise<Connection> => {
    const endpoint = await options.endpointOf(spaceId, chatId)
    const pending = connections.get(spaceId)
    const known = await pending?.catch(() => undefined)
    if (known && !known.client.closed && known.endpoint === endpoint) return known
    // Another chat started a connection while this one waited: share it, so two chats in a space never connect twice
    // (each with its own tabs and refs).
    if (connections.get(spaceId) !== pending) return connect(spaceId, chatId)
    known?.client.close()
    const made = (async () => {
      const client = await CdpClient.connect(endpoint)
      // Every tab kept out of the user's way: no prompts, pickers or download bubbles; downloads to the space's folder.
      const files = createLocalFiles(() => options.foldersOf?.(spaceId) ?? [])
      const quiet = createQuiet({
        client,
        folder: () => options.downloadsDir?.(spaceId),
        allowDownloads: () => options.allowDownloads?.(spaceId) ?? true,
        intercept: options.intercept?.(spaceId) ?? true,
        mayLoad: files.loads,
      })
      client.onClose(() => quiet.stop())
      const pages = new Pages(client, (page) => quiet.prepare(page.sessionId))
      const tabs = new Map<string, Tab>()
      // A new document in a tab: its elements are all new, so its refs and last snapshot go.
      client.on('Page.frameNavigated', (params, sessionId) => {
        // A frame's new document: what was kept of its old one goes.
        if (sessionId && typeof params.frame?.id === 'string') for (const tab of tabs.values()) tab.docs?.delete(docKey(sessionId, params.frame.id))
        if (params.frame?.parentId || !sessionId) return
        const page = pages.bySession(sessionId)
        const tab = page && tabs.get(page.targetId)
        if (tab) {
          tab.refs.clear()
          tab.last = undefined
          tab.paged = undefined
          tab.tree = undefined
          tab.small = undefined
          tab.docs = undefined
          // Made now, while the new document loads, so it's there when the page is next asked anything.
          tab.world = makeWorld(client, page!.sessionId, page!.targetId)
          // As DevTools' panels do: the console starts over, and the requests keep the new document's own.
          tab.console?.clear()
          tab.network?.newDocument(params.frame?.loaderId)
        }
      })
      // A tab gone some other way than browser_tabs (the user closed it, the page did, Chrome detached it): what was
      // kept for it goes too (its kept tree is 13-16 MB on a heavy page, its refs, logs and last read), once Pages has
      // dropped it.
      client.on('Target.detachedFromTarget', (_params, sessionId) => {
        if (sessionId !== undefined) return
        queueMicrotask(() => {
          for (const targetId of tabs.keys()) if (!pages.get(targetId)) tabs.delete(targetId)
        })
      })
      // A tab's console and requests, once an agent has asked for them there; only the tab's own page, not its
      // cross-site frames' sessions.
      const recorded = (sessionId: string | undefined) => {
        const page = sessionId ? pages.bySession(sessionId) : undefined
        const tab = page && tabs.get(page.targetId)
        return tab && page ? { tab, url: page.url } : undefined
      }
      const onConsole = (method: string, add: (log: ConsoleLog, params: any, url: string) => void) =>
        client.on(method, (params, sessionId) => {
          const at = recorded(sessionId)
          if (at?.tab.console) add(at.tab.console, params, at.url)
        })
      onConsole('Runtime.consoleAPICalled', (log, params, url) => log.api(params, url))
      onConsole('Runtime.exceptionThrown', (log, params, url) => log.exception(params, url))
      onConsole('Log.entryAdded', (log, params, url) => log.entry(params, url))
      const onNetwork = (method: string, add: (log: NetworkLog, params: any) => void) =>
        client.on(method, (params, sessionId) => {
          const log = recorded(sessionId)?.tab.network
          if (log && typeof params?.requestId === 'string') add(log, params)
        })
      onNetwork('Network.requestWillBeSent', (log, params) => log.sent(params))
      onNetwork('Network.responseReceived', (log, params) => log.response(params))
      onNetwork('Network.loadingFinished', (log, params) => log.finished(params))
      onNetwork('Network.loadingFailed', (log, params) => log.failed(params))
      onNetwork('Network.webSocketCreated', (log, params) => log.socketOpened(params))
      onNetwork('Network.webSocketClosed', (log, params) => log.socketClosed(params))
      await pages.start()
      return { endpoint, client, pages, tabs, ids: new Map(), nextId: 1, quiet, files, loose: new Set<string>() }
    })()
    connections.set(spaceId, made)
    made.catch(() => connections.delete(spaceId))
    return made
  }

  const tabOf = (connection: Connection, page: Page) => {
    let tab = connection.tabs.get(page.targetId)
    if (!tab) connection.tabs.set(page.targetId, (tab = { refs: new Refs() }))
    return tab
  }

  // A tab's short id, given the first time it's needed.
  const idOf = (connection: Connection, targetId: string) => {
    let id = connection.ids.get(targetId)
    if (!id) connection.ids.set(targetId, (id = `t${connection.nextId++}`))
    return id
  }

  // The chat's tab: the one it last used, else a blank or the first one there is; with none, a new one.
  const pageFor = async (chatId: string, connection: Connection, create = true): Promise<Page> => {
    const pages = connection.pages
    let page = pages.get(current.get(chatId) ?? '')
    if (!page) {
      const taken = new Set(current.values())
      const free = pages.list().filter((p) => !taken.has(p.targetId))
      page = free.find((p) => p.url === 'about:blank') ?? free[0]
    }
    if (!page) {
      if (!create) throw new Error('No tab is open: open a page with browser_open first')
      page = await pages.create('about:blank')
    }
    current.set(chatId, page.targetId)
    await pages.prepare(page)
    return page
  }

  // The space's browser and this chat's tab, or why there's none. leaving: the call only sends the tab to another page.
  const open = async (host: ExtensionHost, chatId: string, { create = false, leaving = false } = {}) => {
    const spaceId = options.spaceIdOf(chatId)
    if (!spaceId) throw new Error('This chat has no browser')
    const connection = await connect(spaceId, chatId)
    const page = await pageFor(chatId, connection, create)
    if (!leaving) await mayShow(host, chatId, connection, page)
    return { connection, page }
  }

  // Does what safety.ts says of something a tool is about to do: nothing, asks the user, or refuses.
  const permit = async (host: ExtensionHost, chatId: string, verdict: Verdict) => {
    if (verdict.verdict === 'allow') return
    if (verdict.verdict === 'refuse') throw new Error(verdict.why)
    const answer = await host.requestPermission(chatId, verdict.card)
    if (!answer.allow) throw new Error(answer.message ?? `The user said no to ${verdict.no}`)
  }
  // Local pages open without asking only where Kothar can keep them from loading other files.
  const where = (connection: Connection, page: Page, session?: string): Where => ({ page: page.url, files: connection.quiet.guards(session) ? connection.files : undefined })
  // Before a tab goes to an address: asked if need be, and a yes to a file lasts as long as the connection.
  const mayOpen = async (host: ExtensionHost, chatId: string, connection: Connection, url: string, verdict: Verdict) => {
    await permit(host, chatId, verdict)
    if (verdict.verdict === 'ask') connection.files.give(url)
  }
  // The user said yes to a local file a tab opens. Where Kothar can't hold it, that's a yes to the tab too, not asked again.
  const knownLoose = (connection: Connection, page: Page, url: string) => {
    if (pathIn(url) !== undefined && !connection.quiet.guards(page.sessionId)) connection.loose.add(page.sessionId)
  }
  // Before a tab's page is read or acted on: it may show a local file nobody was asked about, in the page or in a frame
  // of it. Nothing to do for a page of the web, which can't show one.
  const mayShow = async (host: ExtensionHost, chatId: string, connection: Connection, page: Page) => {
    const { client, pages, quiet, files, loose } = connection
    if (!pages.isLocal(page) || loose.has(page.sessionId)) return
    if (quiet.held(page.sessionId)) return mayOpen(host, chatId, connection, page.url, checkShown(page.url, files))
    // A page that was there before Kothar held it: loaded again, now held to its files.
    if (quiet.guards(page.sessionId) && !page.dialog) {
      const { url } = await pages.describe(page)
      if (/^https?:/i.test(url)) return
      if (/^file:/i.test(url)) {
        await mayOpen(host, chatId, connection, url, checkShown(url, files))
        await unlessDialog(client, page, async () => {
          const ready = nextReady(client, page, 10_000, readyCapMs)
          await client.send('Page.reload', {}, page.sessionId)
          await ready
        })
        if (quiet.held(page.sessionId)) return quiet.note(page.sessionId, 'Kothar loaded this page again, to keep it from showing local files outside the folders.')
      }
    }
    await permit(host, chatId, checkLoose(page.url))
    loose.add(page.sessionId)
  }

  // The tab's snapshot as lines, refs kept from earlier ones; with a view, only that part of it.
  const lines = async (connection: Connection, page: Page, view: View = {}) => {
    const [frames, screen] = await Promise.all([framesOf(connection, page), view.viewport ? onScreen(connection.client, page) : undefined])
    await screen?.across(frames)
    const rendered = render(frames, { refs: tabOf(connection, page).refs, ...(view.scope && { scope: view.scope }), ...(screen && { inView: screen.inView }) })
    return { lines: format(view.interactive ? interactive(rendered) : rendered), where: screen?.where }
  }
  // The tab's tree and its frames': each document's (the tab's own, and each frame's) from the last read with only what
  // changed since read again (TRACK, AXCache), when that was kept; else read whole, watching what changes from now on
  // if it's big.
  const framesOf = async (connection: Connection, page: Page): Promise<FrameTree> => {
    const tab = tabOf(connection, page)
    const before = tab.reading
    const reading = (async () => {
      await before?.catch(() => {})
      const send = (method: string, params?: object, sessionId?: string) => connection.client.send(method, params, sessionId)
      const keeps: Promise<unknown>[] = []
      const seen = new Set<string>()
      const frames = await readFrames(send, page.sessionId, page.children, (doc) => readDoc(connection, page, tab, doc, keeps, seen))
      // A frame no longer on the page lets go of what was kept for it.
      for (const key of tab.docs?.keys() ?? []) if (!seen.has(key)) tab.docs!.delete(key)
      return { frames, keep: Promise.all(keeps) }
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
  const readDoc = async (connection: Connection, page: Page, tab: Tab, { session, frameId, own }: Doc, keeps: Promise<unknown>[], seen: Set<string>): Promise<AXNode[]> => {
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
    if (kept && !(mine && page.dialog)) {
      const world = doc.world
      const contextId = await worldIn()
      const now = contextId === undefined ? undefined : await changed(client, session, contextId, kept, doc).catch(() => (lost(world), undefined))
      if (now) {
        doc.tree = kept
        return now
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
    const reading = client.send<{ nodes: AXNode[] }>('Accessibility.getFullAXTree', { ...(!own && { frameId }), [TRIM_PARAM]: true }, session)
    const based = track('base')
    const { nodes } = await reading
    doc.small = nodes.length < KEEP_NODES
    // A big frame's world, made now for its next read, off this one's path.
    if (!doc.small && !mine) void worldIn()
    // Kept once 'base' is back, off the read's own path: the tree is returned at once, and the next read waits for
    // this. Not if the document changed meanwhile (its world changes with it).
    const at = doc.world
    keeps.push(
      Promise.all([watching, based]).then(([on, base]) => {
        if (on === true && base === true && !doc.small && doc.world === at) {
          const tree = new AXCache(nodes)
          doc.tree = tree
          // Off the next read's path: it waits for this keep, while the trim can run as it waits on Chrome.
          setImmediate(() => tree.lean())
        }
      }),
    )
    return nodes
  }

  // A document's tree now: the kept one with each part the page says changed (TRACK, in Kothar's world in it: contextId)
  // read again on its own and put in its place (AXCache). Undefined when it should be read whole instead.
  const changed = async (client: CdpClient, session: string, contextId: number, tree: AXCache, doc: DocState): Promise<AXNode[] | undefined> => {
    const group = 'kothar-track'
    const trim = { [TRIM_PARAM]: true }
    // Each element's part of the tree, it and all in it; undefined when the document isn't being drawn (QUERY_MS).
    const queries = async (backends: number[]): Promise<AXNode[][] | undefined> => {
      if (!backends.length) return []
      const ask = () => Promise.all(backends.map((backendNodeId) => client.send<{ nodes: AXNode[] }>('Accessibility.queryAXTree', { backendNodeId, ...trim }, session, UNDRAWN_MS).then((r) => r.nodes)))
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
      if (!plan) return undefined
      const backendOf = (id: string) => tree.node(id)!.backendDOMNodeId
      const alone = [...plan.shallow, ...plan.own]
      const [whole, single] = await Promise.all([
        queries(plan.deep.map((id) => backendOf(id)!)),
        Promise.all(alone.map((id) => client.send<{ nodes: AXNode[] }>('Accessibility.getPartialAXTree', { backendNodeId: backendOf(id), fetchRelatives: false, ...trim }, session).then((r) => r.nodes.find((n) => n.nodeId === id)))),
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
      return tree.apply(fresh) ? tree.list() : undefined
    } finally {
      void client.send('Runtime.releaseObjectGroup', { objectGroup: group }, session).catch(() => {})
    }
  }

  // The nearest node the tree has around an element it doesn't (one that wasn't shown, say): its ancestors, as Chrome
  // gives them with it.
  const nearestKept = async (client: CdpClient, session: string, tree: AXCache, backendNodeId: number) => {
    const { nodes } = await client.send<{ nodes: AXNode[] }>('Accessibility.getPartialAXTree', { backendNodeId, fetchRelatives: true }, session)
    const byId = new Map(nodes.map((n) => [n.nodeId, n]))
    let at = nodes.find((n) => n.backendDOMNodeId === backendNodeId)
    for (; at; at = at.parentId === undefined ? undefined : byId.get(at.parentId)) if (tree.node(at.nodeId) && at.backendDOMNodeId !== undefined) return at.nodeId
    return undefined
  }

  // The page's lines and its header, read at once (each is a round trip to Chrome).
  const read = async (connection: Connection, page: Page, view: View = {}): Promise<[string[], string]> => {
    const [{ lines: all, where }, head] = await Promise.all([lines(connection, page, view), header(connection, page)])
    const parts = [view.label && `Only ${view.label} and what's in it.`, where, view.interactive && 'Only what can be acted on, under its headings and landmarks.'].filter(Boolean)
    return [all, parts.length ? `${head}\n${parts.join(' ')}` : head]
  }

  // Where each element is (DOMSnapshot's layout boxes), against what's on screen now: the tab's own document and its
  // same-site frames in one call, then each cross-site frame on screen through its own session, once the frames are
  // read (across). A frame's part on screen is where its <iframe> and the screen overlap, in the frame's own document
  // (each document's boxes are its own, from its top, and it may be scrolled). An element with no box (display:
  // contents), or in a frame that can't be placed, isn't known, so a read keeps it.
  const onScreen = async (client: CdpClient, page: Page) => {
    type Metrics = { cssLayoutViewport: { pageX: number; pageY: number; clientWidth: number; clientHeight: number }; cssContentSize: { height: number } }
    const capture = (session: string) => client.send<Snapshot>('DOMSnapshot.captureSnapshot', { computedStyles: [] }, session)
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

  const header = async (connection: Connection, page: Page) => {
    const { url, title } = await connection.pages.describe(page)
    return `Tab: ${title ? `${title} — ` : ''}${url}`
  }

  // What the agent hears while a JavaScript dialog is open on its tab: the page is frozen until it's answered.
  const dialogText = (page: Page) => {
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
  const snapshotText = async (connection: Connection, page: Page, cursor = 0, view: View = {}, maxChars = SNAPSHOT_CHARS) => {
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
  const changesText = async (connection: Connection, page: Page) => {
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

  // Waits for what an action set off, and no longer: the requests it started, or a new page to be ready, then a quiet
  // network (up to QUIET_CAP_MS), and the page itself done with it (IDLE). An action that sets nothing off is done as soon
  // as the page says so, a few milliseconds. Says whether the tab went to a new page, or 'dialog' when the action opened
  // a JavaScript dialog, which pauses the page until it's answered.
  const afterAction = async (connection: Connection, page: Page, run: () => Promise<unknown>): Promise<boolean | 'dialog'> => {
    const client = connection.client
    const url = page.url
    // The page is about to change: a cursor from before reads it again.
    tabOf(connection, page).paged = undefined
    // Made when a navigation starts, so its document's ready events are the ones waited for.
    let ready: Promise<unknown> | undefined
    const started = (params: { frameId?: string }, sessionId: string | undefined) => {
      if (sessionId === page.sessionId && params.frameId === page.targetId) ready ??= nextReady(client, page, 10_000, readyCapMs)
    }
    const offs = [client.on('Page.frameRequestedNavigation', started), client.on('Page.frameStartedLoading', started)]
    const idle = idleOf(connection, page)
    try {
      const how = await unlessDialog(client, page, async () => {
        await run()
        // Going to a new page: its own wait below.
        await settle(client, page, { timeoutMs: QUIET_CAP_MS, quietMs: 0, idle: () => (ready ? Promise.resolve() : idle()) })
      })
      if (how === 'dialog') return how
    } finally {
      for (const off of offs) off()
    }
    if (ready && (await unlessDialog(client, page, () => settle(client, page, { load: ready, timeoutMs: 10_000, quietMs: settleMs, capMs: QUIET_CAP_MS, loadedQuietMs: 0, idle: idleOf(connection, page) }))) === 'dialog') {
      return 'dialog'
    }
    // A download it set off: saved before the agent hears what changed, so its note comes with this result.
    await connection.quiet.settled(page.sessionId)
    return ready !== undefined || page.url !== url
  }

  // Kothar's isolated world in the tab's document: its execution context, made once per document.
  // With Kothar's helpers in it (IDLE, TRACK); undefined when it can't be made.
  // A frame's document too: its frame id, through the session it's reached by.
  const makeWorld = async (client: CdpClient, session: string, frameId: string) => {
    try {
      const { executionContextId } = await client.send<{ executionContextId?: number }>('Page.createIsolatedWorld', { frameId, worldName: 'kothar' }, session)
      if (executionContextId === undefined) return undefined
      await evaluate(client, session, HELPERS(), 5000, executionContextId)
      return executionContextId
    } catch {
      return undefined
    }
  }
  const worldOf = (connection: Connection, page: Page) => {
    const tab = tabOf(connection, page)
    tab.world ??= makeWorld(connection.client, page.sessionId, page.targetId)
    return tab.world
  }

  // Asks the tab's page whether it's done (IDLE), in Kothar's isolated world in it (made once per document, so the page
  // never sees it and can't change what it uses). If the page can't be asked, a short quiet stands in.
  const idleOf = (connection: Connection, page: Page) => async () => {
    const client = connection.client
    const tab = tabOf(connection, page)
    const contextId = await worldOf(connection, page)
    const world = tab.world
    try {
      await evaluate(client, page.sessionId, `kothar.idle(${IDLE_CAP_MS})`, IDLE_CAP_MS + 5000, contextId)
    } catch {
      // Its document went (a navigation), or the page couldn't run it: make the world again next time.
      if (tab.world === world) tab.world = undefined
      await new Promise((resolve) => setTimeout(resolve, IDLE_FALLBACK_MS))
    }
  }

  const target = (connection: Connection, page: Page, ref: unknown) => {
    if (typeof ref !== 'string' || !ref.trim()) throw new Error('Give the ref of an element from the snapshot, e.g. e12')
    const found = tabOf(connection, page).refs.get(ref.trim())
    if (!found) throw new Error(`No element ${ref} on this page: take a browser_snapshot for current refs`)
    return found
  }

  // The first element on the tab's page (its own document, not its frames') that matches a CSS selector.
  const bySelector = async (client: CdpClient, page: Page, selector: string): Promise<RefTarget> => {
    const { result, exceptionDetails } = await client.send<{ result: { objectId?: string; subtype?: string }; exceptionDetails?: unknown }>(
      'Runtime.evaluate',
      { expression: `document.querySelector(${JSON.stringify(selector)})` },
      page.sessionId,
    )
    if (exceptionDetails) throw new Error(`${JSON.stringify(selector)} is not a CSS selector`)
    if (!result.objectId) throw new Error(`Nothing on the page matches ${JSON.stringify(selector)}`)
    try {
      const { node } = await client.send<{ node: { backendNodeId: number } }>('DOM.describeNode', { objectId: result.objectId }, page.sessionId)
      return { session: page.sessionId, backendNodeId: node.backendNodeId }
    } finally {
      void client.send('Runtime.releaseObject', { objectId: result.objectId }, page.sessionId).catch(() => {})
    }
  }

  // An element named by a ref (e12) or, failing that, a CSS selector.
  const element = async (connection: Connection, page: Page, ref: unknown, selector: unknown): Promise<RefTarget & { name: string }> => {
    if (typeof ref === 'string' && ref.trim()) return { ...target(connection, page, ref), name: ref.trim() }
    if (typeof selector === 'string' && selector.trim()) return { ...(await bySelector(connection.client, page, selector.trim())), name: JSON.stringify(selector.trim()) }
    throw new Error('Give the ref of an element from the snapshot (e12), or a CSS selector')
  }

  // The element's middle on the screen, scrolled into view first.
  const pointOf = async (client: CdpClient, session: string, backendNodeId: number, scroll = true) => {
    if (scroll) await client.send('DOM.scrollIntoViewIfNeeded', { backendNodeId }, session).catch(() => {})
    const { quads } = await client.send<{ quads: number[][] }>('DOM.getContentQuads', { backendNodeId }, session)
    const quad = quads.find((q) => q.length === 8)
    if (!quad) throw new Error('That element is not visible on the page')
    const x = (quad[0]! + quad[2]! + quad[4]! + quad[6]!) / 4
    const y = (quad[1]! + quad[3]! + quad[5]! + quad[7]!) / 4
    return { x, y }
  }

  // The three mouse events go together, not each after the last's answer: Chrome runs a session's calls in order. First
  // what's under the pointer: something on top (a cookie banner, a sticky header, a modal) would take the click, so the
  // agent hears what covers it instead.
  const click = async (client: CdpClient, session: string, backendNodeId: number, ref: string) => {
    const { x, y } = await pointOf(client, session, backendNodeId)
    const cover = await onElement<string | null>(client, session, backendNodeId, COVERED, [x, y]).catch(() => null)
    if (typeof cover === 'string' && cover) {
      throw new Error(`${ref} is covered by ${cover}, which would take the click: close it or scroll it away first, or focus ${ref} and press Enter`)
    }
    await Promise.all([
      client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, session),
      client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, session),
      client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, session),
    ])
  }

  // Runs a function on the element in the page, with its result by value.
  const onElement = async <T>(client: CdpClient, session: string, backendNodeId: number, fn: string, args: unknown[] = []) => {
    const { object } = await client.send<{ object: { objectId: string } }>('DOM.resolveNode', { backendNodeId }, session)
    try {
      const { result, exceptionDetails } = await client.send<{ result: { value?: T }; exceptionDetails?: { exception?: { description?: string } } }>(
        'Runtime.callFunctionOn',
        { objectId: object.objectId, functionDeclaration: fn, arguments: args.map((value) => ({ value })), returnByValue: true, awaitPromise: true },
        session,
      )
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description?.split('\n')[0] ?? 'The page threw')
      return result.value as T
    } finally {
      void client.send('Runtime.releaseObject', { objectId: object.objectId }, session).catch(() => {})
    }
  }

  // A key combination (Control+a) as the two events that press it.
  const keysOf = (combo: string) => {
    const parts = combo.split('+').filter(Boolean)
    const name = parts.pop() ?? ''
    let modifiers = 0
    for (const part of parts) {
      const bit = MODIFIERS[part]
      if (!bit) throw new Error(`Unknown modifier ${part}: use Alt, Control, Meta or Shift`)
      modifiers |= bit
    }
    const known = KEYS[name]
    if (!known && [...name].length !== 1) throw new Error(`Unknown key ${name}: a single character, or one of ${Object.keys(KEYS).join(', ')}`)
    const [key, code, keyCode] = known ?? [name, name.length === 1 && /[a-z]/i.test(name) ? `Key${name.toUpperCase()}` : '', name.toUpperCase().charCodeAt(0)]
    const text = modifiers & ~MODIFIERS.Shift! ? undefined : key === 'Enter' ? '\r' : key.length === 1 ? key : undefined
    const base = { key, code, windowsVirtualKeyCode: keyCode, modifiers }
    return [{ type: text ? 'keyDown' : 'rawKeyDown', ...base, ...(text && { text }) }, { type: 'keyUp', ...base }]
  }
  const press = (client: CdpClient, session: string, combo: string) =>
    Promise.all(keysOf(combo).map((event) => client.send('Input.dispatchKeyEvent', event, session)))

  // Asks the user first when the settings say so, as an engine's own tool would.
  const allowed = async (host: ExtensionHost, chatId: string, values: ExtensionValues, name: string, summary: string, input: unknown, changes = true) => {
    if (!values.askEachAction) return
    const answer = await host.requestPermission(chatId, { name, summary, kind: 'other', input }, { changes })
    if (!answer.allow) throw new Error(answer.message ?? 'The user said no')
  }

  type Run = (input: Record<string, any>, call: { caller: { id: string }; values: ExtensionValues; host: ExtensionHost }) => Promise<unknown>
  // Every tool: offered in a space while the browser can run; each call listed in the Activity, and asked about first
  // when the setting says so.
  const tool = (
    name: string,
    description: string,
    properties: Record<string, object>,
    required: string[],
    summary: (input: Record<string, any>) => string,
    run: Run,
    reads = false,
  ): ExtensionTool => ({
    name,
    description,
    inputSchema: { type: 'object', properties, ...(required.length && { required }) },
    offered: (caller) => options.ready() && !!options.spaceIdOf(caller.id),
    async run(input, call) {
      const said = summary(input)
      options.activity(call.caller.id, `${name}${said ? `: ${said}` : ''}`)
      await allowed(call.host, call.caller.id, call.values, name, `Browser: ${name}${said ? ` ${said}` : ''}`, input, !reads)
      try {
        return withNotes(await run(input, call), await notesOf(call.caller.id))
      } catch (error) {
        if (error instanceof CdpError) throw new Error(`${error.method}: ${error.message}`)
        throw error
      }
    },
  })

  // What happened on the chat's tab that the agent should hear (downloads, prompts turned down): told once.
  const notesOf = async (chatId: string): Promise<string[]> => {
    const spaceId = options.spaceIdOf(chatId)
    const connection = spaceId ? await connections.get(spaceId)?.catch(() => undefined) : undefined
    const page = connection?.pages.get(current.get(chatId) ?? '')
    return connection && page ? connection.quiet.notes(page.sessionId) : []
  }
  const withNotes = (result: unknown, notes: string[]): unknown => {
    if (!notes.length) return result
    const text = notes.join('\n')
    if (typeof result === 'string') return `${result}\n${text}`
    const mcp = result as McpToolResult | undefined
    if (mcp && Array.isArray(mcp.content)) return { ...mcp, content: [...mcp.content, { type: 'text' as const, text }] }
    return result
  }

  const REF = { type: 'string', description: 'An element ref from the snapshot, e.g. e12' }
  const STR = { type: 'string' }
  const BOOL = { type: 'boolean' }
  const LIMIT = { type: 'integer', minimum: 1, maximum: LOG_MAX, description: `How many of the newest to show; default ${LIST_DEFAULT}` }
  const limitOf = (input: Record<string, any>) => Math.max(1, Math.min(LOG_MAX, Math.floor(Number(input.limit)) || LIST_DEFAULT))

  // Asks the tab to pass these events on too (the relay; a plain Chrome sends them anyway once their domain is on).
  const watch = (connection: Connection, page: Page, methods: string[]) =>
    connection.client.send(WATCH_EVENTS, { methods }, page.sessionId).catch(() => {})

  // The tab's console, kept from the first ask on: Runtime.enable and Log.enable hand over what the page logged before.
  const consoleOf = async (connection: Connection, page: Page) => {
    const tab = tabOf(connection, page)
    if (tab.console) return tab.console
    if (page.dialog) throw new Error(dialogText(page))
    const log = new ConsoleLog()
    tab.console = log
    try {
      await watch(connection, page, CONSOLE_EVENTS)
      await Promise.all([connection.client.send('Runtime.enable', {}, page.sessionId), connection.client.send('Log.enable', {}, page.sessionId)])
    } catch (error) {
      tab.console = undefined
      throw error
    }
    return log
  }

  // The tab's requests, recorded from the first ask on, after those the page's own timing list already holds.
  const networkOf = async (connection: Connection, page: Page) => {
    const tab = tabOf(connection, page)
    if (tab.network) return tab.network
    if (page.dialog) throw new Error(dialogText(page))
    const log = new NetworkLog()
    await watch(connection, page, NETWORK_EVENTS)
    const { result } = await connection.client
      .send<{ result: { value?: unknown } }>('Runtime.evaluate', { expression: EARLIER_REQUESTS, returnByValue: true }, page.sessionId, 5000)
      .catch(() => ({ result: {} as { value?: unknown } }))
    log.earlier(result.value)
    tab.network = log
    return log
  }

  // The lines of the tab's page that hold text, each with its ref, or the ref of the control it sits in.
  const find = async (connection: Connection, page: Page, text: string) => {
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

  // Types into the focused element: what's in it is selected and replaced, unless append; submit presses Enter after.
  const typeInto = async (client: CdpClient, at: RefTarget, text: string, append: boolean, submit: boolean) => {
    await client.send('DOM.focus', { backendNodeId: at.backendNodeId }, at.session)
    if (!append) {
      await onElement(
        client,
        at.session,
        at.backendNodeId,
        `function () {
          if ('value' in this && typeof this.select === 'function') this.select()
          else if (this.isContentEditable) { const range = document.createRange(); range.selectNodeContents(this); const s = getSelection(); s.removeAllRanges(); s.addRange(range) }
        }`,
      )
      await Promise.all([
        client.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 }, at.session),
        client.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 }, at.session),
        client.send('Input.insertText', { text }, at.session),
      ])
    } else await client.send('Input.insertText', { text }, at.session)
    if (submit) await press(client, at.session, 'Enter')
  }

  // Scrolls the page, or the box an element sits in, and says where it got to. With an element and no direction, it's
  // brought into view. Script, not wheel events: it lands at once (smooth scrolling off for it), and a page that
  // doesn't scroll itself (an app with its own scroller) scrolls its biggest box on screen.
  const scroll = async (client: CdpClient, page: Page, at: (RefTarget & { name: string }) | undefined, value: string) => {
    const fn = SCROLL
    const args = [value]
    const said = at
      ? await onElement<string>(client, at.session, at.backendNodeId, fn, args)
      : await evaluate<string>(client, page.sessionId, `(${fn}).apply(null, ${JSON.stringify(args)})`)
    return at ? said.replace('the element', at.name) : said
  }

  // Runs script in the tab's page, its result by value; the page's own error, short, if it threw.
  const evaluate = async <T>(client: CdpClient, session: string, expression: string, timeoutMs?: number, contextId?: number) => {
    const { result, exceptionDetails } = await client.send<{ result: { value?: T; type?: string; description?: string }; exceptionDetails?: { text?: string; exception?: { description?: string } } }>(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true, ...(contextId && { contextId }) },
      session,
      timeoutMs,
    )
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description?.split('\n')[0] ?? exceptionDetails.text ?? 'The page threw')
    return result.value as T
  }

  // Drags one element onto another. A source marked draggable (HTML drag and drop) gets the drag events in the page
  // with one DataTransfer between them: Chrome's own drag would be the computer's, under the user's pointer. Anything
  // else (sortable lists, sliders, canvases that follow the pointer) gets the mouse pressed on it, moved over in steps
  // and let go on the other, with Chrome told to keep any drag it starts to itself.
  const drag = async (client: CdpClient, from: RefTarget & { name: string }, to: RefTarget & { name: string }) => {
    if (from.session !== to.session) throw new Error(`${from.name} and ${to.name} are in different frames: drag within one`)
    const start = await pointOf(client, from.session, from.backendNodeId)
    const end = await pointOf(client, to.session, to.backendNodeId, false).catch(() => undefined)
    if (!end) throw new Error(`${to.name} isn't on screen with ${from.name}: scroll so both show, then drag`)
    const html = await onElement<boolean>(client, from.session, from.backendNodeId, `function () { return !!this.closest('[draggable=true]') }`)
    if (html) {
      const { object } = await client.send<{ object: { objectId: string } }>('DOM.resolveNode', { backendNodeId: to.backendNodeId }, to.session)
      const source = await client.send<{ object: { objectId: string } }>('DOM.resolveNode', { backendNodeId: from.backendNodeId }, from.session)
      try {
        const { exceptionDetails } = await client.send<{ exceptionDetails?: { exception?: { description?: string } } }>(
          'Runtime.callFunctionOn',
          { objectId: source.object.objectId, functionDeclaration: HTML_DRAG, arguments: [{ objectId: object.objectId }, { value: [start.x, start.y, end.x, end.y] }], returnByValue: true },
          from.session,
        )
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description?.split('\n')[0] ?? 'The page threw')
      } finally {
        for (const id of [object.objectId, source.object.objectId]) void client.send('Runtime.releaseObject', { objectId: id }, from.session).catch(() => {})
      }
      return
    }
    await client.send('Input.setInterceptDrags', { enabled: true }, from.session).catch(() => {})
    try {
      const mouse = (type: string, { x, y }: { x: number; y: number }, extra: object = {}) =>
        client.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', ...extra }, from.session)
      await mouse('mouseMoved', start, { button: 'none' })
      await mouse('mousePressed', start, { clickCount: 1, buttons: 1 })
      // In steps, each answered before the next, so a list that starts dragging after a few pixels sees it start.
      for (let i = 1; i <= DRAG_STEPS; i++) {
        await mouse('mouseMoved', { x: start.x + ((end.x - start.x) * i) / DRAG_STEPS, y: start.y + ((end.y - start.y) * i) / DRAG_STEPS }, { buttons: 1 })
      }
      await mouse('mouseReleased', end, { clickCount: 1, buttons: 0 })
    } finally {
      void client.send('Input.setInterceptDrags', { enabled: false }, from.session).catch(() => {})
    }
  }

  // Waits until text shows on the tab's page (or, with gone, stops showing), an element matching a selector shows (or
  // goes), or the network goes quiet; at most timeoutMs. Watched in the page, which answers when it happens: no polling
  // from here. A navigation meanwhile is waited through, and the new page watched. Says how long it took.
  // The documents of a tab's frames, as [session, execution context]: same-site ones in an isolated world of their
  // own (it sees the same page, whatever its origin), and cross-site ones through their own sessions, theirs too. A
  // frame that can't be reached is left out.
  const frameDocs = async (client: CdpClient, page: Page) => {
    const docs: [string, number | undefined][] = []
    const add = async (session: string, own: boolean) => {
      if (own) docs.push([session, undefined])
      const { frameTree } = await client.send<{ frameTree: FrameNode }>('Page.getFrameTree', {}, session)
      const ids: string[] = []
      const walk = (node: FrameNode): void => node.childFrames?.forEach((child) => void (ids.push(child.frame.id), walk(child)))
      walk(frameTree)
      await Promise.all(
        ids.map(async (frameId) => {
          const world = await client.send<{ executionContextId: number }>('Page.createIsolatedWorld', { frameId, worldName: 'kothar' }, session).catch(() => undefined)
          if (world?.executionContextId) docs.push([session, world.executionContextId])
        }),
      )
    }
    await Promise.all([add(page.sessionId, false), ...[...page.children.values()].map((session) => add(session, true))].map((p) => p.catch(() => {})))
    return docs
  }

  const waitFor = async (connection: Connection, page: Page, input: Record<string, any>) => {
    const client = connection.client
    const timeoutMs = Math.max(0, Math.min(WAIT_MAX_MS, Number(input.timeout) || WAIT_DEFAULT_MS))
    const text = typeof input.text === 'string' && input.text.trim() ? input.text.replace(/\s+/g, ' ').trim() : undefined
    const selector = typeof input.selector === 'string' && input.selector.trim() ? input.selector.trim() : undefined
    const gone = input.gone === true
    const began = Date.now()
    const took = () => `${((Date.now() - began) / 1000).toFixed(1)} s`
    const secs = `${(timeoutMs / 1000).toLocaleString()} s`
    if (!text && !selector) {
      if (!input.idle) throw new Error('Say what to wait for: text, selector (either with gone: true to wait for it to go), or idle: true')
      const how = await settle(client, page, { timeoutMs, quietMs: IDLE_QUIET_MS })
      if (how !== 'settled') throw new Error(`The network was still busy after ${secs}`)
      return `The network went quiet after ${took()}.`
    }
    const what = text ? JSON.stringify(text) : `An element matching ${JSON.stringify(selector)}`
    for (;;) {
      const left = timeoutMs - (Date.now() - began)
      try {
        const watch = `(${WAIT})(${JSON.stringify(text ?? null)}, ${JSON.stringify(selector ?? null)}, ${gone}, ${Math.max(0, left)})`
        // The tab's document, and each frame's in it: one that goes away counts as without it.
        const tab = evaluate<boolean>(client, page.sessionId, watch, left + 2000)
        // Its failure is taken below; meanwhile, while the frames are found, it isn't an unhandled one.
        tab.catch(() => {})
        const each = [
          tab,
          ...(await frameDocs(client, page)).map(([session, contextId]) => evaluate<boolean>(client, session, watch, left + 2000, contextId).catch(() => gone)),
        ]
        // Shown in any of them, or gone from all.
        const met = gone ? (await Promise.all(each)).every(Boolean) : await new Promise<boolean>((resolve, reject) => {
          let open = each.length
          for (const one of each) one.then((yes) => (yes ? resolve(true) : --open || resolve(false)), reject)
        })
        if (met) return `${what} ${gone ? 'went' : 'showed'} after ${took()}.`
        throw new Error(`${what} ${gone ? 'was still on the page' : "didn't show"} after ${secs}`)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        // The page went away under the watch: watch the next one once it's ready.
        if (!/context was destroyed|navigated or closed|Cannot find context/i.test(message) || Date.now() - began >= timeoutMs) {
          if (/SyntaxError|not a valid selector/i.test(message)) throw new Error(`${JSON.stringify(selector)} is not a CSS selector`)
          throw error
        }
        await nextReady(client, page, Math.max(1, timeoutMs - (Date.now() - began)), readyCapMs).catch(() => {})
      }
    }
  }

  // One action on the chat's tab (browser_act's input, or a step of its steps). Says whether the tab went to a new page
  // (or 'dialog': one opened), and anything worth saying beyond what changed (where a scroll got to, how long a wait
  // took).
  const actOnce = async (connection: Connection, page: Page, input: Record<string, any>, chatId: string, host: ExtensionHost): Promise<{ navigated: boolean | 'dialog'; note?: string }> => {
    const client = connection.client
    const action = String(input.action ?? '')
    if (action === 'accept' || action === 'dismiss') {
      const dialog = page.dialog
      if (!dialog) throw new Error('No dialog is open on your tab')
      // Answered: the page runs again, and what it does next (a navigation, another dialog) is waited for as usual.
      page.dialog = undefined
      const answer = { accept: action === 'accept', ...(input.value !== undefined && { promptText: String(input.value) }) }
      const navigated = await afterAction(connection, page, () =>
        client.send('Page.handleJavaScriptDialog', answer, page.sessionId).catch((error) => {
          page.dialog ??= dialog
          throw error
        }),
      )
      return { navigated }
    }
    if (page.dialog) return { navigated: 'dialog' }
    if (action === 'wait') {
      const url = page.url
      tabOf(connection, page).paged = undefined
      const note = await waitFor(connection, page, input)
      return { navigated: page.url !== url, note }
    }
    let note: string | undefined
    const navigated = await afterAction(connection, page, async () => {
      if (action === 'press') {
        await permit(host, chatId, checkCdp('Input.dispatchKeyEvent', keysOf(String(input.value ?? ''))[0], { page: page.url }))
        if (input.ref || input.selector) {
          const at = await element(connection, page, input.ref, input.selector)
          await client.send('DOM.focus', { backendNodeId: at.backendNodeId }, at.session)
        }
        return press(client, page.sessionId, String(input.value ?? ''))
      }
      if (action === 'scroll') {
        const at = input.ref || input.selector ? await element(connection, page, input.ref, input.selector) : undefined
        note = await scroll(client, page, at, String(input.value ?? (at ? 'into view' : 'down')))
        return
      }
      const at = await element(connection, page, input.ref, input.selector)
      if (action === 'click') return click(client, at.session, at.backendNodeId, at.name)
      if (action === 'type') return typeInto(client, at, String(input.text ?? input.value ?? ''), input.append === true, input.submit === true)
      if (action === 'drag') {
        const to = String(input.to ?? '').trim()
        if (!to) throw new Error('Give to: the ref (or CSS selector) of the element to drop on')
        return drag(client, at, /^\[?e\d+\]?$/.test(to) ? await element(connection, page, to, undefined) : await element(connection, page, undefined, to))
      }
      if (action === 'hover') {
        const { x, y } = await pointOf(client, at.session, at.backendNodeId)
        return client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, at.session)
      }
      if (action === 'check' || action === 'uncheck') {
        const checked = await onElement<boolean>(client, at.session, at.backendNodeId, 'function () { return this.checked ?? this.getAttribute("aria-checked") === "true" }')
        if (checked !== (action === 'check')) await click(client, at.session, at.backendNodeId, at.name)
        return
      }
      if (action === 'select') {
        const wanted = String(input.value ?? '')
        const picked = await onElement<string | null>(
          client,
          at.session,
          at.backendNodeId,
          `function (wanted) {
            if (!(this instanceof HTMLSelectElement)) throw new Error('Not a <select>: click it and the option instead')
            const option = [...this.options].find((o) => o.label === wanted || o.value === wanted || o.text.trim() === wanted)
            if (!option) return null
            option.selected = true
            this.dispatchEvent(new Event('input', { bubbles: true }))
            this.dispatchEvent(new Event('change', { bubbles: true }))
            return option.label
          }`,
          [wanted],
        )
        if (picked === null) throw new Error(`No option ${JSON.stringify(wanted)} in that list`)
        return
      }
      if (action === 'upload') {
        const files = Array.isArray(input.files) ? input.files.map(String) : []
        if (!files.length || files.some((f) => !f.startsWith('/'))) throw new Error('Give files as absolute paths')
        await permit(host, chatId, checkUpload(files, { page: page.url }))
        return client.send('DOM.setFileInputFiles', { files, backendNodeId: at.backendNodeId }, at.session)
      }
      throw new Error(`Unknown action ${action}`)
    })
    return { navigated, ...(note && { note }) }
  }

  // A step as the Activity and a failure name it: "click e12", "wait "Saved"".
  const stepName = (input: Record<string, any>) =>
    [input.action, input.ref ?? (input.selector && JSON.stringify(input.selector)), input.to && `onto ${input.to}`, input.text !== undefined && JSON.stringify(String(input.text)), input.value !== undefined && input.action !== 'type' && String(input.value)]
      .filter(Boolean)
      .join(' ')

  // What an agent hears after acting: the new page whole if the tab went to one, else what changed, after any notes.
  const afterText = async (connection: Connection, page: Page, navigated: boolean | 'dialog', notes: string[]) => {
    const text = navigated ? await snapshotText(connection, page) : await changesText(connection, page)
    return notes.length ? `${notes.join('\n')}\n${text}` : text
  }

  // browser_act's steps, one after another, each waiting for what it set off as a single action does. The first that
  // fails stops the rest; either way the agent hears once, at the end, what changed in all.
  const runSteps = async (connection: Connection, page: Page, steps: unknown[], chatId: string, host: ExtensionHost) => {
    if (steps.length > STEPS_MAX) throw new Error(`At most ${STEPS_MAX} steps in one call`)
    const notes: string[] = []
    let navigated: boolean | 'dialog' = false
    for (const [i, raw] of steps.entries()) {
      const step = raw && typeof raw === 'object' ? (raw as Record<string, any>) : {}
      const label = `Step ${i + 1} of ${steps.length} (${stepName(step) || 'steps'})`
      try {
        if ('steps' in step) throw new Error('A step has no steps of its own')
        const done = await actOnce(connection, page, step, chatId, host)
        if (done.note) notes.push(`${label}: ${done.note}`)
        if (done.navigated === 'dialog') {
          if (i < steps.length - 1) notes.push(`${label} opened a dialog, so the steps after it didn't run.`)
          navigated = 'dialog'
          break
        }
        navigated ||= done.navigated
      } catch (error) {
        const message = error instanceof CdpError ? `${error.method}: ${error.message}` : error instanceof Error ? error.message : String(error)
        notes.push(`${label} failed: ${message}${i < steps.length - 1 ? '. The steps after it didn\'t run.' : ''}`)
        return afterText(connection, page, navigated, notes)
      }
    }
    notes.unshift(`Did all ${steps.length} steps.`)
    return afterText(connection, page, navigated, notes)
  }

  const tools: ExtensionTool[] = [
    tool(
      'browser_open',
      'Opens a URL in your tab (or a new tab), waits for it to load and returns its snapshot. url may also be back, forward or reload.',
      { url: { type: 'string' }, newTab: { type: 'boolean' } },
      ['url'],
      (input) => String(input.url ?? ''),
      async (input, { caller, host }) => {
        const url = String(input.url ?? '').trim()
        if (!url) throw new Error('Give a URL')
        const { connection, page: mine } = await open(host, caller.id, { create: true, leaving: true })
        if (mine.dialog && !input.newTab) return dialogText(mine)
        const address = ['reload', 'back', 'forward'].includes(url) ? undefined : addressOf(url)
        const verdict = address === undefined ? undefined : checkAddress(address, where(connection, mine, input.newTab ? undefined : mine.sessionId))
        if (address !== undefined && verdict) await mayOpen(host, caller.id, connection, address, verdict)
        let page = mine
        if (input.newTab) {
          page = await connection.pages.create('about:blank')
          current.set(caller.id, page.targetId)
          await connection.pages.prepare(page)
        }
        if (verdict?.verdict === 'ask') knownLoose(connection, page, address!)
        const client = connection.client
        if (page.dialog) return dialogText(page)
        const at = page
        const go = async () => {
          let load: Promise<unknown> | undefined = nextReady(client, at, 30_000, readyCapMs)
          if (url === 'reload') await client.send('Page.reload', {}, at.sessionId)
          else if (address === undefined) {
            const { currentIndex, entries } = await client.send<{ currentIndex: number; entries: { id: number }[] }>('Page.getNavigationHistory', {}, at.sessionId)
            const entry = entries[currentIndex + (url === 'back' ? -1 : 1)]
            if (!entry) throw new Error(`There is no page to go ${url} to`)
            await client.send('Page.navigateToHistoryEntry', { entryId: entry.id }, at.sessionId)
          } else {
            const { errorText: failed, loaderId } = await client.send<{ errorText?: string; loaderId?: string }>('Page.navigate', { url: address }, at.sessionId)
            if (failed) throw new Error(`${address} didn't open: ${failed}`)
            // No new document (only its #hash changed): it's ready now.
            if (!loaderId) load = undefined
          }
          // Read once the document is ready and its network quiet, not when every picture has loaded.
          return settle(client, at, { ...(load && { load }), timeoutMs: 30_000, quietMs: settleMs, capMs: QUIET_CAP_MS, loadedQuietMs: 0, idle: idleOf(connection, at) })
        }
        // Leaving a page can open a "leave this page?" dialog, and the new one an alert: either pauses the page.
        const how = await unlessDialog(client, page, go)
        await connection.quiet.settled(page.sessionId)
        // It may still be where it was (a reload, a page that didn't open).
        await mayShow(host, caller.id, connection, page)
        const text = await snapshotText(connection, page)
        return how === 'timeout' ? `(The page was still loading after 30s.)\n${text}` : text
      },
    ),
    tool(
      'browser_snapshot',
      "Your tab's page as text: one line per thing, with refs (e12) to act on. A long page comes in parts: pass the cursor it gives. Read less with ref or selector (one element), viewport (on screen only) or interactive (controls only). changes: only what changed since your last snapshot.",
      { cursor: { type: 'integer', minimum: 0 }, changes: { type: 'boolean' }, ref: STR, selector: STR, viewport: { type: 'boolean' }, interactive: { type: 'boolean' } },
      [],
      (input) => [input.changes && 'changes', input.ref, input.selector && JSON.stringify(input.selector), input.viewport && 'on screen', input.interactive && 'controls', input.cursor && `from line ${input.cursor}`].filter(Boolean).join(' '),
      async (input, { caller, host }) => {
        const { connection, page } = await open(host, caller.id)
        if (input.changes) return changesText(connection, page)
        const at = input.ref || input.selector ? await element(connection, page, input.ref, input.selector) : undefined
        const view: View = { ...(at && { scope: { session: at.session, backendNodeId: at.backendNodeId }, label: at.name }), viewport: input.viewport === true, interactive: input.interactive === true }
        return snapshotText(connection, page, Number(input.cursor) || 0, view)
      },
      true,
    ),
    tool(
      'browser_find',
      'Finds text on your tab\'s page: the snapshot lines that hold it, with refs (e12) to act on.',
      { text: { type: 'string' } },
      ['text'],
      (input) => JSON.stringify(String(input.text ?? '')),
      async (input, { caller, host }) => {
        const { connection, page } = await open(host, caller.id)
        return find(connection, page, String(input.text ?? ''))
      },
      true,
    ),
    tool(
      'browser_act',
      'Acts on an element by ref (e12) or CSS selector: click, hover, check, uncheck, select (value: option), type (text; append, submit), drag (to: ref or selector), upload (files: absolute paths), press (value: key, e.g. Enter, Control+a), scroll (value: down, up, left, right, top, bottom or px; element: its box, or bring it into view), wait (until text or selector shows; gone: goes; idle: quiet network; timeout ms, 10000). accept/dismiss: answer a dialog. steps: several actions in one call, in order, stopping at a failure. Returns what changed.',
      {
        ref: REF,
        selector: STR,
        action: { type: 'string', enum: ACTIONS },
        value: STR,
        text: STR,
        to: STR,
        files: { type: 'array', items: STR },
        append: BOOL,
        submit: BOOL,
        gone: BOOL,
        idle: BOOL,
        timeout: { type: 'integer' },
        steps: { type: 'array', items: { type: 'object' } },
      },
      [],
      (input) => (Array.isArray(input.steps) ? `${input.steps.length} steps` : stepName(input)),
      async (input, { caller, host }) => {
        const { connection, page } = await open(host, caller.id)
        if (Array.isArray(input.steps)) return runSteps(connection, page, input.steps, caller.id, host)
        if (!input.action) throw new Error('Give an action, or steps')
        const done = await actOnce(connection, page, input, caller.id, host)
        return afterText(connection, page, done.navigated, done.note ? [done.note] : [])
      },
    ),
    tool(
      'browser_type',
      'Types text into a field by its ref, replacing what is in it unless append is true; submit presses Enter after. Returns what changed.',
      { ref: REF, text: { type: 'string' }, submit: { type: 'boolean' }, append: { type: 'boolean' } },
      ['ref', 'text'],
      (input) => `${input.ref}${input.submit ? ' and submit' : ''}`,
      async (input, { caller, host }) => {
        const { connection, page } = await open(host, caller.id)
        const at = target(connection, page, input.ref)
        const navigated = await afterAction(connection, page, () => typeInto(connection.client, at, String(input.text ?? ''), input.append === true, input.submit === true))
        return navigated ? snapshotText(connection, page) : changesText(connection, page)
      },
    ),
    tool(
      'browser_eval',
      "Runs JavaScript in your tab's page (an expression, or a body that returns) and gives its result as JSON; awaits promises. With ref or selector, el is that element.",
      { script: STR, ref: REF, selector: STR },
      ['script'],
      (input) => clip(String(input.script ?? '')),
      async (input, { caller, host }) => {
        const script = String(input.script ?? '').trim()
        if (!script) throw new Error('Give the script to run')
        const { connection, page } = await open(host, caller.id)
        if (page.dialog) throw new Error(dialogText(page))
        const client = connection.client
        // An expression, unless it only parses as a function body (statements, a return).
        const body = isExpression(script) ? `return (${script}\n)` : script
        const fn = `async function () { const el = this === globalThis ? undefined : this; ${body}\n}`
        tabOf(connection, page).paged = undefined
        const value = await unlessDialog(client, page, async () => {
          if (!input.ref && !input.selector) return evaluate<unknown>(client, page.sessionId, `(${fn}).call(globalThis)`, EVAL_MAX_MS)
          const at = await element(connection, page, input.ref, input.selector)
          return onElement<unknown>(client, at.session, at.backendNodeId, fn)
        })
        if (value === 'dialog' && page.dialog) return dialogText(page)
        await connection.quiet.settled(page.sessionId)
        return value === undefined ? 'undefined' : trimmed(JSON.stringify(value) ?? String(value))
      },
    ),
    tool(
      'browser_tabs',
      "The space's tabs: list them, switch yours to one, or close one (by its id from the list, e.g. t3; ids don't change while a tab is open). Another chat's tab is refused unless force: true, which takes it from that chat.",
      {
        action: { type: 'string', enum: ['list', 'switch', 'close'] },
        tab: { type: 'string', description: 'A tab id from the list, e.g. t3' },
        force: { type: 'boolean', description: "Switch to or close a tab another chat is using; that chat gets another tab" },
      },
      ['action'],
      (input) => `${input.action}${input.tab !== undefined ? ` ${input.tab}` : ''}${input.force ? ' (force)' : ''}`,
      async (input, { caller, host }) => {
        const spaceId = options.spaceIdOf(caller.id)
        if (!spaceId) throw new Error('This chat has no browser')
        const connection = await connect(spaceId, caller.id)
        const list = connection.pages.list()
        const action = String(input.action ?? 'list')
        if (action !== 'list') {
          // t3, or 3 for it.
          const wanted = `t${String(input.tab ?? '').trim().replace(/^t/i, '')}`
          const page = list.find((p) => idOf(connection, p.targetId) === wanted)
          if (!page) throw new Error(`No tab ${input.tab}: list the tabs for their ids`)
          const holders = [...current].filter(([chat, id]) => id === page.targetId && chat !== caller.id).map(([chat]) => chat)
          if (holders.length && input.force !== true) {
            throw new Error(`Tab ${input.tab} is another chat's tab: use your own, open a new one, or pass force: true to take it from that chat`)
          }
          // Taken from the other chat: its next call gets a free tab or a new one, so two chats never drive one tab.
          for (const chat of holders) current.delete(chat)
          if (action === 'switch') {
            // Only which tab is this chat's changes: nothing comes forward in the user's Chrome.
            current.set(caller.id, page.targetId)
            await connection.pages.prepare(page)
            await mayShow(host, caller.id, connection, page)
            return snapshotText(connection, page)
          }
          if (action === 'close') {
            await connection.pages.close(page.targetId)
            connection.tabs.delete(page.targetId)
            connection.ids.delete(page.targetId)
            for (const [chat, id] of current) if (id === page.targetId) current.delete(chat)
          }
        }
        const mine = current.get(caller.id)
        const taken = new Set(current.values())
        const shown = connection.pages.list()
        // Tabs closed some other way (by the user, or the page) lose their ids.
        const live = new Set(shown.map((p) => p.targetId))
        for (const targetId of connection.ids.keys()) if (!live.has(targetId)) connection.ids.delete(targetId)
        const rows = await Promise.all(
          shown.map(async (page) => {
            const id = idOf(connection, page.targetId)
            const { url, title } = await connection.pages.describe(page)
            const whose = page.targetId === mine ? '(yours) ' : taken.has(page.targetId) ? "(another chat's) " : ''
            return `${id}: ${whose}${title ? `${title} — ` : ''}${url}`
          }),
        )
        return rows.join('\n') || '(no tabs)'
      },
      true,
    ),
    {
      // A picture, passed to the agent as one.
      result: 'mcp',
      ...tool(
      'browser_screenshot',
      "A picture of your tab's visible page, of one element (ref), or of the whole page (fullPage). Only when how it looks matters: the snapshot is cheaper.",
      { ref: REF, fullPage: { type: 'boolean' } },
      [],
      (input) => (input.ref ? String(input.ref) : input.fullPage ? 'full page' : ''),
      async (input, { caller, host }) => {
        const { connection, page } = await open(host, caller.id)
        if (page.dialog) throw new Error(dialogText(page))
        const client = connection.client
        const params: Record<string, unknown> = { format: 'jpeg', quality: 80 }
        // In CSS pixels, not the screen's: a Retina Mac's 2x picture costs about 4x the tokens and shows no more.
        type Metrics = {
          cssVisualViewport: { pageX: number; pageY: number; clientWidth: number; clientHeight: number }
          visualViewport?: { clientWidth: number }
          cssContentSize: { width: number; height: number }
        }
        const metrics = await client.send<Metrics>('Page.getLayoutMetrics', {}, page.sessionId)
        const v = metrics.cssVisualViewport
        const ratio = metrics.visualViewport && v.clientWidth > 0 ? metrics.visualViewport.clientWidth / v.clientWidth : 1
        const scale = ratio > 1.01 ? Math.round((1 / ratio) * 1000) / 1000 : 1
        let cut = ''
        if (input.ref) {
          const at = target(connection, page, input.ref)
          if (at.session !== page.sessionId) throw new Error("That element is in a cross-site frame: take a screenshot of the page instead")
          await client.send('DOM.scrollIntoViewIfNeeded', { backendNodeId: at.backendNodeId }, at.session).catch(() => {})
          const { model } = await client.send<{ model: { border: number[] } }>('DOM.getBoxModel', { backendNodeId: at.backendNodeId }, at.session)
          const xs = model.border.filter((_, i) => i % 2 === 0)
          const ys = model.border.filter((_, i) => i % 2 === 1)
          // Scrolling it into view moved the page: where it is now.
          const { cssVisualViewport: now } = await client.send<Metrics>('Page.getLayoutMetrics', {}, page.sessionId)
          params.clip = { x: Math.min(...xs) + now.pageX, y: Math.min(...ys) + now.pageY, width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys), scale }
        } else if (input.fullPage) {
          const size = metrics.cssContentSize
          const height = Math.min(size.height, FULL_PAGE_MAX)
          if (height < size.height) cut = `Cut at ${FULL_PAGE_MAX.toLocaleString()} px of the page's ${Math.round(size.height).toLocaleString()}: scroll and take another for the rest.`
          params.captureBeyondViewport = true
          params.clip = { x: 0, y: 0, width: size.width, height, scale }
        } else if (scale !== 1) {
          params.clip = { x: v.pageX, y: v.pageY, width: v.clientWidth, height: v.clientHeight, scale }
        }
        const { data } = await client.send<{ data: string }>('Page.captureScreenshot', params, page.sessionId)
        const result: McpToolResult = { content: [{ type: 'image', data, mimeType: 'image/jpeg' }, ...(cut ? [{ type: 'text' as const, text: cut }] : [])] }
        return result
      },
      true,
      ),
    },
    tool(
      'browser_console',
      "Your tab's console since its page loaded, oldest first: logs, warnings, errors, uncaught exceptions. level: warning (and errors) or error only.",
      { level: { type: 'string', enum: ['all', 'warning', 'error'] }, limit: LIMIT },
      [],
      (input) => (input.level && input.level !== 'all' ? String(input.level) : ''),
      async (input, { caller, host }) => {
        const { connection, page } = await open(host, caller.id)
        const log = await consoleOf(connection, page)
        const level = input.level === 'error' || input.level === 'warning' ? input.level : 'all'
        const { total, lines } = log.lines(level, limitOf(input))
        const head = await header(connection, page)
        const what = level === 'all' ? 'messages' : level === 'error' ? 'errors' : 'warnings and errors'
        if (!total) return `${head}\nNo console ${what} since the page loaded.`
        const count = lines.length < total ? `the last ${lines.length} of ${total}` : `${total}`
        return trimmed(`${head}\nConsole ${what} (${count}):\n${lines.join('\n')}`)
      },
      true,
    ),
    tool(
      'browser_network',
      "Your tab's requests since its page loaded, oldest first: id, method, status, type, URL, time, size. filter: part of the URL; failed: only failures and 4xx/5xx. request (an id, e.g. r3): that one in full, with its response body.",
      { filter: { type: 'string' }, failed: { type: 'boolean' }, request: { type: 'string' }, limit: LIMIT },
      [],
      (input) => (input.request ? String(input.request) : [input.filter, input.failed ? 'failed' : ''].filter(Boolean).join(' ')),
      async (input, { caller, host }) => {
        const { connection, page } = await open(host, caller.id)
        const log = await networkOf(connection, page)
        const head = await header(connection, page)
        if (input.request) {
          const request = log.get(String(input.request))
          if (!request) throw new Error(`No request ${input.request} on this page: list them for their ids`)
          let body: string
          if (request.earlier || !request.requestId) body = 'Not kept: it came before recording began. Reload the page to record it.'
          else if (!request.done) body = 'Not yet: still loading.'
          else if (request.failed) body = 'None: it failed.'
          else {
            body = await connection.client
              .send<{ body: string; base64Encoded: boolean }>('Network.getResponseBody', { requestId: request.requestId }, page.sessionId)
              .then(({ body, base64Encoded }) => (base64Encoded ? `Binary, ${Math.floor((body.length * 3) / 4).toLocaleString()} bytes: not shown.` : body || '(empty)'))
              .catch((error) => `Not available: ${error instanceof Error ? error.message : String(error)}`)
          }
          return `${head}\n${log.details(request)}\nBody:\n${trimmed(body)}`
        }
        const { total, earlier, since } = log.lines(page.url, { filter: input.filter ? String(input.filter) : undefined, failed: input.failed === true, limit: limitOf(input) })
        const which = input.failed ? 'failed requests' : 'requests'
        if (!total) return `${head}\nNo ${which}${input.filter ? ` with ${JSON.stringify(String(input.filter))}` : ''} since the page loaded.`
        const count = earlier.length + since.length < total ? `the last ${earlier.length + since.length} of ${total}` : `${total}`
        const parts = [`${head}\nNetwork ${which} (${count}):`]
        if (earlier.length) parts.push(`From the page's timing list, before recording began (no method or body):\n${earlier.join('\n')}`)
        if (earlier.length && since.length) parts.push('Recorded since:')
        if (since.length) parts.push(since.join('\n'))
        parts.push('Details and body: browser_network with request and an id.')
        return trimmed(parts.join('\n'))
      },
      true,
    ),
    tool(
      'browser_cdp',
      "Sends a Chrome DevTools Protocol command to your tab (or one of its frames' sessions) when the other browser tools can't do it, e.g. Runtime.evaluate or Network.getResponseBody. Returns its result; events: also the events it set off. Browser-wide commands are refused.",
      {
        method: { type: 'string', description: 'Domain.method, e.g. DOM.getDocument' },
        params: { type: 'object' },
        sessionId: { type: 'string', description: "A frame's session from Target.attachedToTarget; default your tab" },
        events: { type: 'boolean' },
      },
      ['method'],
      (input) => String(input.method ?? ''),
      async (input, { caller, host }) => {
        const method = String(input.method ?? '').trim()
        const params: Record<string, unknown> = input.params && typeof input.params === 'object' ? { ...input.params } : {}
        const refused = checkCdp(method)
        if (refused.verdict === 'refuse') {
          options.activity(caller.id, `Refused browser_cdp ${method}`, refused.why)
          throw new Error(`${method} is refused: ${refused.why}`)
        }
        const { connection, page } = await open(host, caller.id)
        if (page.dialog && method !== 'Page.handleJavaScriptDialog') throw new Error(dialogText(page))
        const session = input.sessionId ? String(input.sessionId) : page.sessionId
        // Only this chat's tab and its own frames.
        if (session !== page.sessionId && ![...page.children.values()].includes(session)) {
          throw new Error("That session isn't your tab's or one of its frames'")
        }
        // Page.navigate goes where browser_open would: localhost over http and so on.
        if (method === 'Page.navigate' && typeof params.url === 'string') params.url = addressOf(params.url.trim())
        const verdict = checkCdp(method, params, where(connection, page, session))
        if (method === 'Page.navigate') {
          await mayOpen(host, caller.id, connection, String(params.url ?? ''), verdict)
          if (verdict.verdict === 'ask' && !params.frameId) knownLoose(connection, page, String(params.url))
        } else await permit(host, caller.id, verdict)
        // Its own request interception replaces Kothar's on the tab, and its paused requests are its own, once it works.
        const taken = method.startsWith('Fetch.') ? connection.quiet.release(session) : undefined
        const events: { method: string; params: unknown }[] = []
        const off = input.events
          ? connection.client.on('*', (event, from) => {
              if ((from === session || from === page.sessionId) && events.length < EVENTS_MAX) events.push(event)
            })
          : undefined
        // Through the relay, the user's Chrome passes on only the events the tools use until asked for all of them; a
        // plain Chrome doesn't know the call and sends them all anyway.
        const all = (on: boolean) => connection.client.send(ALL_EVENTS, { on }, page.sessionId).catch(() => {})
        try {
          if (off) await all(true)
          const result = await connection.client.send(method, params, session).catch((error) => {
            taken?.(false)
            throw error
          })
          taken?.(true)
          if (off) await new Promise((r) => setTimeout(r, Math.min(settleMs, 500)))
          const text = trimmed(JSON.stringify(result))
          return off ? `${text}\nEvents (${events.length}${events.length === EVENTS_MAX ? ', the first' : ''}):\n${trimmed(events.map((e) => JSON.stringify(e)).join('\n'))}` : text
        } finally {
          off?.()
          if (off) void all(false)
        }
      },
    ),
  ]

  return {
    tools,
    // Forgets a chat's tab (the chat went), or closes every connection (the extension stopped).
    forget: (chatId: string) => void current.delete(chatId),
    // The chat's own tab (its target id), if it has one, so a hand-off shows the user that one.
    tabOf: (chatId: string) => current.get(chatId),
    // How many tabs the space's connection keeps state for (tests).
    keptTabs: async (spaceId: string) => (await connections.get(spaceId)?.catch(() => undefined))?.tabs.size ?? 0,
    async stop() {
      for (const connection of connections.values()) (await connection.catch(() => undefined))?.client.close()
      connections.clear()
      current.clear()
    },
  }
}

export const BROWSER_TOOL_NAMES = [
  'browser_open',
  'browser_snapshot',
  'browser_find',
  'browser_act',
  'browser_type',
  'browser_eval',
  'browser_tabs',
  'browser_screenshot',
  'browser_console',
  'browser_network',
  'browser_cdp',
]
