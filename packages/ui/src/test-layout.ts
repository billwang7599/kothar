import { act } from 'react'
import { vi } from 'vitest'

/**
 * A ResizeObserver for jsdom, which lays nothing out. It reports as a browser's does: once for a target when it's first
 * observed, then again only when the target's size has changed. A browser checks after each layout; a test awaits the
 * returned layout() where one would happen (after a render, or after changing the sizes it mocks). It first lets
 * pending microtasks run, as a browser does before it lays out, so MutationObserver callbacks have been delivered.
 *
 * size names what counts as a change (by default the element's mocked heights and widths); rect is the contentRect an
 * entry carries.
 */
export function stubResizeObserver({
  size = (el: Element) => [(el as HTMLElement).offsetHeight, el.scrollHeight, el.clientHeight, el.clientWidth].join(),
  rect = (el: Element) => ({ width: el.clientWidth, height: el.clientHeight }),
}: { size?: (el: Element) => string; rect?: (el: Element) => Partial<DOMRectReadOnly> } = {}) {
  type Watch = { callback: ResizeObserverCallback; seen: Map<Element, string | undefined>; observer: ResizeObserver }
  const watches = new Set<Watch>()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      watch: Watch
      constructor(callback: ResizeObserverCallback) {
        this.watch = { callback, seen: new Map(), observer: this as unknown as ResizeObserver }
        watches.add(this.watch)
      }
      observe(target: Element) {
        if (!this.watch.seen.has(target)) this.watch.seen.set(target, undefined)
      }
      unobserve(target: Element) {
        this.watch.seen.delete(target)
      }
      disconnect() {
        watches.delete(this.watch)
      }
    },
  )
  return async function layout() {
    await act(async () => {})
    act(() => {
      for (const watch of [...watches]) {
        const changed = [...watch.seen].filter(([target, last]) => size(target) !== last).map(([target]) => target)
        if (!changed.length) continue
        for (const target of changed) watch.seen.set(target, size(target))
        watch.callback(changed.map((target) => ({ target, contentRect: rect(target) })) as unknown as ResizeObserverEntry[], watch.observer)
      }
    })
  }
}
