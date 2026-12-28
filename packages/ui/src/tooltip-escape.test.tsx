// @vitest-environment jsdom
// Esc with a tooltip showing closes the popup under it too, as it would with none.
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Dialog, DropdownMenu, Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Hint } from './controls.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function Popup({ closed }: { closed: () => void }) {
  const [open, setOpen] = useState(true)
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) closed()
      }}
    >
      <Dialog.Portal>
        <Dialog.Content aria-describedby={undefined}>
          <Dialog.Title>Marketplace</Dialog.Title>
          <input aria-label="Search" />
          <Hint text="Check the catalog again">
            <button>Refresh</button>
          </Hint>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

const key = (target: Element, k: string) => act(() => void target.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true, cancelable: true })))

test('Esc on a button whose tooltip shows on keyboard focus closes the tooltip and the popup', async () => {
  const closed = vi.fn()
  await act(async () =>
    root.render(
      <LazyMotion features={domAnimation}>
        <MotionConfig reducedMotion="always">
          <Tooltip.Provider delayDuration={0}>
            <Popup closed={closed} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  const refresh = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Refresh')!
  // Tab to it, as the keyboard does: its tooltip shows on focus.
  key(document.body, 'Tab')
  act(() => refresh.focus())
  await vi.waitFor(() => expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Check the catalog again'))

  key(refresh, 'Escape')
  await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1))
  expect(document.querySelector('[role="tooltip"]')).toBeNull()
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

test('Esc with no tooltip showing closes the popup once', async () => {
  const closed = vi.fn()
  await act(async () =>
    root.render(
      <Tooltip.Provider delayDuration={0}>
        <Popup closed={closed} />
      </Tooltip.Provider>,
    ),
  )
  const search = document.querySelector('input')!
  act(() => search.focus())
  key(search, 'Escape')
  expect(closed).toHaveBeenCalledTimes(1)
})

test('a tooltip that left the page with its button does not hold back the next Esc', async () => {
  const closed = vi.fn()
  const page = (button: boolean, popup: boolean) => (
    <LazyMotion features={domAnimation}>
      <Tooltip.Provider delayDuration={0}>
        {button && (
          <Hint text="Stop this subagent">
            <button>Stop</button>
          </Hint>
        )}
        {popup && <Popup closed={closed} />}
      </Tooltip.Provider>
    </LazyMotion>
  )
  await act(async () => root.render(page(true, false)))
  const stop = host.querySelector('button')!
  await act(async () => void stop.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })))
  await vi.waitFor(() => expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Stop this subagent'))
  // The button goes by itself, with no click or key, and then a popup opens.
  await act(async () => root.render(page(false, false)))
  await act(async () => root.render(page(false, true)))
  key(document.querySelector('input')!, 'Escape')
  // At once, not on the next frame.
  expect(closed).toHaveBeenCalledTimes(1)
})

// A tooltip that opens over an open menu (a reply's ⋯ under the message box's + menu, on a phone) must not take the tap
// meant for a row: neither its own box, which Radix gives pointer events over a modal menu, nor the one it's placed with.
test('a tooltip over an open menu takes no tap', async () => {
  const page = (hovered: boolean) => (
    <LazyMotion features={domAnimation}>
      <Tooltip.Provider>
        <DropdownMenu.Root open>
          <DropdownMenu.Trigger>Add</DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content>
              <DropdownMenu.Item>Plan first</DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        <Hint text="More" open={hovered}>
          <button>Dots</button>
        </Hint>
      </Tooltip.Provider>
    </LazyMotion>
  )
  await act(async () => root.render(page(false)))
  expect(document.body.style.pointerEvents).toBe('none')
  await act(async () => root.render(page(true)))
  await vi.waitFor(() => expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('More'))
  const wrapper = document.querySelector('[role="tooltip"]')!.closest<HTMLElement>('[data-radix-popper-content-wrapper]')!
  expect(wrapper.style.pointerEvents).toBe('none')
  expect((wrapper.firstElementChild as HTMLElement).style.pointerEvents).toBe('none')
})
