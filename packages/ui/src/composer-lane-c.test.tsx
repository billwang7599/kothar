// @vitest-environment jsdom
// Smaller fixes from the 0.6 chat audit's composer lane: identical toasts merge, the image viewer fits the window and
// zooms from its thumbnail, and the box's words say the same thing in a report wake as in a normal turn.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ReactNode } from 'react'
import { fitSize, ImageLightbox, MAX_UPSCALE } from './chat-image.tsx'
import { briefPlaceholder, composerWords } from './chat/composer.tsx'
import { JUMP_LANE_PX, Toasts } from './controls.tsx'
import { initialState, reduce } from './state.ts'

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
})

const draw = (node: ReactNode) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>{node}</Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )

test('the same toast twice shows once, counted; a different one still stacks', () => {
  const refused = { message: "Always ask can't run here: there's no sandbox." }
  let state = reduce(initialState, { type: 'toast', toast: refused })
  state = reduce(state, { type: 'toast', toast: refused })
  expect(state.toasts).toHaveLength(1)
  expect(state.toasts[0]!.count).toBe(2)
  state = reduce(state, { type: 'toast', toast: { message: 'Something else' } })
  expect(state.toasts).toHaveLength(2)
  // Same words in another tone are another toast.
  state = reduce(state, { type: 'toast', toast: { ...refused, kind: 'info' } })
  expect(state.toasts).toHaveLength(3)
  draw(<Toasts toasts={state.toasts} dismiss={() => {}} />)
  expect(container.querySelector('[data-toast-count]')!.textContent).toBe('×2')
})

test('a picture opens scaled to fit the window, keeping its shape, and never past MAX_UPSCALE', () => {
  const view = { width: 1280, height: 800 }
  const fitted = fitSize({ width: 320, height: 200 }, view)
  // Limited by height: 800 less the edges and the header.
  expect(fitted.height).toBe(800 - 32 - 41)
  expect(fitted.width / fitted.height).toBeCloseTo(320 / 200, 2)
  expect(fitSize({ width: 4000, height: 1000 }, view).width).toBe(1280 - 32)
  expect(fitSize({ width: 20, height: 20 }, view)).toEqual({ width: 20 * MAX_UPSCALE, height: 20 * MAX_UPSCALE })
})

test('the viewer opened from a thumbnail draws the picture at its fitted size', () => {
  Object.assign(window, { innerWidth: 1280, innerHeight: 800 })
  draw(
    <ImageLightbox
      open
      onOpenChange={() => {}}
      url="data:image/png;base64,"
      title="chart"
      from={{ rect: { left: 40, top: 300, width: 320, height: 200 }, natural: { width: 320, height: 200 } }}
    />,
  )
  const img = document.querySelector<HTMLImageElement>('[data-image-lightbox] img')!
  expect(img.style.height).toBe(`${800 - 32 - 41}px`)
  expect(parseFloat(img.style.width)).toBeGreaterThan(320 * 3)
})

test('a turn that can steer and one that can only send after it (as in a report wake) read as one sentence', () => {
  const steering = composerWords({ status: 'running', steers: true, questionWaits: false }, true)
  const after = composerWords({ status: 'running', steers: false, questionWaits: false }, true)
  expect(steering.placeholder).toBe('Working… Enter steers it in at the next step')
  expect(after.placeholder).toBe('Working… Enter sends it after this turn')
  // Each placeholder uses its own hint's verb, so the box and Send's hint never disagree.
  expect(after.hint.startsWith('Sends it after this turn')).toBe(true)
  expect(steering.hint.startsWith('Steers it in')).toBe(true)
  expect(briefPlaceholder(after.placeholder)).toBe('Working… Enter sends it')
})

test("toasts sit above the chat's ↓ button and whatever waits above the box, never over them", () => {
  // jsdom lays nothing out: a chat's bottom block (a wait bar over the composer) at fixed places, as a window would.
  const below = document.body.appendChild(document.createElement('div'))
  below.setAttribute('data-toasts-above', '')
  const composer = below.appendChild(document.createElement('div'))
  composer.setAttribute('data-composer', '')
  const rect = (top: number, right: number, width: number) => () => ({ top, right, width, bottom: top + 100, left: right - width, height: 100, x: 0, y: 0, toJSON() {} }) as DOMRect
  below.getBoundingClientRect = rect(560, 1180, 1100)
  composer.getBoundingClientRect = rect(640, 1100, 760)
  Object.assign(window, { innerWidth: 1280, innerHeight: 800 })
  const before = globalThis.ResizeObserver
  Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } })
  try {
    draw(<Toasts toasts={[{ id: 1, message: 'Memory: summaries paused', count: 1 }]} dismiss={() => {}} />)
    const stack = container.querySelector<HTMLElement>('[aria-label="Notifications"]')!
    // Clear of the whole bottom block (its top is 800 − 560 = 240 px up) and the ↓ button's lane above it.
    expect(parseFloat(stack.style.bottom)).toBeGreaterThanOrEqual(240 + JUMP_LANE_PX)
    // Still ending at the composer's right edge.
    expect(stack.style.right).toBe('180px')
  } finally {
    Object.assign(globalThis, { ResizeObserver: before })
    below.remove()
  }
})
