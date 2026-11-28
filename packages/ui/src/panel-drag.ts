import { useSyncExternalStore } from 'react'
import type { Side } from './panel-sides.ts'

/**
 * Dragging a sidebar icon (panel-tabs.tsx), with pointer events rather than HTML5 drag-and-drop, so it behaves the same
 * in a browser tab and in Electron and the icon can follow the pointer as itself. A press only becomes a drag once the
 * pointer has gone `THRESHOLD` px, so a plain click still opens the tab.
 *
 * Both sidebars' rows register here, so a drag that starts in one knows where the other is. While an icon is over a
 * row, that row opens a gap where it would land and its other icons slide aside. Dropping over no row, Esc, or a
 * cancelled pointer puts it back. A closed sidebar has no row mounted (or a zero-width one), so it's never a target.
 */
export const THRESHOLD = 4
// An icon's slot along the row: size-26 plus the row's gap-2.
export const SLOT = 28
// How far above or below a row the pointer may stray and still drop onto it.
const SLACK_Y = 10

export type Drag = {
  id: string
  label: string
  icon?: string
  from: Side
  // Where the pointer is, and where it grabbed the icon (from the icon's top-left corner).
  x: number
  y: number
  grabX: number
  grabY: number
  // The row it's over and the gap there, as an index among the movable icons that row shows, less the dragged one
  // (`index`), and among all of that side's movable icons, less it, for panel-sides.ts (`place`; they differ only when
  // some sit in the row's More menu).
  over: { side: Side; index: number; place: number } | null
}

export type Row = {
  side: Side
  el: HTMLElement
  // The left edge of the first movable slot (right after the fixed icon), in viewport x.
  start: () => number
  // How many movable icons the row shows, less `id`.
  count: (id: string) => number
  // The gap at `index` as an index among all of the side's movable icons, less `id`.
  place: (index: number, id: string) => number
}

const rows = new Set<Row>()
const listeners = new Set<() => void>()
let drag: Drag | null = null

export function registerRow(row: Row) {
  rows.add(row)
  return () => void rows.delete(row)
}

function set(next: Drag | null) {
  drag = next
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const snapshot = () => drag

export function useDrag(): Drag | null {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

/**
 * The gap a dragged icon whose left edge is at `left` would open: the slot nearest it, from the row's first movable
 * slot at `start`, among `count` icons (so 0 to `count`). Never before the fixed icon.
 */
export function slotAt(left: number, start: number, count: number): number {
  return Math.max(0, Math.min(count, Math.round((left - start) / SLOT)))
}

function hit(d: Drag): Drag['over'] {
  for (const row of rows) {
    if (!row.el.isConnected) continue
    const r = row.el.getBoundingClientRect()
    if (r.width <= 0) continue
    if (d.x < r.left || d.x > r.right || d.y < r.top - SLACK_Y || d.y > r.bottom + SLACK_Y) continue
    const index = slotAt(d.x - d.grabX, row.start(), row.count(d.id))
    return { side: row.side, index, place: row.place(index, d.id) }
  }
  return null
}

// After a drag, the click its release sends isn't a click on the icon.
let swallowClick = false
export const takeSwallowedClick = () => {
  const was = swallowClick
  swallowClick = false
  return was
}

type Start = {
  id: string
  label: string
  icon?: string
  from: Side
  x: number
  y: number
  // The icon's box, for where the pointer grabbed it.
  box: DOMRect
  // Puts the icon on `side` at `index`, when it's dropped on a row.
  move: (id: string, side: Side, index: number) => void
}

/** Starts watching a press on a movable icon; it turns into a drag past the threshold. */
export function press(start: Start) {
  let moved = false
  const swallowNextClick = () => {
    swallowClick = true
    // The release's click comes in the same task; nothing else should be swallowed.
    setTimeout(() => (swallowClick = false), 0)
  }
  const finish = () => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onCancel)
    window.removeEventListener('keydown', onKey, true)
    window.removeEventListener('blur', onCancel)
    document.documentElement.style.removeProperty('cursor')
    document.documentElement.style.removeProperty('user-select')
    set(null)
  }
  const onMove = (e: PointerEvent) => {
    if (!moved) {
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < THRESHOLD) return
      moved = true
      document.documentElement.style.cursor = 'grabbing'
      document.documentElement.style.userSelect = 'none'
    }
    const next: Drag = {
      id: start.id,
      label: start.label,
      icon: start.icon,
      from: start.from,
      x: e.clientX,
      y: e.clientY,
      grabX: start.x - start.box.left,
      grabY: start.y - start.box.top,
      over: null,
    }
    next.over = hit(next)
    set(next)
  }
  const onUp = (e: PointerEvent) => {
    const d = drag
    const over = d && moved ? hit({ ...d, x: e.clientX, y: e.clientY }) : null
    finish()
    if (moved) swallowNextClick()
    if (d && over) start.move(d.id, over.side, over.place)
  }
  const onCancel = () => finish()
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !moved) return
    // Esc puts it back and goes no further (it'd close a sidebar overlay or a popup).
    e.preventDefault()
    e.stopPropagation()
    finish()
    // The button is still down; its release mustn't click the icon.
    window.addEventListener('pointerup', swallowNextClick, { once: true })
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onCancel)
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('blur', onCancel)
}
