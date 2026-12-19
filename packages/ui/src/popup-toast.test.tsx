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
