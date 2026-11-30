import { useSyncExternalStore } from 'react'
import type { Kind, Side } from './panel-sides.ts'

/**
 * Dragging a sidebar icon (panel-tabs.tsx), with pointer events rather than HTML5 drag-and-drop, so it behaves the same
 * in a browser tab and in Electron and the icon can follow the pointer as itself. A press only becomes a drag once the
 * pointer has gone `THRESHOLD` px, so a plain click still opens the tab.
 *
 * Both sidebars' rows register here, so a drag that starts in one knows where the other is. While an icon is over a
 * row, that row opens a gap where it would land and its other icons slide aside. A gap only opens among icons of the
 * dragged one's kind, so a tab never lands among launchers or the reverse. Dropping over no row, Esc, or a cancelled
 * pointer puts it back. A closed sidebar has no row mounted (or a zero-width one), so it's never a target.
 */
export const THRESHOLD = 4
// An icon's slot along the row: size-26 plus the row's gap-2.
export const SLOT = 28
// The hairline between a row's tabs and its launchers: mx-4 and w-px, plus the row's gap-2.
export const HAIRLINE = 11
// How far above or below a row the pointer may stray and still drop onto it.
const SLACK_Y = 10

export type Drag = {
  id: string
  label: string
  icon?: string
  kind: Kind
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
  // The gap nearest a dragged icon of `kind` whose left edge is at viewport x `left`, as an index among the movable
  // icons the row shows, less `id`.
  index: (left: number, id: string, kind: Kind) => number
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
    const index = row.index(d.x - d.grabX, d.id, d.kind)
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
  kind: Kind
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
      kind: start.kind,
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

/** One icon in a row, in the row's order (its tabs, then its launchers). */
export type RowIcon = { id: string; kind: Kind; movable: boolean }

/**
 * Where each icon of a row sits, in px from the row's left edge, with `hairline` between its tabs and launchers when
 * `split`. With `lifted`, that icon leaves the row; with `gap`, a hole opens at `gap` among the row's movable icons
 * (less the lifted one), which must fall among icons of `kind`. `hole` is where the hole starts.
 */
export function layout(
  icons: RowIcon[],
  split: boolean,
  lifted?: string,
  gap?: { index: number; kind: Kind } | null,
): { at: Map<string, number>; hairline: number | null; hole: number | null } {
  const at = new Map<string, number>()
  let x = 0
  let movable = 0
  let hole: number | null = null
  let hairline: number | null = null
  const open = () => {
    hole = x
    x += SLOT
  }
  for (const icon of icons) {
    if (icon.id === lifted) continue
    if (icon.kind === 'launcher' && hairline === null && split) {
      if (gap?.kind === 'tab' && hole === null) open()
      hairline = x
      x += HAIRLINE
    }
    if (gap && hole === null && icon.movable && movable === gap.index && icon.kind === gap.kind) open()
    if (icon.kind === 'launcher' && gap?.kind === 'tab' && hole === null) open()
    at.set(icon.id, x)
    x += SLOT
    if (icon.movable) movable++
  }
  if (gap && hole === null) open()
  return { at, hairline, hole }
}

/**
 * The gaps an icon of `kind` may open in a row, less the `lifted` one, as indexes among the row's movable icons: a
 * tab's among the tabs, a launcher's among the launchers.
 */
export function gapsFor(icons: RowIcon[], kind: Kind, lifted?: string): number[] {
  const movable = icons.filter((i) => i.movable && i.id !== lifted)
  const tabs = movable.filter((i) => i.kind === 'tab').length
  const [from, to] = kind === 'tab' ? [0, tabs] : [tabs, movable.length]
  return Array.from({ length: to - from + 1 }, (_, i) => from + i)
}

/** The gap whose hole is nearest `left` (px from the row's left edge). */
export function nearestGap(icons: RowIcon[], split: boolean, left: number, lifted: string, kind: Kind): number {
  let best = 0
  let distance = Infinity
  for (const index of gapsFor(icons, kind, lifted)) {
    const d = Math.abs(layout(icons, split, lifted, { index, kind }).hole! - left)
    if (d < distance) [best, distance] = [index, d]
  }
  return best
}
