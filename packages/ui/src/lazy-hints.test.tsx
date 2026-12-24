// @vitest-environment jsdom
// Tooltips and a row's ⋯ list mount their popup parts only when first shown: every chat row carries two or three icon
// buttons, and closed ones used to render a portal and two Presence trees each. What the user sees stays the same:
// the first tooltip waits ~600 ms, a neighbour's opens at once, keyboard focus shows one, and the trigger itself never
// remounts, so focus, refs and its own state survive the first hover.
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

// How often the tooltip's and the list's portals render, counted by wrapping the real parts.
const drawn = { tooltipPortal: 0, popoverPortal: 0 }
const tally = (part: keyof typeof drawn) => void drawn[part]++
vi.mock('radix-ui', async (load) => {
  const real = await load<typeof import('radix-ui')>()
  const TooltipPortal = (p: Parameters<typeof real.Tooltip.Portal>[0]) => (tally('tooltipPortal'), <real.Tooltip.Portal {...p} />)
  const PopoverPortal = (p: Parameters<typeof real.Popover.Portal>[0]) => (tally('popoverPortal'), <real.Popover.Portal {...p} />)
  return { ...real, Tooltip: { ...real.Tooltip, Portal: TooltipPortal }, Popover: { ...real.Popover, Portal: PopoverPortal } }
})

const { Hint } = await import('./controls.tsx')
const { MoreMenu } = await import('./menu.tsx')

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  drawn.tooltipPortal = 0
  drawn.popoverPortal = 0
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const draw = (node: React.ReactNode) =>
  act(async () =>
    root.render(
      <LazyMotion features={domAnimation}>
        <MotionConfig reducedMotion="always">
          <Tooltip.Provider delayDuration={600}>{node}</Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )

const shownText = () => document.querySelector('[data-radix-popper-content-wrapper]')?.textContent ?? ''
const button = (name: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!
const move = (el: Element) => act(() => void el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })))
const leave = (el: Element) => act(() => void el.dispatchEvent(new PointerEvent('pointerleave', { bubbles: false, pointerType: 'mouse' })))
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms))

let mounts = 0
// A trigger with state of its own: a remount would reset its count and run its first render again.
function Counter({ label, ...props }: { label: string } & React.ComponentProps<'button'>) {
  const [count, setCount] = useState(0)
  const [id] = useState(() => ++mounts)
  return (
    <button {...props} aria-label={label} data-mount={id} onClick={() => setCount(count + 1)}>
      {count}
    </button>
  )
}

const row = (
  <>
    <Hint text="Copy">
      <Counter label="copy" />
    </Hint>
    <Hint text="Edit">
      <Counter label="edit" />
    </Hint>
  </>
)

test('closed tooltips render no portal; the first hover mounts it and it stays', async () => {
  await draw(row)
  expect(drawn.tooltipPortal).toBe(0)
  expect(document.querySelector('[data-radix-popper-content-wrapper]')).toBeNull()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await move(button('copy'))
  await wait(600)
  expect(shownText()).toContain('Copy')
  expect(drawn.tooltipPortal).toBeGreaterThan(0)
})

test('the first tooltip waits 600 ms, a neighbour then opens at once', async () => {
  await draw(row)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await move(button('copy'))
  await wait(599)
  expect(shownText()).toBe('')
  await wait(1)
  expect(shownText()).toContain('Copy')
  await leave(button('copy'))
  await move(button('edit'))
  expect(shownText()).toContain('Edit')
  expect(shownText()).not.toContain('Copy')
})

test('the trigger never remounts: its state, element and focus survive the first hover', async () => {
  mounts = 0
  await draw(row)
  const copy = button('copy')
  act(() => copy.click())
  act(() => copy.focus())
  expect(copy.textContent).toBe('1')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await move(copy)
  await wait(600)
  expect(shownText()).toContain('Copy')
  expect(button('copy')).toBe(copy)
  expect(copy.dataset.mount).toBe('1')
  expect(copy.textContent).toBe('1')
  expect(document.activeElement).toBe(copy)
  expect(mounts).toBe(2)
})

test('keyboard focus shows the tooltip at once, and describes the button to screen readers', async () => {
  await draw(row)
  const edit = button('edit')
  act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })))
  act(() => edit.focus())
  expect(shownText()).toContain('Edit')
  const describedBy = edit.getAttribute('aria-describedby')
  expect(describedBy).toBeTruthy()
  expect(document.getElementById(describedBy!)?.textContent).toBe('Edit')
  // Its name stays its own label, not the tooltip.
  expect(edit.getAttribute('aria-label')).toBe('edit')
  act(() => void document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab', bubbles: true })))
  act(() => void document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
  expect(shownText()).toBe('')
  expect(edit.hasAttribute('aria-describedby')).toBe(false)
})

test('a row ⋯ renders no list until opened; mouse and keyboard open it the same, on the same button', async () => {
  const run = vi.fn()
  await draw(<MoreMenu label="More for this message" items={[{ label: 'Delete', run }]} />)
  expect(drawn.popoverPortal).toBe(0)
  const more = button('More for this message')
  expect(more.getAttribute('aria-expanded')).toBe('false')
  act(() => more.click())
  expect(document.querySelector('[data-menu]')).not.toBeNull()
  expect(more.getAttribute('aria-expanded')).toBe('true')
  expect(button('More for this message')).toBe(more)
  // Esc closes it and focus goes back to the ⋯.
  act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await act(async () => void (await new Promise((resolve) => requestAnimationFrame(resolve))))
  expect(document.querySelector('[data-menu]')).toBeNull()
  // The list hands focus back on a timer of its own (Radix's focus scope), which a frame can beat: wait for it.
  await vi.waitFor(() => expect(document.activeElement).toBe(more))
  // By keyboard: Enter on the focused ⋯ opens it, with focus in the list.
  act(() => more.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  act(() => more.click())
  const list = document.querySelector('[data-menu]')
  expect(list).not.toBeNull()
  expect(list!.contains(document.activeElement)).toBe(true)
  expect(button('More for this message')).toBe(more)
})

test("a ⋯ given its entries as a function builds them only as it opens, from what's true then", async () => {
  const items = vi.fn(() => [{ label: 'Delete', run: () => {} }])
  await draw(<MoreMenu label="More for this reply" items={items} />)
  await draw(<MoreMenu label="More for this reply" items={items} />)
  expect(items).not.toHaveBeenCalled()
  act(() => button('More for this reply').click())
  expect(items).toHaveBeenCalled()
  expect(document.querySelector('[data-menu]')?.textContent).toContain('Delete')
})
