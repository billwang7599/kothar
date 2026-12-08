// Moving a sidebar's labelled rows (sidebar-nav.tsx NavRows): the left sidebar's launchers (Inbox, Artifacts, Research,
// Notes, …) and the right's tabs shown as a list. The same feel as an extension list's reorder (reorder.ts): press a row
// and drag, and it lifts a little and follows the pointer while the rows it passes slide out of its way; let go and it
// settles into its new place; Escape sends it back. Or ⌥↑ / ⌥↓ (Alt elsewhere) on the focused row, which keeps focus and says the new place.
//
// A press that doesn't travel 4 px is a click, so rows still open with one. Rows move only among rows of their own kind
// (tabs among tabs, launchers among launchers), as everywhere in the sidebars (panel-sides.ts). No effect hooks: the
// drag lives in the handlers, and the one frame a dropped row needs to settle from where it was let go is a
// requestAnimationFrame from the pointer-up handler. Reduced motion: no lift, no slide, no settle.
import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { flushSync } from 'react-dom'
import { landing, slide } from './reorder.ts'

/** A row as the mover sees it: its id, its name (for what a screen reader hears), and the group it moves within. */
export type MoveRow = { id: string; label: string; group: string }

/** How far a press must travel before it's a drag rather than a click. */
export const DRAG_SLOP = 4

/** The others' slide and the dropped row's settle: quick, ending soft (motion-tokens.ts EASE_OUT, like SPRING.glide). */
const EASE = 'cubic-bezier(0.16, 1, 0.3, 1)'
const SLIDE = `translate 180ms ${EASE}`
const SETTLE_MS = 200
// The lift: the dragged row grows a little, over the same time.
const LIFT = `scale 180ms ${EASE}, box-shadow 180ms ${EASE}`

/**
 * Where moving `id` to `to` (its place among its group, from 0) puts it among all the movable rows less itself, which is
 * how the sidebars' move takes a place (panel-sides.ts movePanel). Null when it wouldn't move.
 */
export function placeAmong(rows: readonly MoveRow[], id: string, to: number): number | null {
  const row = rows.find((r) => r.id === id)
  if (!row) return null
  const group = rows.filter((r) => r.group === row.group)
  if (to < 0 || to >= group.length || group.indexOf(row) === to) return null
  const rest = rows.filter((r) => r.id !== id)
  const groupRest = group.filter((r) => r.id !== id)
  return to < groupRest.length ? rest.indexOf(groupRest[to]!) : rest.indexOf(groupRest.at(-1)!) + 1
}

/** What a screen reader hears after a move, and at either end. */
export const movedWords = (label: string, place: number, of: number) => `${label} moved, ${place} of ${of}`
export const endWords = (label: string, up: boolean) => `${label} is already ${up ? 'first' : 'last'}`

type Press = { id: string; pointer: number; startY: number }
type Drag = { id: string; pointer: number; startY: number; dy: number; from: number; to: number; tops: number[]; heights: number[]; room: number; group: string[] }
// A dropped row: first drawn where it was let go (`from`, its offset from its new place), then sliding home.
type Settle = { id: string; from: number; home: boolean } | null

/**
 * The row mover for one list. `rows` are the movable rows in order; `move` puts one at a place (placeAmong's). `reduce`
 * turns the motion off. Returns the handlers each row needs and what to say.
 */
export function useRowMove(rows: readonly MoveRow[], move: (id: string, index: number) => void, reduce: boolean) {
  const press = useRef<Press | null>(null)
  // A drag ends with a pointer-up over the row, which also clicks it: that click is swallowed.
  const swallow = useRef(false)
  const [drag, setDragState] = useState<Drag | null>(null)
  // The drag as last set, for the Escape listener (a window listener sees no render's state).
  const live = useRef<Drag | null>(null)
  const unlisten = useRef<(() => void) | null>(null)
  const setDrag = (next: Drag | null) => {
    live.current = next
    if (!next) {
      unlisten.current?.()
      unlisten.current = null
    }
    setDragState(next)
  }
  const [settle, setSettle] = useState<Settle>(null)
  const [said, setSaid] = useState('')
  const announce = (text: string) => setSaid((was) => (was === text ? `${text} ` : text))

  const groupOf = (id: string) => {
    const group = rows.find((r) => r.id === id)?.group
    return rows.filter((r) => r.group === group)
  }

  /** Moves a row by one place in its group (-1 up, 1 down); says where it went. Returns whether it moved. */
  const step = (id: string, by: -1 | 1): boolean => {
    const group = groupOf(id)
    const row = group.find((r) => r.id === id)
    if (!row) return false
    const to = group.indexOf(row) + by
    const index = placeAmong(rows, id, to)
    if (index === null) {
      announce(endWords(row.label, by < 0))
      return false
    }
    move(id, index)
    announce(movedWords(row.label, to + 1, group.length))
    return true
  }

  /** ⌥↑ / ⌥↓ on a row: one place, focus kept on it though its node moved. */
  const onKeyDown = (id: string) => (e: KeyboardEvent<HTMLElement>) => {
    if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
    if (!rows.some((r) => r.id === id)) return
    e.preventDefault()
    e.stopPropagation()
    const list = e.currentTarget.closest('[data-nav-rows]')
    flushSync(() => step(id, e.key === 'ArrowUp' ? -1 : 1))
    const el = list?.querySelector<HTMLElement>(`[data-nav-row="${CSS.escape(id)}"]`)
    if (el && document.activeElement !== el) el.focus()
  }

  /** Draws a dropped (or sent back) row `from` px off its place, then slides it home. */
  const settleFrom = (id: string, from: number) => {
    if (reduce) return
    flushSync(() => setSettle({ id, from, home: false }))
    // Two frames, so the start offset is painted before the slide home begins.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        setSettle((s) => (s?.id === id ? { ...s, home: true } : s))
        setTimeout(() => setSettle((s) => (s?.id === id && s.home ? null : s)), SETTLE_MS)
      }),
    )
  }

  const start = (e: PointerEvent<HTMLElement>, id: string) => {
    const group = groupOf(id)
    const list = e.currentTarget.closest('[data-nav-rows]')
    const els = group.map((r) => list?.querySelector<HTMLElement>(`[data-nav-row="${CSS.escape(r.id)}"]`))
    if (group.length < 2 || els.some((el) => !el)) return
    const rects = els.map((el) => el!.getBoundingClientRect())
    const from = group.findIndex((r) => r.id === id)
    const tops = rects.map((r) => r.top)
    const heights = rects.map((r) => r.height)
    // A row's room: from its top to the next row's (its height and the gap after it).
    const room = tops[from + 1] !== undefined ? tops[from + 1]! - tops[from]! : from > 0 ? tops[from]! - tops[from - 1]! : heights[from]!
    e.currentTarget.setPointerCapture?.(e.pointerId)
    // Escape puts the row back where it was. Listened for on the window only while a row is dragged.
    const onKey = (k: globalThis.KeyboardEvent) => {
      const was = live.current
      if (k.key !== 'Escape' || !was) return
      k.preventDefault()
      k.stopPropagation()
      press.current = null
      swallow.current = true
      setDrag(null)
      settleFrom(was.id, was.dy)
    }
    window.addEventListener('keydown', onKey, true)
    unlisten.current = () => window.removeEventListener('keydown', onKey, true)
    const dy = e.clientY - press.current!.startY
    setDrag({ id, pointer: e.pointerId, startY: press.current!.startY, dy, from, to: landing(tops, heights, from, dy), tops, heights, room, group: group.map((r) => r.id) })
  }

  /** The pointer handlers for the row with id (only movable rows get them). */
  const handlers = (id: string) => ({
    onPointerDown(e: PointerEvent<HTMLElement>) {
      if (e.button !== 0 || e.ctrlKey || e.metaKey) return
      swallow.current = false
      press.current = { id, pointer: e.pointerId, startY: e.clientY }
    },
    onPointerMove(e: PointerEvent<HTMLElement>) {
      if (drag) {
        if (drag.id !== id || e.pointerId !== drag.pointer) return
        const dy = e.clientY - drag.startY
        setDrag({ ...drag, dy, to: landing(drag.tops, drag.heights, drag.from, dy) })
        return
      }
      const p = press.current
      if (!p || p.id !== id || p.pointer !== e.pointerId || Math.abs(e.clientY - p.startY) < DRAG_SLOP) return
      start(e, id)
    },
    onPointerUp(e: PointerEvent<HTMLElement>) {
      press.current = null
      if (!drag || drag.id !== id || e.pointerId !== drag.pointer) return
      swallow.current = true
      const residual = drag.dy - (drag.to - drag.from) * drag.room
      const index = placeAmong(rows, id, drag.to)
      // The move and the dropped row's start offset land in one frame, then it settles to its new place.
      flushSync(() => {
        setDrag(null)
        if (index !== null) {
          move(id, index)
          const label = rows.find((r) => r.id === id)?.label ?? ''
          announce(movedWords(label, drag.to + 1, drag.group.length))
        }
      })
      settleFrom(id, index === null ? drag.dy : residual)
    },
    onPointerCancel() {
      press.current = null
      setDrag(null)
    },
    onClickCapture(e: { preventDefault: () => void; stopPropagation: () => void }) {
      if (!swallow.current) return
      swallow.current = false
      e.preventDefault()
      e.stopPropagation()
    },
  })

  /** The row's offset: the dragged one follows the pointer, the others make room, a dropped one settles. */
  const style = (id: string): CSSProperties | undefined => {
    if (drag) {
      if (id === drag.id) {
        return { translate: `0px ${drag.dy}px`, position: 'relative', zIndex: 1, ...(!reduce && { scale: '1.02', transition: LIFT }) }
      }
      const i = drag.group.indexOf(id)
      if (i < 0) return undefined
      return { translate: `0px ${slide(i, drag.from, drag.to, drag.room)}px`, transition: reduce ? undefined : SLIDE }
    }
    // After a drop every other row is drawn where it now is, with no transition (the list just changed under them);
    // the dropped one starts where it was let go and slides home.
    if (settle?.id !== id) return undefined
    return settle.home
      ? { translate: '0px 0px', position: 'relative', zIndex: 1, transition: `${SLIDE}, ${LIFT}` }
      : { translate: `0px ${settle.from}px`, position: 'relative', zIndex: 1, scale: '1.02' }
  }

  return { dragging: drag?.id, settling: settle?.id, said, step, onKeyDown, handlers, style }
}
