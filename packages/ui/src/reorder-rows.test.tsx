// @vitest-environment jsdom
// The one shared reorder (reorder.ts useReorderRows), on a bare list: its arithmetic, drag, Escape, ⌥↑ / ⌥↓, the
// menu's steps, what a screen reader hears, groups with headers between them, a list whose order comes back later, and
// reduced motion.
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MotionConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { moveKey, rooms, shift, target, useReorderRows, type ReorderItem, type ReorderTo } from './reorder.ts'
import { dragOnto, pointer, stackRows } from './reorder-test-rows.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

describe('the arithmetic', () => {
  test('a row’s room runs to the next row’s top; the last one’s is its height and the gap before it', () => {
    expect(rooms([0, 30, 60], [28, 28, 28])).toEqual([30, 30, 30])
    expect(rooms([0, 30, 90], [28, 58, 28])).toEqual([30, 60, 30])
    expect(rooms([0], [28])).toEqual([28])
  })

  test('landing further down moves a row’s place by the rooms it passed, and back up by theirs', () => {
    const room = [30, 60, 30]
    expect(shift(room, 0, 2)).toBe(90)
    expect(shift(room, 2, 0)).toBe(-90)
    expect(shift(room, 1, 1)).toBe(0)
  })

  test('where a stop lands: in the group of what’s just above it, or first under a header', () => {
    const stops = [{ fixed: 'pinned' }, { id: 'a', group: 'pinned' }, { fixed: '' }, { id: 'b', group: '' }, { id: 'c', group: '' }]
    expect(target(stops, 4, 1)).toEqual({ group: 'pinned', index: 0 })
    expect(target(stops, 4, 2)).toEqual({ group: 'pinned', index: 1 })
    expect(target(stops, 4, 3)).toEqual({ group: '', index: 0 })
    expect(target(stops, 1, 3)).toEqual({ group: '', index: 1 })
  })
})

// A list on the shared reorder: its order is local, or (late) comes back later, as the core's does for spaces.
type Moves = { id: string; to: ReorderTo; how: string }[]
function List(props: { start: ReorderItem[]; moves: Moves; late?: boolean; lanes?: boolean }) {
  const [items, setItems] = useState(props.start)
  const mover = useReorderRows(
    items,
    (id, to, how) => {
      props.moves.push({ id, to, how })
      const next = () =>
        setItems((was) => {
          const item = { ...was.find((i) => i.id === id)!, group: to.group }
          const rest = was.filter((i) => i.id !== id)
          const group = rest.filter((i) => (i.group ?? '') === to.group)
          const at = to.index < group.length ? rest.indexOf(group[to.index]!) : group.length ? rest.indexOf(group.at(-1)!) + 1 : rest.length
          return [...rest.slice(0, at), item, ...rest.slice(at)]
        })
      if (props.late) setTimeout(next, 100)
      else next()
    },
    props.lanes ? { lanes: () => ['x', 'y'] } : {},
  )
  const groups = [...new Set(props.start.map((i) => i.group ?? ''))]
  return (
    <ul data-reorder>
      {groups.map((g) => (
        <li key={g}>
          {props.lanes && (
            <h3 data-reorder-fixed={g} style={mover.fixed(g)}>
              {g}
            </h3>
          )}
          {items
            .filter((i) => (i.group ?? '') === g)
            .map((i) => (
              <button key={i.id} type="button" data-reorder-row={i.id} {...mover.row(i.id)} {...mover.handlers(i.id)} onKeyDown={mover.onKeyDown(i.id)}>
                {i.label}
              </button>
            ))}
        </li>
      ))}
      <li role="status" data-said>
        {mover.said}
      </li>
    </ul>
  )
}

let root: Root
let host: HTMLDivElement
let moves: Moves

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  moves = []
  stackRows()
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const ABC: ReorderItem[] = [
  { id: 'a', label: 'Alpha' },
  { id: 'b', label: 'Beta' },
  { id: 'c', label: 'Gamma' },
]
const render = (props: Partial<Parameters<typeof List>[0]> = {}, reduce = false) =>
  act(() =>
    root.render(
      <MotionConfig reducedMotion={reduce ? 'always' : 'never'}>
        <List start={ABC} moves={moves} {...props} />
      </MotionConfig>,
    ),
  )
const row = (id: string) => host.querySelector<HTMLElement>(`[data-reorder-row="${id}"]`)!
const order = () => [...host.querySelectorAll<HTMLElement>('[data-reorder-row]')].map((el) => el.dataset.reorderRow)
const said = () => host.querySelector('[data-said]')!.textContent
const dy = (el: HTMLElement) => parseFloat(el.style.translate.split(' ')[1] ?? '0')
const key = (el: HTMLElement, k: string) =>
  act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, altKey: true, bubbles: true, cancelable: true })))

test('a drag lifts the row, slides the ones it passes, lands it, swallows the release’s click, and says where it went', () => {
  render()
  const click = vi.fn()
  row('a').addEventListener('click', click)
  const drop = dragOnto(row('a'), row('c'), 'after')
  expect(row('a').hasAttribute('data-dragging')).toBe(true)
  expect(row('a').style.scale).toBe('1.02')
  expect(row('a').style.boxShadow).toBe('var(--shadow-floating)')
  expect(dy(row('b'))).toBe(-30)
  expect(dy(row('c'))).toBe(-30)
  drop()
  act(() => row('a').click())
  expect(click).not.toHaveBeenCalled()
  expect(moves).toEqual([{ id: 'a', to: { group: '', index: 2 }, how: 'drag' }])
  expect(order()).toEqual(['b', 'c', 'a'])
  expect(said()).toBe('Alpha moved, 3 of 3')
  // It settles home from where it was let go.
  expect(row('a').hasAttribute('data-settling')).toBe(true)
  expect(row('a').style.animation).toContain('reorder-settle')
})

test('a press that doesn’t travel is a click, and Escape mid-drag puts the row back', () => {
  render()
  pointer(row('b'), 'pointerdown', 44)
  pointer(row('b'), 'pointermove', 46)
  expect(row('b').hasAttribute('data-dragging')).toBe(false)
  pointer(row('b'), 'pointerup', 46)
  dragOnto(row('b'), row('a'), 'before')
  act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(row('b').hasAttribute('data-dragging')).toBe(false)
  pointer(row('b'), 'pointerup', 0)
  expect(moves).toEqual([])
  expect(order()).toEqual(['a', 'b', 'c'])
})

test('⌥↑ / ⌥↓ move the focused row one place and keep focus on it; at an end it says so', () => {
  render()
  row('b').focus()
  key(row('b'), 'ArrowUp')
  expect(order()).toEqual(['b', 'a', 'c'])
  expect(document.activeElement).toBe(row('b'))
  expect(said()).toBe('Beta moved, 1 of 3')
  key(row('b'), 'ArrowUp')
  expect(said()).toBe('Beta is already first')
  expect(moves.map((m) => m.how)).toEqual(['key'])
})

test('groups: a row crosses a header into the next group, and the header slides with the rows', () => {
  render({
    lanes: true,
    start: [
      { id: 'a', label: 'Alpha', group: 'x' },
      { id: 'b', label: 'Beta', group: 'y' },
      { id: 'c', label: 'Gamma', group: 'y' },
    ],
  })
  const header = host.querySelector<HTMLElement>('[data-reorder-fixed="y"]')!
  const drop = dragOnto(row('a'), row('b'), 'after')
  expect(dy(header)).toBe(-30)
  drop()
  expect(moves).toEqual([{ id: 'a', to: { group: 'y', index: 1 }, how: 'drag' }])
  expect(said()).toBe('Alpha moved, 2 of 3')
})

test('a list whose order comes back later holds the drop in place until it does', () => {
  vi.useFakeTimers()
  render({ late: true })
  dragOnto(row('a'), row('c'), 'after')()
  // Still drawn where it was let go, and the others still out of its way.
  expect(row('a').hasAttribute('data-dragging')).toBe(true)
  expect(dy(row('b'))).toBe(-30)
  act(() => vi.advanceTimersByTime(100))
  expect(order()).toEqual(['b', 'c', 'a'])
  expect(row('a').hasAttribute('data-dragging')).toBe(false)
  expect(row('a').hasAttribute('data-settling')).toBe(true)
})

test('a drop whose order hasn’t come back leaves no timer behind once the list is gone', () => {
  // Its give-up timer outliving the list fired into a torn-down page ("window is not defined") after the test ended.
  vi.useFakeTimers()
  render({ late: true })
  dragOnto(row('a'), row('c'), 'after')()
  expect(vi.getTimerCount()).toBeGreaterThan(0)
  act(() => root.unmount())
  root = createRoot(host)
  // The list's own late reply (100 ms) is this test's; the hold's 1 s timer must be gone with the list.
  act(() => vi.advanceTimersByTime(100))
  expect(vi.getTimerCount()).toBe(0)
})

test('a list that goes mid-drag stops listening for Escape', () => {
  render()
  const removed = vi.spyOn(window, 'removeEventListener')
  dragOnto(row('a'), row('c'), 'after')
  expect(row('a').hasAttribute('data-dragging')).toBe(true)
  act(() => root.unmount())
  root = createRoot(host)
  expect(removed.mock.calls.some(([type, _fn, capture]) => type === 'keydown' && capture === true)).toBe(true)
})

test('reduced motion: no lift and no slide transition, but the row still follows the pointer', () => {
  render({}, true)
  dragOnto(row('a'), row('b'), 'after')
  expect(row('a').style.scale).toBe('')
  expect(dy(row('a'))).toBe(31)
  expect(row('b').style.transition).toBe('')
})

test('moveKey clamps past either end', () => {
  expect(moveKey(['a', 'b'], 'a', 9)).toEqual(['b', 'a'])
})
