// Debug mode's scroll recorder: what moved the transcript's view, for a scroll bug seen on a real trackpad that tests
// can't make (a Mac's momentum, say). While Debug mode is on (Settings → General → Advanced), the transcript notes its
// scroll and wheel events, every move Kothar makes and why (chat.tsx put), the row being read kept in place (keepEye),
// rows and the list resizing, rows' kept heights being marked (row-heights.ts), and the browser's layout shifts (an
// element that moved on screen, by how much, from Chrome's Layout Instability API), each with the time; a batch goes
// to the core once a second, which keeps it in the chat's folder as chats/<id>/scroll-debug.jsonl. Off, a note is one
// check of a flag and nothing else, and nothing watches for layout shifts.
import type { ClientMessage } from '@kothar/core/shared'

/** How often a batch is sent while notes come in. */
export const FLUSH_MS = 1000
/** Notes held at most between batches: past it the oldest go (a runaway loop shouldn't fill memory). */
export const HELD_NOTES = 20_000

type Send = (message: ClientMessage) => void
type Note = Record<string, string | number | boolean | null | undefined>

let on: { chatId: string; send: Send } | null = null
let held: string[] = []
let dropped = 0
let timer: ReturnType<typeof setTimeout> | undefined
let zero = 0
let shifts: PerformanceObserver | undefined

/** A layout shift as Chrome reports it (not in TypeScript's DOM types). */
type Shift = PerformanceEntry & {
  value: number
  hadRecentInput: boolean
  sources?: { node?: Node | null; previousRect: DOMRectReadOnly; currentRect: DOMRectReadOnly }[]
}

/** What moved, by name: its transcript row (kind and log entry) where it's in one, else its tag and first class. */
export function nameOf(node: Node | null | undefined) {
  if (!node) return '?'
  const el = node instanceof Element ? node : node.parentElement
  if (!el) return node.nodeName
  const row = el.closest<HTMLElement>('[data-item-kind]')
  const entry = row?.dataset.entry ?? row?.dataset.entryFirst
  if (row) return `${row.dataset.itemKind}${entry ? `@${entry}` : ''}${row === el ? '' : `>${el.tagName.toLowerCase()}`}`
  return `${el.tagName.toLowerCase()}${el.classList[0] ? `.${el.classList[0]}` : ''}`
}

const round = (px: number) => Math.round(px * 100) / 100

/** Notes each layout shift with what moved and by how much (dy, dh: its top and height, now less before). */
function watchShifts() {
  if (typeof PerformanceObserver === 'undefined' || !PerformanceObserver.supportedEntryTypes?.includes('layout-shift')) return
  shifts = new PerformanceObserver((entries) => {
    for (const entry of entries.getEntries() as Shift[]) {
      const sources = (entry.sources ?? []).map(
        (s) => `${nameOf(s.node)} dy=${round(s.currentRect.y - s.previousRect.y)} dh=${round(s.currentRect.height - s.previousRect.height)}`,
      )
      note('shift', { value: Math.round(entry.value * 1e4) / 1e4, input: entry.hadRecentInput, sources: sources.join('; ') })
    }
  })
  shifts.observe({ type: 'layout-shift' })
}

function flush() {
  timer = undefined
  if (!on || !held.length) return
  const lines = dropped ? [JSON.stringify({ k: 'dropped', n: dropped }), ...held] : held
  held = []
  dropped = 0
  on.send({ type: 'debug.scroll', chatId: on.chatId, lines })
}

/**
 * Records for chatId while `debug` is on, else stops (sending what's held). Called on each of the transcript's wheel
 * and scroll events, so turning Debug mode on or off takes effect on the next scroll.
 */
export function recordScroll(debug: boolean, chatId: string, send: Send) {
  if (!debug) return stopRecording()
  if (on?.chatId === chatId) return void (on.send = send)
  stopRecording()
  on = { chatId, send }
  zero = performance.now()
  // What the view was drawn on: a Mac's scale and Chrome's version change how a trackpad scrolls.
  const view = typeof window === 'undefined' ? undefined : window
  note('start', { ua: view?.navigator.userAgent, dpr: view?.devicePixelRatio, w: view?.innerWidth, h: view?.innerHeight })
  watchShifts()
}

/** Stops recording, sending what's held. */
export function stopRecording() {
  if (!on) return
  shifts?.disconnect()
  shifts = undefined
  if (timer !== undefined) clearTimeout(timer)
  flush()
  on = null
}

/** Whether the recorder is on: callers check it before working out what a note says. */
export const recording = () => on !== null

/** Notes what happened, k its kind, with the time in ms since recording started. Nothing while off. */
export function note(k: string, data: Note = {}) {
  if (!on) return
  held.push(JSON.stringify({ t: Math.round((performance.now() - zero) * 10) / 10, k, ...data }))
  if (held.length > HELD_NOTES) {
    held.shift()
    dropped++
  }
  timer ??= setTimeout(flush, FLUSH_MS)
}
