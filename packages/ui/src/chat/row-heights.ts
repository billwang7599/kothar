// Each transcript row's last drawn height, by chat and row, so a row off screen can skip being drawn
// (content-visibility: auto) while still taking up the room it had, and a row that leaves and comes back starts at its
// real height. One ResizeObserver watches every row; rows attach to it from a ref callback, so no effect runs.
//
// A row is drawn in full the first time it shows (its height isn't known yet); once measured it turns on
// content-visibility itself, and its height is kept as `contain-intrinsic-size: auto <px>` (the browser keeps the last
// drawn size from then on). Rows never measured are never skipped, so nothing above the view changes size as it scrolls
// into view.
import type { CSSProperties } from 'react'
import { note, recording } from './scroll-recorder.ts'

/** Heights kept per chat, oldest dropped first past this, so the store stays small however long a chat is. */
export const KEPT_ROWS = 3000
/** Chats whose heights are kept, the least recently drawn dropped first. */
export const KEPT_CHATS = 20

const heights = new Map<string, Map<string, number>>()
const watched = new WeakMap<Element, { chatId: string; key: string }>()
let observer: ResizeObserver | undefined

function heightsOf(chatId: string) {
  let rows = heights.get(chatId)
  if (rows) heights.delete(chatId)
  else rows = new Map()
  heights.set(chatId, rows)
  while (heights.size > KEPT_CHATS) heights.delete(heights.keys().next().value!)
  return rows
}

/** Where a row's mark waits for: the next frame (tests swap in their own). */
export const rowFrames = {
  request: (run: () => void) => requestAnimationFrame(run),
  cancel: (handle: number) => cancelAnimationFrame(handle),
}
// Rows measured this frame, marked on the next. Marking a row changes its layout (an off-screen row starts skipping at
// its kept height, and every row gets content-visibility's containment); done inside the observer's report, that
// resized the transcript while the browser was still reporting sizes, a "ResizeObserver loop" error each time, and
// the transcript's follower heard of the change a frame late. Marked on the next frame, it's an ordinary layout change.
const toMark = new Map<HTMLElement, number>()
let markFrame = 0
function markRows() {
  markFrame = 0
  for (const [node, px] of toMark) {
    // Debug mode's scroll recorder: a row marked again and again is a loop moving what's below it.
    if (recording()) note('mark', { key: watched.get(node)?.key, px, was: node.style.getPropertyValue(ROW_PX) || undefined })
    node.setAttribute(MEASURED, '')
    node.style.setProperty(ROW_PX, `${px}px`)
  }
  toMark.clear()
}

/**
 * How far a reported height may be from the kept one and still be the same height. A row skipping drawing is as tall
 * as its kept height, which the browser lays out in its own units: at a page zoom like 110% (or any device scale that
 * isn't whole), 28.046875px comes back as 28.03125px. Kept again, that came back smaller again, every frame, so rows
 * off screen shrank a 64th of a pixel a frame, the text in view crept up a fraction of a pixel and keeping the row
 * being read in place pulled it back a pixel: text shaking up and down by a pixel, while scrolling and at rest. A
 * height that really changed (a line more, a picture in) moves by far more than this.
 */
export const SAME_PX = 0.05

/** Keeps a row's height and lets it skip drawing while off screen, from the next frame on. */
export function keepHeight(node: HTMLElement, chatId: string, key: string, reported: number) {
  if (!(reported > 0)) return
  const rows = heightsOf(chatId)
  const was = rows.get(key)
  // The browser's rounding of the kept height isn't a new height: keep the one it came from.
  const px = was !== undefined && Math.abs(reported - was) < SAME_PX ? was : reported
  rows.delete(key)
  rows.set(key, px)
  while (rows.size > KEPT_ROWS) rows.delete(rows.keys().next().value!)
  // Its height exactly as drawn: rounded, an off-screen row skipped at up to half a pixel off, the transcript with it.
  if (node.getAttribute(MEASURED) === '') {
    toMark.delete(node)
    if (node.style.getPropertyValue(ROW_PX) === `${px}px`) return
    // A row marked already takes its new height now, not next frame. Its kept height only sizes it while it skips
    // drawing, and a row skipping reports that height, so a new one means it's drawn: setting it moves nothing. Left
    // for next frame, a row drawn at a new height off screen (a page just in, drawn once in full) was skipped by the
    // browser at its old height later in the same frame, after the observers had run: what's below it moved for a
    // frame by the difference, and keeping the row being read in place (keepEye) for the growth it had just heard of
    // jumped the text in view by as much, then back.
    if (recording()) note('mark', { key: watched.get(node)?.key, px, was: node.style.getPropertyValue(ROW_PX) || undefined, now: true })
    node.style.setProperty(ROW_PX, `${px}px`)
    return
  }
  toMark.set(node, px)
  markFrame ||= rowFrames.request(markRows)
}

/** A row's last drawn height, if it has been drawn. */
export const rowHeight = (chatId: string, key: string) => heights.get(chatId)?.get(key)

const MEASURED = 'data-measured'
const ROW_PX = '--row-px'
/**
 * The classes every row has: once measured (data-measured), it skips drawing while off screen, keeping its last drawn
 * height (--row-px until it has drawn once here).
 */
export const ROW_SKIPS = 'data-measured:[content-visibility:auto] data-measured:[contain-intrinsic-size:auto_var(--row-px)]'

/** What a row starts with: skipped off screen at its known height, or drawn in full until it's measured. */
export function rowStyle(chatId: string, key: string) {
  const px = rowHeight(chatId, key)
  return px === undefined ? undefined : { style: { [ROW_PX]: `${px}px` } as CSSProperties, [MEASURED]: '' }
}

const resizedRuns = new Set<() => void>()
/**
 * Runs `run` once each time rows' new sizes are reported (after layout, before the frame is drawn). A row marked
 * measured while on screen is laid out once at its kept height, then in full in the same frame: if the kept height
 * was stale (a reply's end added its foot between measuring and marking), the transcript is a moment shorter, the
 * scroll is clamped there, and with the transcript as tall again by the end of the frame only the row reports a
 * change. Returns a stop.
 */
export function onRowsResized(run: () => void) {
  resizedRuns.add(run)
  return () => void resizedRuns.delete(run)
}

function observe() {
  if (observer || typeof ResizeObserver === 'undefined') return observer
  observer = new ResizeObserver((entries) => {
    let any = false
    for (const entry of entries) {
      const row = watched.get(entry.target)
      if (!row) continue
      any = true
      const px = entry.borderBoxSize?.[0]?.blockSize ?? (entry.target as HTMLElement).offsetHeight
      if (recording()) noteRow(entry.target as HTMLElement, row.key, px)
      keepHeight(entry.target as HTMLElement, row.chatId, row.key, px)
    }
    if (any) for (const run of resizedRuns) run()
  })
  return observer
}

/**
 * Debug mode's scroll recorder (scroll-recorder.ts): a row's new size against the one it was kept at, where it sits
 * from the view's top, and whether it's skipping drawing (off screen, content-visibility).
 */
function noteRow(node: HTMLElement, key: string, px: number) {
  const list = node.closest('[data-transcript-scroller]')
  const kept = node.style.getPropertyValue(ROW_PX)
  note('row', {
    key,
    kind: node.dataset.itemKind,
    px,
    kept: kept ? parseFloat(kept) : undefined,
    y: list ? Math.round((node.getBoundingClientRect().top - list.getBoundingClientRect().top) * 10) / 10 : undefined,
    skipped: node.checkVisibility ? !node.checkVisibility({ contentVisibilityAuto: true }) : undefined,
  })
}

/** A ref callback for a row: measures it while it's in the page. */
export function watchRow(chatId: string, key: string) {
  return (node: HTMLElement | null) => {
    if (!node) return
    watched.set(node, { chatId, key })
    observe()?.observe(node)
    return () => {
      observer?.unobserve?.(node)
      watched.delete(node)
    }
  }
}

/** Forgets every height and the observer, for tests (each stubs its own ResizeObserver). */
export function forgetHeights() {
  heights.clear()
  if (markFrame) rowFrames.cancel(markFrame)
  markFrame = 0
  toMark.clear()
  observer?.disconnect?.()
  observer = undefined
}
