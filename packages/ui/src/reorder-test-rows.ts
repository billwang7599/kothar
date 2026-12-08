// For tests of lists on the shared reorder (reorder.ts) under jsdom, which lays nothing out: stacks the marked rows
// (`data-reorder-row`, `data-reorder-fixed`) 30 px apart, 28 px high, in the order shown, and drags them by pointer.
// A row that wraps other marked rows (a group of spaces) spans them.
import { act } from 'react'
import { vi } from 'vitest'

const MARKED = '[data-reorder-row],[data-reorder-fixed]'
const wraps = (el: Element) => !!el.querySelector(MARKED)

function box(el: HTMLElement): { top: number; height: number } {
  const all = [...document.querySelectorAll<HTMLElement>(MARKED)].filter((e) => !wraps(e))
  if (wraps(el)) {
    const inside = [...el.querySelectorAll<HTMLElement>(MARKED)].filter((e) => !wraps(e)).map((e) => all.indexOf(e))
    const first = Math.min(...inside)
    const last = Math.max(...inside)
    return { top: first * 30, height: (last - first) * 30 + 28 }
  }
  const at = all.indexOf(el)
  return at < 0 ? { top: 0, height: 0 } : { top: at * 30, height: 28 }
}

/** Lays the marked rows out (see above); undone by vi.restoreAllMocks. */
export function stackRows() {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const { top, height } = box(this.closest<HTMLElement>(MARKED) ?? this)
    return { top, height, bottom: top + height, left: 0, right: 200, width: 200, x: 0, y: top, toJSON: () => ({}) } as DOMRect
  })
}

export const pointer = (el: Element, type: string, y: number) =>
  act(() => void el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: y })))

/** The row (marked element) a pressable element belongs to. */
const rowOf = (el: Element) => el.closest<HTMLElement>('[data-reorder-row]')!

/**
 * Presses `handle` and drags its row until its middle is just past `over`'s: below it (`after`) or above it. Returns
 * the release, so a test can look mid-drag first.
 */
export function dragOnto(handle: Element, over: Element, side: 'before' | 'after') {
  const from = rowOf(handle).getBoundingClientRect()
  const to = (over.closest<HTMLElement>(MARKED) ?? (over as HTMLElement)).getBoundingClientRect()
  const start = from.top + from.height / 2
  const y = to.top + to.height / 2 + (side === 'after' ? 1 : -1)
  pointer(handle, 'pointerdown', start)
  pointer(handle, 'pointermove', start + Math.sign(y - start) * 5)
  pointer(handle, 'pointermove', y)
  return () => pointer(handle, 'pointerup', y)
}
