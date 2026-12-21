// Debug mode's scroll recorder: what moved the transcript's view, for a scroll bug seen on a real trackpad that tests
// can't make (a Mac's momentum, say). While Debug mode is on (Settings → General → Advanced), the transcript notes its
// scroll and wheel events, every move Kothar makes and why (chat.tsx put), the row being read kept in place (keepEye),
// rows and the list resizing, each with the time; a batch goes to the core once a second, which keeps it in the
// chat's folder as chats/<id>/scroll-debug.jsonl. Off, a note is one check of a flag and nothing else.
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
}

/** Stops recording, sending what's held. */
export function stopRecording() {
  if (!on) return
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
