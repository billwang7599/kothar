// Moving a list's rows (an extension list's reorder): by the grip at a row's start, the dragged row following the
// pointer while the others slide out of its way, or by ⌥↑ / ⌥↓ (Alt elsewhere) on the focused row. When a row lands
// somewhere new, send gets the keys in their new order; the list shows that order at once and keeps it until the
// extension draws the list again. Pointer events and transforms only: Motion runs here without its drag and layout
// features (LazyMotion, domAnimation), and no effect hooks: everything happens in the handlers.
import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { flushSync } from 'react-dom'

/** keys with key moved to place `to` (from 0, clamped). A key that isn't there leaves them as they are. */
export function moveKey(keys: readonly string[], key: string, to: number): string[] {
  const from = keys.indexOf(key)
  if (from < 0) return [...keys]
  const rest = keys.filter((_, i) => i !== from)
  const at = Math.max(0, Math.min(rest.length, Math.trunc(to)))
  return [...rest.slice(0, at), key, ...rest.slice(at)]
}

/**
 * Where a dragged row lands: the place whose rows above it all have their middles above the dragged row's middle.
 * tops and heights are the rows' at the drag's start, from is the dragged row's place, dy how far it has moved.
 */
export function landing(tops: readonly number[], heights: readonly number[], from: number, dy: number): number {
  const middle = tops[from]! + heights[from]! / 2 + dy
  let to = 0
  tops.forEach((top, i) => {
    if (i !== from && top + heights[i]! / 2 < middle) to++
  })
  return to
}

/** How far the row at place i slides while the row from `from` hovers over `to`: one dragged row's room, or none. */
export function slide(i: number, from: number, to: number, room: number): number {
  if (from < to && i > from && i <= to) return -room
  if (to < from && i >= to && i < from) return room
  return 0
}

/** The words a screen reader hears when a row lands. */
export const movedTo = (place: number, of: number) => `Moved to ${place} of ${of}`

type Drag = { key: string; pointer: number; from: number; to: number; startY: number; dy: number; tops: number[]; heights: number[]; room: number }

// The others' slide: quick and settling, like the sidebar's rows (INTERACTIONS.md: under 200 ms for direct moves).
const SLIDE = 'transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1)'

export function useReorder(keys: readonly string[], send: (order: string[]) => void) {
  const list = useRef<HTMLUListElement>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  // The order the user just made, until the extension's next draw (a list with other keys) replaces it.
  const [made, setMade] = useState<{ base: string; order: string[] } | null>(null)
  const [said, setSaid] = useState('')
  const base = keys.join('\n')
  const order = made && made.base === base ? made.order : [...keys]

  const land = (key: string, to: number) => {
    const next = moveKey(order, key, to)
    setMade({ base, order: next })
    setSaid(movedTo(to + 1, order.length))
    send(next)
  }
  const rows = () => [...(list.current?.children ?? [])].filter((el): el is HTMLElement => el instanceof HTMLElement && el.tagName === 'LI')

  /** The grip's pointer handlers for the row with key. */
  const grip = (key: string) => ({
    onPointerDown(e: PointerEvent<HTMLElement>) {
      if (e.button !== 0) return
      const from = order.indexOf(key)
      const rects = rows().map((row) => row.getBoundingClientRect())
      if (from < 0 || rects.length !== order.length) return
      e.preventDefault()
      e.currentTarget.setPointerCapture?.(e.pointerId)
      const tops = rects.map((r) => r.top)
      const heights = rects.map((r) => r.height)
      // A row's room: from its top to the next row's (its height and the gap after it).
      const room = tops[from + 1] !== undefined ? tops[from + 1]! - tops[from]! : from > 0 ? tops[from]! - tops[from - 1]! : heights[from]!
      setDrag({ key, pointer: e.pointerId, from, to: from, startY: e.clientY, dy: 0, tops, heights, room })
    },
    onPointerMove(e: PointerEvent<HTMLElement>) {
      if (!drag || drag.key !== key || e.pointerId !== drag.pointer) return
      const dy = e.clientY - drag.startY
      setDrag({ ...drag, dy, to: landing(drag.tops, drag.heights, drag.from, dy) })
    },
    onPointerUp(e: PointerEvent<HTMLElement>) {
      if (!drag || drag.key !== key || e.pointerId !== drag.pointer) return
      setDrag(null)
      if (drag.to !== drag.from) land(key, drag.to)
    },
    onPointerCancel() {
      setDrag(null)
    },
  })

  /** ⌥↑ / ⌥↓ on a row: moves it one place, and keeps focus on its row. */
  const onKeyDown = (key: string) => (e: KeyboardEvent<HTMLElement>) => {
    if (!e.altKey || e.metaKey || e.ctrlKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
    e.preventDefault()
    e.stopPropagation()
    const to = order.indexOf(key) + (e.key === 'ArrowUp' ? -1 : 1)
    if (to < 0 || to >= order.length) return
    const focused = document.activeElement
    flushSync(() => land(key, to))
    if (focused instanceof HTMLElement && !focused.isConnected) return
    if (focused instanceof HTMLElement && document.activeElement !== focused) focused.focus()
  }

  /** The row's slide while a row is dragged: the dragged one follows the pointer, the others make room. */
  const style = (key: string, i: number): CSSProperties | undefined => {
    if (!drag) return undefined
    if (key === drag.key) return { transform: `translateY(${drag.dy}px)`, position: 'relative', zIndex: 1 }
    return { transform: `translateY(${slide(i, drag.from, drag.to, drag.room)}px)`, transition: SLIDE }
  }

  return { list, order, dragging: drag?.key, said, grip, onKeyDown, style }
}
