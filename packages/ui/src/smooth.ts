import { useCallback, useRef, useSyncExternalStore } from 'react'
import { BY_FINGER } from './layout.ts'
import type { Action } from './state.ts'

/** The slowest the reveal types, in characters per second, so text that trickles in still reads as typed. */
export const BASE_CPS = 90
/**
 * How far behind the reveal may fall, in seconds. The rate is BASE_CPS plus the backlog divided by this, so a steady
 * stream is never more than this far behind, and a burst of a few hundred characters drains in about a second.
 */
export const CATCH_UP_S = 0.4

/** Markdown markers: a run of them shows whole, so a code fence never flashes as stray backticks. */
const MARKUP = new Set(['*', '_', '`', '~'])

/** How many characters of a `length`-long text show after `dt` ms, from `shown` (fractional) now. */
export function advance(shown: number, length: number, dt: number): number {
  const k = BASE_CPS * CATCH_UP_S
  // The backlog b shrinks at BASE_CPS + b / CATCH_UP_S; this is that rate integrated over dt.
  const left = (length - shown + k) * Math.exp(-dt / 1000 / CATCH_UP_S) - k
  return left <= 0 ? length : length - left
}

/** Where to cut `text` to show about `shown` characters: never inside a surrogate pair or a run of markers. */
export function cut(text: string, shown: number): number {
  let at = Math.floor(shown)
  if (at >= text.length) return text.length
  const code = text.charCodeAt(at)
  if (code >= 0xdc00 && code <= 0xdfff) at++
  while (at < text.length && MARKUP.has(text[at - 1]!) && MARKUP.has(text[at]!)) at++
  return at
}

/**
 * Where a text with no reveal yet starts: `start` types it from the beginning (it just arrived), `end` shows what's
 * there and types only what comes after (it was already streaming when the chat was opened), `none` shows it whole
 * (history).
 */
export type RevealFrom = 'start' | 'end' | 'none'

type Reveal = { text: string; shown: number; last: number; listeners: Set<() => void> }

/**
 * Reveals by key, kept outside React so a reveal outlives the element showing it: when a streamed draft becomes the
 * finished reply, the reply carries on from where the draft was. They're tiny and few, so they're kept for the session.
 */
const reveals = new Map<string, Reveal>()

/**
 * One animation loop for every reveal on screen. It runs while some shown reveal is behind its text, advances them all
 * in the same frame, and React redraws those whose cut moved, each at most once a frame. A new
 * chunk of text doesn't restart anything: the loop is woken if it's asleep, and otherwise just finds more to show.
 */
let frame = 0
/**
 * The least time between two steps. Each step parses, lays out and paints the block being typed, which is most of a
 * phone's 8 ms frame at 120 Hz, and all of a scroll's; at 30 steps a second three or four letters come at a time, which
 * reads the same. Waited out on a timer, so the frames between are left alone. A computer takes a step every frame.
 */
const STEP_MS = BY_FINGER ? 1000 / 30 : 0
let resting: ReturnType<typeof setTimeout> | undefined

/** Has what shows the reveal look at its cut again; React redraws it only if that moved. */
const redraw = (reveal: Reveal) => reveal.listeners.forEach((listener) => listener())

function tick(now: number) {
  frame = 0
  for (const reveal of reveals.values()) {
    if (!reveal.listeners.size || reveal.shown >= reveal.text.length) continue
    // A frame is stamped with when it began, which can be before the text arrived in it: no time has passed then. Taken
    // as it is, less than nothing showed, and the cut counted from the end: nearly the whole reply, for one frame.
    reveal.shown = advance(reveal.shown, reveal.text.length, Math.max(0, now - reveal.last))
    reveal.last = now
    redraw(reveal)
    wake(reveal, STEP_MS)
  }
}

/** The loop's next step: the next frame, or the one after `rest` ms less the frame it then waits for. */
function next(rest = 0) {
  if (frame || resting !== undefined) return
  if (rest) resting = setTimeout(() => ((resting = undefined), next()), rest - 1000 / 60)
  else frame = requestAnimationFrame(tick)
}

/** Starts the loop if it's asleep and a shown reveal is behind; idempotent, so render may call it. `rest`: as in next. */
function wake(reveal: Reveal, rest?: number) {
  if (reveal.listeners.size && reveal.shown < reveal.text.length) next(rest)
}

/**
 * Carries the reveal under `from` on under the name `to`, as a streaming reply's place in the log moves (something else
 * was logged first). `from` keeps its own: when the next reply's first words come in the same batch as this one's end,
 * its place in the log is this finished reply's, which would otherwise start over. A reply that isn't the one carried
 * on doesn't begin with its words, so it starts afresh (useReveal). An older reveal under `to` gives way.
 */
export function moveReveal(from: string, to: string) {
  const reveal = reveals.get(from)
  if (reveal && from !== to) reveals.set(to, { ...reveal, listeners: new Set() })
}

/** By chat: its running turn's last reply so far, and the last reply of its last turn if a Stop cut that off. */
const said = new Map<string, string>()
const stopped = new Map<string, string | false | undefined>()

/**
 * Hears each message from the core before it's drawn, for the entries logged to a chat. A turn that ends as interrupted
 * stops typing there and then: all its text shows whole, and nothing grows under "Interrupted". That includes a reply
 * not drawn yet (it came with its end), known by its text as it's first drawn.
 */
export function revealEntry(message: Action) {
  if (message.type !== 'chat.entry') return
  const { chatId, entry } = message
  if (entry.type === 'text.completed') said.set(chatId, entry.text)
  if (entry.type !== 'turn.completed') return
  const interrupted = entry.error === 'Interrupted'
  stopped.set(chatId, interrupted && said.get(chatId))
  said.delete(chatId)
  if (!interrupted) return
  reveals.forEach((reveal, key) => {
    if (!key.startsWith(chatId + ':')) return
    // Past any end, so the finished reply is whole too if it's longer than what was streamed.
    reveal.shown = Infinity
    redraw(reveal)
  })
}

/** Forget every reveal (tests). */
export function resetReveals() {
  reveals.clear()
  said.clear()
  stopped.clear()
  if (frame) cancelAnimationFrame(frame)
  clearTimeout(resting)
  frame = 0
  resting = undefined
}

const noSubscribe = () => () => {}

/**
 * `text`, typed out as it grows at a steady rate that speeds up when it falls behind. `key` names the text across
 * elements (a chat's nth reply), so one reveal can move from the draft to the finished reply. A first look at a reveal
 * that's been off screen shows it caught up, as do reduced motion and `enabled` false.
 */
export function useReveal(key: string, text: string, from: RevealFrom, enabled = true): string {
  const firstRender = useRef(true)
  // oxlint-disable-next-line react/purity -- the reveal is a clock kept outside React on purpose (see reveals above)
  const now = performance.now()
  let reveal = reveals.get(key)
  if (enabled && reveal && !text.startsWith(reveal.text.slice(0, cut(reveal.text, reveal.shown)))) {
    reveals.delete(key)
    reveal = undefined
  }
  if (enabled && !reveal && from !== 'none') {
    reveal = { text, shown: from === 'start' && text !== stopped.get(key.split(':')[0]!) ? 0 : text.length, last: now, listeners: new Set() }
    reveals.set(key, reveal)
    // Coming back to a reveal nobody was showing: it's caught up, not replayed.
    // oxlint-disable-next-line react/refs -- only the first render of this element counts, and that's render-time state
  } else if (reveal && firstRender.current && !reveal.listeners.size) reveal.shown = text.length
  if (reveal) {
    // A caught-up reveal's clock stands still, so text arriving after a pause types out rather than jumping.
    if (reveal.shown >= reveal.text.length) reveal.last = now
    reveal.text = text
    if (enabled) wake(reveal)
  }
  // oxlint-disable-next-line react/refs -- see above
  firstRender.current = false

  // Subscribing counts this element as showing the reveal (a first look at an unshown one shows it caught up) and puts
  // it on the shared loop; the snapshot is where the text is cut, so a frame that shows no new character redraws nothing.
  const subscribe = useCallback(
    (listener: () => void) => {
      const reveal = reveals.get(key)
      if (reveal) {
        reveal.listeners.add(listener)
        wake(reveal)
      }
      return () => void reveal?.listeners.delete(listener)
    },
    [key],
  )
  const at = useSyncExternalStore(enabled && reveal ? subscribe : noSubscribe, () => {
    const reveal = reveals.get(key)
    return reveal && cut(reveal.text, reveal.shown)
  })

  // No cut (nothing is revealing it) is the whole text.
  return enabled ? text.slice(0, at) : text
}
