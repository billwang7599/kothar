// The one way to put a list's rows in a new order, used by every reorderable list in the app: spaces and their groups
// (sidebar.tsx), the sidebars' labelled rows (sidebar-nav.tsx) and extension lists such as Bookmarks (extension-view.tsx,
// through useReorder below). INTERACTIONS.md [19] is the spec. Lists hand it their items and a move; it owns the drag,
// the keyboard (⌥↑ / ⌥↓), a step asked for in code, what a screen reader hears and all the motion, so every list looks and
// behaves the same.
//
// - Drag: a press that travels DRAG_SLOP px lifts the row (scale 1.02, the floating shadow, the panel's colour) and it
//   follows the pointer 1:1; the rows it passes slide out of its way on `translate`. Let go and it lands, then slides
//   home from where it was let go. Escape sends it back. A press that doesn't travel is a click, so rows still open.
// - A list whose order comes back later (spaces: the core sends the new order) keeps the rows where the drop left them
//   until it does, or a second at most, so nothing pops back first.
// - Keyboard: ⌥↑ / ⌥↓ (Alt elsewhere) move the focused row one place, keep focus on it and say where it went.
// - Groups: each item moves among the items of its own group (a sidebar's tabs, its launchers; Pinned, a group of
//   spaces). `lanes` lets an item land in other groups too; then the headers between them (`data-reorder-fixed`) slide
//   with the rows, and where it lands is read from what's just above it.
// - Into another group: the list draws the item anew there and drops the old row. Its old row leaves at once, unseen,
//   since the rows that slid already closed the room it left (`dragging` stays on that leaving copy, so a list hides
//   it); the new one appears whole (`landed`) and settles in from where it was let go, so nothing's drawn twice.
// - Into a folded group (`folded`): it has no row there to settle into, so it glides up into that group's header and
//   fades as it arrives (`--base`), while every row below where it was closes its room on the same beat; the header
//   stays lit until then. Only then is the move sent, so the list's new order lands on rows already where it puts them.
// - Reduced motion: no lift, no slide, no settle; the dragged row still follows the pointer.
// - Any other new order (⌥↑ / ⌥↓ once the core's order lands, a group moved, another window's move): `ReorderSlide`
//   around the list slides each row from where it was to its new place on SPRING.layout, at most REORDER_TRAVEL px
//   (further, it slides in that far and fades in). A drop's own settle is left to the drag above.
//
// No effect hooks: everything happens in the event handlers, and the one hand-over from a held drop to its settle is
// state set during render. Pointer events and CSS only (no Motion drag or layout features).
import { Component, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { useReducedMotionConfig } from 'motion/react'
import { REORDER_TRAVEL, SPRING, springCss } from './motion-tokens.ts'

// ---------------------------------------------------------------------------------------------------------------------
// The arithmetic, kept pure so it's tested on its own.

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

/** A row's room: from its top to the next one's (its height and the gap after it); the last row's height and gap. */
export function rooms(tops: readonly number[], heights: readonly number[]): number[] {
  return tops.map((top, i) => {
    if (tops[i + 1] !== undefined) return tops[i + 1]! - top
    const gap = i > 0 ? Math.max(0, top - (tops[i - 1]! + heights[i - 1]!)) : 0
    return heights[i]! + gap
  })
}

/** How far the dragged row's own place moves when it lands at `to`: the rooms of the rows it passed. */
export function shift(room: readonly number[], from: number, to: number): number {
  let by = 0
  for (let i = from + 1; i <= to; i++) by += room[i]!
  for (let i = to; i < from; i++) by -= room[i]!
  return by
}

/** One stop along a lane: an item's row (or rows), or a fixed header that starts a group. */
export type Stop = { id: string; group: string } | { fixed: string }

/**
 * Where landing at place `to` (with the dragged stop at `from` taken out) puts it: the group of what's just above it,
 * and its place among that group's items. Right under a header, it's first in that header's group.
 */
export function target(stops: readonly Stop[], from: number, to: number): { group: string; index: number } | null {
  const others = stops.filter((_, i) => i !== from)
  const above = others[to - 1]
  if (!above) {
    const first = others[0]
    if (!first) return null
    return { group: 'fixed' in first ? first.fixed : first.group, index: 0 }
  }
  if ('fixed' in above) return { group: above.fixed, index: 0 }
  let index = 0
  for (let i = to - 1; i >= 0; i--) {
    const s = others[i]!
    if ('fixed' in s) break
    if (s.group === above.group) index++
  }
  return { group: above.group, index }
}

/**
 * Where moving `id` to `to` (its place among its group, from 0) puts it among all the rows less itself, which is how
 * the sidebars' store takes a place (panel-sides.ts movePanel). Null when it wouldn't move.
 */
export function placeAmong(rows: readonly { id: string; group?: string }[], id: string, to: number): number | null {
  const row = rows.find((r) => r.id === id)
  if (!row) return null
  const group = rows.filter((r) => r.group === row.group)
  if (to < 0 || to >= group.length || group.indexOf(row) === to) return null
  const rest = rows.filter((r) => r.id !== id)
  const groupRest = group.filter((r) => r.id !== id)
  return to < groupRest.length ? rest.indexOf(groupRest[to]!) : rest.indexOf(groupRest.at(-1)!) + 1
}

/** Whether the ids in both lists come in another order now (ids added or gone don't count: they open or close). */
export function reordered(was: readonly string[], now: readonly string[]): boolean {
  if (was === now) return false
  const inNow = new Set(now)
  const inWas = new Set(was)
  const before = was.filter((id) => inNow.has(id))
  const after = now.filter((id) => inWas.has(id))
  return before.some((id, i) => after[i] !== id)
}

/** Where a row that moved `dy` px starts its slide home: at most `max` away, and faded when it was further. */
export function slideStart(dy: number, max: number): { from: number; fade: boolean } {
  return { from: Math.max(-max, Math.min(max, dy)), fade: Math.abs(dy) > max }
}

/** What a screen reader hears after a move, and at either end. Unnamed rows (an extension's keys) just say the place. */
export const movedWords = (label: string | undefined, place: number, of: number) => (label ? `${label} moved, ${place} of ${of}` : movedTo(place, of))
export const movedTo = (place: number, of: number) => `Moved to ${place} of ${of}`
export const endWords = (label: string | undefined, up: boolean) => `${label || 'It'} is already ${up ? 'first' : 'last'}`

/** The words that say how to move a row from the keyboard, as this platform spells the keys. */
export const moveRowKeys = (mac: boolean) => (mac ? 'Drag or ⌥↑ ⌥↓ to move' : 'Drag or Alt+↑ Alt+↓ to move')

// ---------------------------------------------------------------------------------------------------------------------
// The look. Every list gets it from here, so a lifted row is the same everywhere whatever its own classes say.

/** How far a press must travel before it's a drag rather than a click. */
export const DRAG_SLOP = 4
/** How long a drop waits for a list whose order comes back later (the core's), before the row goes back. */
export const HOLD_MS = 1_000
// Quick, ending soft (motion-tokens.ts EASE_OUT, like SPRING.glide); under 200 ms for direct moves.
const EASE = 'cubic-bezier(0.16, 1, 0.3, 1)'
const SLIDE = `translate 180ms ${EASE}`
const LIFT_IN = `scale 180ms ${EASE}, box-shadow 180ms ${EASE}`
const SETTLE = `200ms ${EASE}`
// Into a folded group: the row glides into its header (`--base`) and fades out over its last part (`--fast`). The fade
// is a filter, since a list's rows may have their opacity driven by Motion (a space's row opening and closing).
export const TUCK_MS = 220
const TUCK = `translate ${TUCK_MS}ms ${EASE}, scale ${TUCK_MS}ms ${EASE}, filter 150ms ${EASE} 40ms, box-shadow 150ms ${EASE}`
// The lifted row: a step up in shadow, on the panel's colour so it reads as picked up off the list.
const LIFTED: CSSProperties = { scale: '1.02', boxShadow: 'var(--shadow-floating)', background: 'var(--panel)', borderRadius: 6 }
// How near the scrolling list's edge the pointer must be for it to scroll while dragging, and by how much per move.
const EDGE = 24
const EDGE_STEP = 8

// ---------------------------------------------------------------------------------------------------------------------
// The hook.

/** An item in the list: its id, its name (what a screen reader hears) and the group it moves within. */
export type ReorderItem = { id: string; label?: string; group?: string }
/** Where an item goes: its group and its place among that group's items (itself left out), from 0. */
export type ReorderTo = { group: string; index: number }
/** How a move was made: dragged, ⌥ and an arrow, or a step asked for in code (`step`). */
export type ReorderHow = 'drag' | 'key' | 'menu'
/** A row on screen and the item (or header) it shows; an item may have several (a space and its subagents). */
export type ReorderEl = { el: HTMLElement } & ({ id: string } | { fixed: string })

type Options = {
  // The groups an item from `group` may land in, its own among them. Left out, it stays in its own.
  lanes?: (group: string) => readonly string[]
  // Finds the rows, for a list that doesn't mark them; by default the rows marked `data-reorder-row="<id>"` (and
  // headers `data-reorder-fixed="<group>"`) inside the pressed row's `data-reorder` list.
  scan?: (from: HTMLElement) => ReorderEl[] | null
  // Whether a group is folded, so its items aren't drawn: an item dropped into one glides into its header instead.
  folded?: (group: string) => boolean
}

type Drag = {
  id: string
  pointer: number
  startY: number
  startScroll: number
  scroller: HTMLElement | null
  dy: number
  from: number
  to: number
  stops: Stop[]
  tops: number[]
  heights: number[]
  room: number[]
}
// A drop waiting for its list's new order: the rows stay where it left them. `key` is the order it was dropped on;
// `back` once it waited too long, so the row goes back where it was. Into a folded group, `tuck` is how far the row
// glides to reach that group's header, and `sent` says the glide is over and the move went out.
type Held = { drag: Drag; key: string; token: number; back?: boolean; tuck?: number; sent?: boolean }
// A dropped (or sent back) row sliding home from `from` px off its place. `n` restarts the animation for a new drop.
type Settle = { id: string; from: number; n: number }

const groupOf = (item: ReorderItem) => item.group ?? ''
const keyOf = (items: readonly ReorderItem[]) => items.map((i) => `${i.id}\t${groupOf(i)}`).join('\n')

/** The rows marked in the pressed row's list (not in a list nested inside it). */
function scanMarked(from: HTMLElement): ReorderEl[] {
  const root = from.closest<HTMLElement>('[data-reorder]')
  if (!root) return []
  const els = [...root.querySelectorAll<HTMLElement>('[data-reorder-row],[data-reorder-fixed]')]
  return els
    .filter((el) => el.parentElement?.closest('[data-reorder]') === root)
    .map((el) => (el.dataset.reorderRow !== undefined ? { el, id: el.dataset.reorderRow } : { el, fixed: el.dataset.reorderFixed ?? '' }))
}

/** The scrolling box a list is in, so a drag near its edge scrolls it. */
function scrollerOf(el: HTMLElement | null): HTMLElement | null {
  for (let at = el; at; at = at.parentElement) {
    const y = getComputedStyle(at).overflowY
    if ((y === 'auto' || y === 'scroll') && at.scrollHeight > at.clientHeight) return at
  }
  return null
}

/** The element to focus for an item's row: itself if it takes focus, else the first thing in it that does. */
function focusable(root: ParentNode, id: string): HTMLElement | null {
  const el = root.querySelector<HTMLElement>(`[data-reorder-row="${CSS.escape(id)}"]`)
  if (!el) return null
  return el.matches('button, [tabindex], a[href], input') ? el : el.querySelector<HTMLElement>('button, [tabindex], a[href], input')
}

/**
 * The reorder for one list. `items` are its movable items in the order shown; `move` puts one at a place in a group
 * (always its own unless `lanes` says otherwise). Returns what each row needs: `row(id)` (its style and data
 * attributes, spread on every element marked for it), `handlers(id)` (on what's pressed to drag it: the row, or a
 * grip), `onKeyDown(id)`, `fixed(group)` for a header that slides with the rows, and `canStep` / `step` for a move
 * one place from code (no menu offers Move up / Move down: dragging and ⌥↑ / ⌥↓ do). Render `said` in a polite live region (role "status", sr-only).
 */
export function useReorderRows(items: readonly ReorderItem[], move: (id: string, to: ReorderTo, how: ReorderHow) => void, options: Options = {}) {
  const reduce = !!useReducedMotionConfig()
  const press = useRef<{ id: string; pointer: number; startY: number } | null>(null)
  // A drag ends with a pointer-up over the row, which also clicks it: that click is swallowed.
  const swallow = useRef(false)
  const [drag, setDragState] = useState<Drag | null>(null)
  const [held, setHeld] = useState<Held | null>(null)
  const [settle, setSettle] = useState<Settle | null>(null)
  // The item whose held drop just came back in its new order: a list that draws it anew there (a space dropped into
  // another group) shows it at once, at full size, rather than opening it from nothing.
  const [landed, setLanded] = useState<string | null>(null)
  const [said, setSaid] = useState('')
  // The drag as last set, for the Escape listener (a window listener sees no render's state), and a count that tells
  // one drop's settle from the next.
  const live = useRef<{ drag: Drag | null; n: number }>({ drag: null, n: 0 })
  // The drop's timers (gliding into a folded group, and giving up on an order that never came back) and the Escape
  // listener live as long as the list: they're cleared when it goes, so none fires into a list that's gone (or a test
  // that has finished).
  const [lifetime] = useState(() => new ListLifetime())
  useSyncExternalStore(lifetime.subscribe, lifetime.snapshot, lifetime.snapshot)
  const later = lifetime.later
  const key = keyOf(items)

  const setDrag = (next: Drag | null) => {
    live.current.drag = next
    if (!next) lifetime.unlisten()
    setDragState(next)
  }
  const settleFrom = (id: string, from: number, n: number) => setSettle(reduce || Math.abs(from) < 0.5 ? null : { id, from, n })
  const startSettle = (id: string, from: number) => settleFrom(id, from, ++live.current.n)
  // The new order is here: the held drop settles into its place from where it was let go. Or nothing came back in
  // time (offline, or the move was refused): it goes back where it was.
  if (held && (held.back || (held.key !== key && (held.tuck === undefined || held.sent)))) {
    const { drag: d } = held
    setHeld(null)
    if (held.tuck === undefined) {
      if (landed !== d.id) setLanded(d.id)
      settleFrom(d.id, held.back && held.key === key ? d.dy : d.dy - shift(d.room, d.from, d.to), held.token)
    } else if (held.key === key) {
      // Tucked into a folded group but the move never came back: it comes back out of the header.
      settleFrom(d.id, held.tuck, held.token)
    }
    // Tucked and moved: it's in the folded group now, drawn nowhere; the rows are already where the new order puts them.
  }
  const announce = (text: string) => setSaid((was) => (was === text ? `${text} ` : text))

  const sameGroup = (id: string) => {
    const item = items.find((i) => i.id === id)
    return item ? items.filter((i) => groupOf(i) === groupOf(item)) : []
  }
  /** Whether the item can move one place up (-1) or down (1) within its group. */
  const canStep = (id: string, by: -1 | 1) => {
    const group = sameGroup(id)
    const at = group.findIndex((i) => i.id === id) + by
    return at >= 0 && at < group.length && group.length > 1
  }
  /** Moves an item one place within its group and says where it went (or that it's already at that end). */
  const step = (id: string, by: -1 | 1, how: ReorderHow = 'menu'): boolean => {
    const group = sameGroup(id)
    const item = group.find((i) => i.id === id)
    if (!item) return false
    const to = group.indexOf(item) + by
    if (to < 0 || to >= group.length) {
      announce(endWords(item.label, by < 0))
      return false
    }
    move(id, { group: groupOf(item), index: to }, how)
    announce(movedWords(item.label, to + 1, group.length))
    return true
  }

  /** ⌥↑ / ⌥↓ on a row: one place, with focus kept on it though React moved its node. */
  const onKeyDown = (id: string) => (e: KeyboardEvent<HTMLElement>) => {
    if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
    if (!items.some((i) => i.id === id)) return
    e.preventDefault()
    e.stopPropagation()
    const focused = document.activeElement
    const root = e.currentTarget.closest('[data-reorder]') ?? document
    flushSync(() => step(id, e.key === 'ArrowUp' ? -1 : 1, 'key'))
    if (focused instanceof HTMLElement && focused.isConnected) {
      if (document.activeElement !== focused) focused.focus()
      return
    }
    focusable(root, id)?.focus()
  }

  /** Lifts the pressed row: measures the rows it may move among, and listens for Escape while it's dragged. */
  const start = (e: PointerEvent<HTMLElement>, id: string) => {
    const item = items.find((i) => i.id === id)
    if (!item) return
    const lanes = new Set(options.lanes?.(groupOf(item)) ?? [groupOf(item)])
    lanes.add(groupOf(item))
    const groups = new Map(items.map((i) => [i.id, groupOf(i)]))
    const found = (options.scan ?? scanMarked)(e.currentTarget)
    if (!found) return
    // One stop per item (its rows joined: a space and the subagents under it) and per header, in the order shown.
    const stops: Stop[] = []
    const boxes: { top: number; bottom: number }[] = []
    const index = new Map<string, number>()
    for (const f of found) {
      const r = f.el.getBoundingClientRect()
      if ('id' in f) {
        const group = groups.get(f.id)
        if (group === undefined || !lanes.has(group)) continue
        const at = index.get(f.id)
        if (at !== undefined) {
          boxes[at] = { top: Math.min(boxes[at]!.top, r.top), bottom: Math.max(boxes[at]!.bottom, r.top + r.height) }
          continue
        }
        index.set(f.id, stops.length)
        stops.push({ id: f.id, group })
      } else {
        if (lanes.size < 2 || !lanes.has(f.fixed)) continue
        stops.push({ fixed: f.fixed })
      }
      boxes.push({ top: r.top, bottom: r.top + r.height })
    }
    const from = index.get(id)
    if (from === undefined || stops.length < 2) return
    const tops = boxes.map((b) => b.top)
    const heights = boxes.map((b) => b.bottom - b.top)
    e.currentTarget.setPointerCapture?.(e.pointerId)
    // Escape puts the row back where it was. Listened for on the window only while a row is dragged.
    const onKey = (k: globalThis.KeyboardEvent) => {
      const was = live.current.drag
      if (k.key !== 'Escape' || !was) return
      k.preventDefault()
      k.stopPropagation()
      press.current = null
      swallow.current = true
      setDrag(null)
      startSettle(was.id, was.dy)
    }
    window.addEventListener('keydown', onKey, true)
    lifetime.listen(() => window.removeEventListener('keydown', onKey, true))
    const scroller = scrollerOf(e.currentTarget)
    const startY = press.current!.startY
    const dy = e.clientY - startY
    setSettle(null)
    setLanded(null)
    setDrag({ id, pointer: e.pointerId, startY, startScroll: scroller?.scrollTop ?? 0, scroller, dy, from, to: landing(tops, heights, from, dy), stops, tops, heights, room: rooms(tops, heights) })
  }

  /** The pointer handlers for what's pressed to drag the item: its row, or its grip. */
  const handlers = (id: string) => ({
    onPointerDown(e: PointerEvent<HTMLElement>) {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || held) return
      swallow.current = false
      press.current = { id, pointer: e.pointerId, startY: e.clientY }
    },
    onPointerMove(e: PointerEvent<HTMLElement>) {
      if (drag) {
        if (drag.id !== id || e.pointerId !== drag.pointer) return
        // Near the scrolling list's edge, it scrolls; the row stays under the pointer.
        const box = drag.scroller?.getBoundingClientRect()
        if (drag.scroller && box) {
          if (e.clientY < box.top + EDGE) drag.scroller.scrollTop -= EDGE_STEP
          else if (e.clientY > box.bottom - EDGE) drag.scroller.scrollTop += EDGE_STEP
        }
        const dy = e.clientY - drag.startY + ((drag.scroller?.scrollTop ?? 0) - drag.startScroll)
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
      const to = target(drag.stops, drag.from, drag.to)
      const item = items.find((i) => i.id === id)
      const was = item ? sameGroup(id).indexOf(item) : -1
      const moves = !!to && !!item && (to.group !== groupOf(item) || to.index !== was)
      if (!moves || !to) {
        setDrag(null)
        return startSettle(id, drag.dy)
      }
      // The rows stay where the drop left them until the list's new order is drawn, then the row settles in.
      const token = ++live.current.n
      const send = () => {
        move(id, to, 'drag')
        const of = items.filter((i) => groupOf(i) === to.group).length + (to.group === groupOf(item!) ? 0 : 1)
        announce(movedWords(item!.label, to.index + 1, of))
        // Nothing came back (offline, or the move was refused): the row goes back where it was.
        later(() => setHeld((h) => (h?.token === token ? { ...h, back: true } : h)), HOLD_MS)
      }
      const tuck = to.group !== groupOf(item!) && !reduce && options.folded?.(to.group) ? tuckBy(drag, to.group) : undefined
      if (tuck === undefined) {
        flushSync(() => {
          setDrag(null)
          setHeld({ drag, key, token })
          send()
        })
        return
      }
      // Into a folded group: it glides into the header first, and the move goes out once it's there.
      setDrag(null)
      setHeld({ drag, key, token, tuck })
      later(() => {
        setHeld((h) => (h?.token === token ? { ...h, sent: true } : h))
        send()
      }, TUCK_MS)
    },
    onPointerCancel() {
      press.current = null
      if (drag) setDrag(null)
    },
    onClickCapture(e: { preventDefault: () => void; stopPropagation: () => void }) {
      if (!swallow.current) return
      swallow.current = false
      e.preventDefault()
      e.stopPropagation()
    },
  })

  const shown = drag ?? held?.drag ?? null
  const tucking = !drag && held?.tuck !== undefined ? held.tuck : undefined
  // Gliding into a folded group, the row leaves the list: everything below where it was closes its room.
  const offset = (at: number) =>
    !shown ? 0 : tucking !== undefined ? (at > shown.from ? -shown.room[shown.from]! : 0) : slide(at, shown.from, shown.to, shown.room[shown.from]!)

  /** The style for an item's row: lifted and following the pointer, making room, settling home, or nothing. */
  const style = (id: string): CSSProperties | undefined => {
    if (shown) {
      const at = shown.stops.findIndex((s) => 'id' in s && s.id === id)
      if (at < 0) return undefined
      if (at === shown.from && tucking !== undefined) {
        return { translate: `0px ${tucking}px`, position: 'relative', zIndex: 1, ...LIFTED, scale: '0.96', boxShadow: 'none', filter: 'opacity(0)', transition: TUCK }
      }
      if (at === shown.from) {
        return { translate: `0px ${shown.dy}px`, position: 'relative', zIndex: 1, ...(!reduce && { ...LIFTED, transition: LIFT_IN }) }
      }
      return { translate: `0px ${offset(at)}px`, transition: reduce ? undefined : SLIDE }
    }
    if (settle?.id !== id) return undefined
    return {
      ['--reorder-from' as string]: `${settle.from}px`,
      animation: `reorder-settle-${settle.n % 2 ? 'a' : 'b'} ${SETTLE}`,
      position: 'relative',
      zIndex: 1,
    }
  }

  /** What every element marked for an item takes: its style, and whether it's dragged or settling. */
  const row = (id: string) => ({
    style: style(id),
    'data-dragging': shown?.id === id ? '' : undefined,
    'data-settling': settle?.id === id ? '' : undefined,
    onAnimationEnd:
      settle?.id === id
        ? () => {
            setSettle((s) => (s?.id === id ? null : s))
            // Settled: should its row be drawn anew later (its group folded and opened), it opens like the others.
            setLanded((l) => (l === id ? null : l))
          }
        : undefined,
  })

  /** A header between groups (`data-reorder-fixed`): it slides with the rows while an item crosses it. */
  const fixed = (group: string): CSSProperties | undefined => {
    if (!shown) return undefined
    const at = shown.stops.findIndex((s) => 'fixed' in s && s.fixed === group)
    if (at < 0) return undefined
    return { translate: `0px ${offset(at)}px`, transition: reduce ? undefined : SLIDE }
  }

  /** Where the dragged item would land right now, for a list that marks the group it's going into. */
  // Gliding into a folded group, it still is (so the header stays lit until it's there).
  const aiming = drag ?? (tucking !== undefined ? held!.drag : null)
  const over = aiming ? target(aiming.stops, aiming.from, aiming.to) : null

  return { dragging: shown?.id, settling: settle?.id, landed, over, said, row, style, fixed, handlers, onKeyDown, canStep, step }
}

/**
 * The timers one list's drops start and its mid-drag Escape listener, cleared when the list goes. A list subscribes
 * to it (useSyncExternalStore) for as long as it's mounted: React unsubscribes when it unmounts, which no event,
 * render or single ref callback hears (rows come and go on their own), and DESIGN.md's Effects rules out an effect.
 */
class ListLifetime {
  private pending = new Set<ReturnType<typeof setTimeout>>()
  private stopListening: (() => void) | null = null
  /** Keeps how to remove the window listener a drag added, until the drag ends or the list goes. */
  listen = (stop: () => void) => {
    this.stopListening = stop
  }
  unlisten = () => {
    this.stopListening?.()
    this.stopListening = null
  }
  later = (run: () => void, ms: number) => {
    const t = setTimeout(() => {
      this.pending.delete(t)
      run()
    }, ms)
    this.pending.add(t)
  }
  subscribe = () => () => {
    for (const t of this.pending) clearTimeout(t)
    this.pending.clear()
    this.unlisten()
  }
  // Nothing to read: the subscription is only how the list's lifetime is heard.
  snapshot = () => 0
}

/** How far a dragged row glides to reach a folded group's header, once the rows below it have closed its room. */
function tuckBy(drag: Drag, group: string): number | undefined {
  const at = drag.stops.findIndex((s) => 'fixed' in s && s.fixed === group)
  if (at < 0) return undefined
  return drag.tops[at]! - (at > drag.from ? drag.room[drag.from]! : 0) - drag.tops[drag.from]!
}

// ---------------------------------------------------------------------------------------------------------------------
// Sliding into a new order that came from anywhere but a drag.

// The layout spring as CSS, worked out once on first use (it asks the browser whether it knows `linear()`).
let layoutCurve: ReturnType<typeof springCss> | undefined
const FADE_IN_MS = 220

type SlideProps = {
  // Every row's id in the order shown. A change in the order of the ids it keeps is what slides the rows.
  order: readonly string[]
  // The list: its rows are the elements marked `data-reorder-row` or `data-reorder-fixed` (as useReorderRows reads).
  list: RefObject<HTMLElement | null>
  reduce: boolean
  children: ReactNode
}
type Tops = Map<HTMLElement, number> | null

/**
 * Wrap a list whose order can change under the user (the core sends spaces' new order after ⌥↑ / ⌥↓, another window
 * moves one): when it does, each row slides from where it was to its new place on SPRING.layout instead of jumping.
 * A row nested in another marked row (a group's spaces) slides only by what it moved within it. Rows mid-drag or
 * settling from a drop are left to useReorderRows; under reduced motion nothing slides.
 *
 * A class, for getSnapshotBeforeUpdate: the rows' old places can only be read in the commit, just before React moves
 * them, and their new ones just after, before the frame is painted. No event or ref callback runs at both moments,
 * and an effect would run after the paint, when the jump has already shown. It animates with the Web Animations API
 * (`translate`, added to whatever the drag sets), so no row's `style` is touched.
 */
export class ReorderSlide extends Component<SlideProps> {
  // The slides running on each row, stopped when the next order lands so it's measured from where they got to.
  private running = new WeakMap<HTMLElement, Animation[]>()

  private rows(): HTMLElement[] {
    const list = this.props.list.current
    return list ? [...list.querySelectorAll<HTMLElement>('[data-reorder-row],[data-reorder-fixed]')] : []
  }

  override getSnapshotBeforeUpdate(prev: SlideProps): Tops {
    const list = this.props.list.current
    if (this.props.reduce || !list || typeof list.animate !== 'function' || !reordered(prev.order, this.props.order)) return null
    return new Map(this.rows().map((el) => [el, el.getBoundingClientRect().top]))
  }

  override componentDidUpdate(_prev: SlideProps, _state: unknown, before: Tops) {
    if (!before) return
    const rows = this.rows()
    for (const el of rows) for (const a of this.running.get(el) ?? []) a.cancel()
    const moved = new Map<HTMLElement, number>()
    for (const el of rows) {
      const was = before.get(el)
      if (was !== undefined) moved.set(el, was - el.getBoundingClientRect().top)
    }
    layoutCurve ??= springCss(SPRING.layout)
    const { ms, easing } = layoutCurve
    for (const [el, dy] of moved) {
      // Inside a marked row that moved too (a space in a group): it goes with that one, so only the rest is its own.
      let outer = el.parentElement
      while (outer && outer !== this.props.list.current && !moved.has(outer)) outer = outer.parentElement
      const own = dy - (outer && moved.has(outer) ? moved.get(outer)! : 0)
      if (Math.abs(own) < 0.5 || el.hasAttribute('data-dragging') || el.hasAttribute('data-settling')) continue
      const { from, fade } = slideStart(own, REORDER_TRAVEL)
      const slides = [el.animate([{ translate: `0px ${from}px` }, { translate: '0px 0px' }], { duration: ms, easing, composite: 'add' })]
      if (fade) slides.push(el.animate([{ filter: 'opacity(0)' }, { filter: 'opacity(1)' }], { duration: FADE_IN_MS, easing }))
      this.running.set(el, slides)
    }
  }

  override render() {
    return this.props.children
  }
}

/**
 * An extension list's reorder (extension-view.tsx's List, such as Bookmarks): the shared one over its keys, dragged by
 * each row's grip. When a row lands somewhere new, send gets the keys in their new order; the list shows that order at
 * once and keeps it until the extension draws the list again.
 */
export function useReorder(keys: readonly string[], send: (order: string[]) => void) {
  const list = useRef<HTMLUListElement>(null)
  // The order the user just made, until the extension's next draw (a list with other keys) replaces it.
  const [made, setMade] = useState<{ base: string; order: string[] } | null>(null)
  const base = keys.join('\n')
  const order = made && made.base === base ? made.order : [...keys]
  const rows = useReorderRows(
    order.map((id) => ({ id })),
    (id, to) => {
      const next = moveKey(order, id, to.index)
      setMade({ base, order: next })
      send(next)
    },
    {
      scan: () => {
        const lis = [...(list.current?.children ?? [])].filter((el): el is HTMLElement => el instanceof HTMLElement && el.tagName === 'LI')
        return lis.length === order.length ? lis.map((el, i) => ({ el, id: order[i]! })) : null
      },
    },
  )
  return {
    list,
    order,
    dragging: rows.dragging,
    said: rows.said,
    grip: rows.handlers,
    onKeyDown: rows.onKeyDown,
    style: (key: string, _place?: number) => rows.style(key),
  }
}
