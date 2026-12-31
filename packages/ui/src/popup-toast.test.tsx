// @vitest-environment jsdom
// A toast over an open popup: its button can be pressed (a theme's Undo over the Marketplace), and pressing it doesn't
// close the popup; a press anywhere else outside still does.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Toasts, type ToastItem } from './controls.tsx'
import { PopupFrame } from './extension-popups.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement

beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

// A mouse press: the popup decides it was outside on the click, a moment after it (the timers run here).
const press = (el: Element) => {
  act(() => {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }))
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
  })
  act(() => vi.runOnlyPendingTimers())
}

test("a toast's button works over an open popup and doesn't close it", () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let closed = 0
  const undo = vi.fn()
  const toasts: ToastItem[] = [{ id: 1, message: 'Nord is in use', kind: 'info', action: { label: 'Undo', run: undo } }]
  act(() =>
    root.render(
      <LazyMotion features={domAnimation}>
        <MotionConfig reducedMotion="always">
          <Tooltip.Provider>
            <div data-testid="outside">The chat</div>
            <PopupFrame id="marketplace" title="Marketplace" onClose={() => closed++}>
              <p>Themes</p>
            </PopupFrame>
            <Toasts toasts={toasts} dismiss={() => {}} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  const region = document.querySelector('[aria-label="Notifications"]')!
  const undoButton = [...region.querySelectorAll('button')].find((b) => b.textContent === 'Undo')!
  const outside = document.querySelector('[data-testid="outside"]')!
  // The popup starts listening for outside presses a moment after it opens.
  act(() => vi.runOnlyPendingTimers())
  press(undoButton)
  expect(undo).toHaveBeenCalledOnce()
  expect(closed).toBe(0)
  // Anywhere else outside still closes it.
  press(outside)
  expect(closed).toBe(1)
  // The popup's modal layer turns pointer events off on the body; the toasts turn them back on for themselves.
  expect(region.className.split(' ')).toContain('pointer-events-auto')
  // On the page's top level beside the popup, not inside the app's isolated layer, where it was drawn under the popup.
  expect(region.parentElement).toBe(document.body)
  expect(container.contains(region)).toBe(false)
})

// With Reduce Motion a toast goes at once, before the popup decides whether the press was outside it.
test("a toast's button doesn't close the popup when the toast is gone right after the press", () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let closed = 0
  const toasts: ToastItem[] = [{ id: 1, message: 'Nord is in use', kind: 'info', action: { label: 'Undo', run: () => {} } }]
  act(() =>
    root.render(
      <LazyMotion features={domAnimation}>
        <Tooltip.Provider>
          <PopupFrame id="marketplace" title="Marketplace" onClose={() => closed++}>
            <p>Themes</p>
          </PopupFrame>
          <Toasts toasts={toasts} dismiss={() => {}} />
        </Tooltip.Provider>
      </LazyMotion>,
    ),
  )
  act(() => vi.runOnlyPendingTimers())
  const stack = document.querySelector('[aria-label="Notifications"]')!
  const undo = [...stack.querySelectorAll('button')].find((b) => b.textContent === 'Undo')!
  // Off the page between the click and the popup's answer to it, as its row leaves the stack.
  undo.addEventListener('click', () => stack.firstElementChild!.remove())
  press(undo)
  expect(undo.isConnected).toBe(false)
  expect(closed).toBe(0)
})

// Over a popup a toast is still heard and reached by keyboard: Tab past the popup's last control goes on to it, its
// focus stays put (the popup's trap doesn't pull it back), Tab off it comes back in, and Esc goes back without closing.
test('a toast over a popup is announced and reached by Tab, and Esc in it goes back without closing the popup', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let closed = 0
  const toasts: ToastItem[] = [{ id: 1, message: 'Nord is in use', kind: 'info', action: { label: 'Undo', run: () => {} } }]
  act(() =>
    root.render(
      <LazyMotion features={domAnimation}>
        <MotionConfig reducedMotion="always">
          <Tooltip.Provider>
            <PopupFrame id="marketplace" title="Marketplace" onClose={() => closed++}>
              <button type="button">First</button>
              <button type="button">Last</button>
            </PopupFrame>
            <Toasts toasts={toasts} dismiss={() => {}} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  act(() => vi.runOnlyPendingTimers())
  const region = document.querySelector<HTMLElement>('[aria-label="Notifications"]')!
  // Heard: neither the region nor anything around it is hidden from screen readers or made inert by the popup.
  for (let el: HTMLElement | null = region; el; el = el.parentElement) {
    expect(el.getAttribute('aria-hidden')).not.toBe('true')
    expect(el.hasAttribute('inert')).toBe(false)
  }
  expect(region.getAttribute('aria-live')).toBe('polite')
  const button = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === name || b.getAttribute('aria-label') === name)!
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  // The popup's own first and last stops: its header's Maximise, and its resize handle after the content.
  const stops = [...dialog.querySelectorAll<HTMLElement>('button, [tabindex]:not([tabindex="-1"])')]
  const [first, last] = [stops[0], stops.at(-1)!]
  const tab = (shift = false) => act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: shift, bubbles: true, cancelable: true })))
  act(() => last.focus())
  tab()
  expect(document.activeElement).toBe(button(region, 'Undo'))
  // The popup's focus trap leaves it there.
  act(() => vi.runOnlyPendingTimers())
  expect(document.activeElement).toBe(button(region, 'Undo'))
  act(() => button(region, 'Dismiss').focus())
  expect(document.activeElement).toBe(button(region, 'Dismiss'))
  // Tab off the toasts' last control comes back to the popup's first; Shift+Tab before it goes to the toasts' last.
  tab()
  expect(document.activeElement).toBe(first)
  tab(true)
  expect(document.activeElement).toBe(button(region, 'Dismiss'))
  // Esc there goes back to where the user came from (the popup's first stop), and the popup stays open.
  act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  act(() => vi.runOnlyPendingTimers())
  expect(document.activeElement).toBe(first)
  expect(closed).toBe(0)
})
