// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Tooltip } from 'radix-ui'
import type { ComponentProps, ReactNode } from 'react'
import { InboxSphere } from './inbox-sphere.tsx'
import { createSphere, type Sphere } from './sphere-field.ts'

vi.mock('./sphere-field.ts', async (load) => ({ ...(await load<typeof import('./sphere-field.ts')>()), createSphere: vi.fn() }))

const left = vi.fn()
const sphere = { mount: vi.fn(() => left), show: vi.fn(), label: vi.fn(), pointer: vi.fn(), at: vi.fn() } satisfies Sphere
const spaces = [
  { id: 'a', name: 'Tax return', state: 'needs' as const },
  { id: 'b', name: 'Thesis', state: 'idle' as const },
]
const onHighlight = vi.fn()
const onPick = vi.fn()
type Props = Partial<ComponentProps<typeof InboxSphere>>
const view = (props: Props = {}) => (
  <Tooltip.Provider>
    <InboxSphere spaces={spaces} size="large" onHighlight={onHighlight} onPick={onPick} {...props} />
  </Tooltip.Provider>
)
let root: Root
const draw = (what: ReactNode) => act(() => root.render(what))
/** A pointer event on the box, with the kind of pointer it came from. */
const point = (type: string, pointerType = 'mouse') =>
  act(() => void box()!.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true }), { pointerType })))
const box = () => document.querySelector<HTMLElement>('[data-inbox-sphere]')

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.mocked(createSphere).mockReturnValue(sphere)
  document.body.innerHTML = '<div></div>'
  root = createRoot(document.querySelector('div')!)
})
afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

test('with no canvas to draw on there is nothing to see, and it says so', () => {
  vi.mocked(createSphere).mockReturnValue(undefined)
  const giveUp = vi.fn()
  draw(view({ giveUp }))
  expect(box()).toBeNull()
  expect(giveUp).toHaveBeenCalledTimes(1)
})

test('it is a picture: hidden from screen readers, with no Tab stop', () => {
  draw(view({ highlighted: 'a' }))
  expect(box()!.getAttribute('aria-hidden')).toBe('true')
  expect(box()!.querySelectorAll('a, button, input, [tabindex]')).toHaveLength(0)
})

test('it hears of a change once, not of every draw, and goes with the component', () => {
  draw(view())
  expect(sphere.show).toHaveBeenCalledTimes(1)
  draw(view({ size: 'small' }))
  expect(sphere.show).toHaveBeenCalledTimes(1)
  draw(view({ highlighted: 'b' }))
  expect(sphere.show).toHaveBeenLastCalledWith(spaces, 'b', expect.anything())
  expect(sphere.mount).toHaveBeenCalledTimes(1)
  draw(null)
  expect(left).toHaveBeenCalledTimes(1)
})

test("the highlighted space's name shows, with what it's doing", () => {
  draw(view({ highlighted: 'a' }))
  expect(box()!.textContent).toBe('Tax returnneeds you')
  draw(view({ highlighted: 'b' }))
  expect(box()!.textContent).toBe('Thesis')
  draw(view({ highlighted: 'gone' }))
  expect(box()!.textContent).toBe('')
})

test('pointing at a dot highlights its space, leaving clears it, and a click picks it', () => {
  sphere.at.mockReturnValue('a')
  draw(view())
  point('pointermove')
  expect(onHighlight).toHaveBeenCalledExactlyOnceWith('a')
  draw(view({ highlighted: 'a' }))
  point('pointermove')
  expect(onHighlight).toHaveBeenCalledTimes(1)
  // React hears a leave as the browser's pointerout.
  point('pointerout')
  expect(onHighlight).toHaveBeenLastCalledWith(undefined)
  expect(sphere.pointer.mock.calls.flat()).toEqual([true, true, false])
  point('click')
  expect(onPick).toHaveBeenCalledExactlyOnceWith('a')
})

test('a click on none picks none, and a finger only taps', () => {
  sphere.at.mockReturnValue(undefined)
  draw(view())
  point('click')
  expect(onPick).not.toHaveBeenCalled()
  sphere.at.mockReturnValue('a')
  point('pointermove', 'touch')
  expect(onHighlight).not.toHaveBeenCalled()
  expect(sphere.pointer).not.toHaveBeenCalled()
})

test('at the edge of its reach, a click picks the dot that is named; a finger has none named', () => {
  sphere.at.mockReturnValue(undefined)
  draw(view({ highlighted: 'a' }))
  point('click', 'touch')
  expect(onPick).not.toHaveBeenCalled()
  point('click')
  expect(onPick).toHaveBeenCalledExactlyOnceWith('a')
})
