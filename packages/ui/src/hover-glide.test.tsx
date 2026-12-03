// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Hint } from './controls.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLDivElement
let animate: ReturnType<typeof vi.fn>
const realAnimate = HTMLElement.prototype.animate

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  // jsdom has no Web Animations; the glide only needs to know what it was asked to animate.
  animate = vi.fn()
  HTMLElement.prototype.animate = animate as unknown as typeof HTMLElement.prototype.animate
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  HTMLElement.prototype.animate = realAnimate
  vi.restoreAllMocks()
})

const draw = (reducedMotion: 'never' | 'always') =>
  act(async () =>
    root.render(
      <LazyMotion features={domAnimation}>
        <MotionConfig reducedMotion={reducedMotion}>
          <Tooltip.Provider delayDuration={0}>
            <Hint text="New space">
              <button data-a>A</button>
            </Hint>
            <Hint text="Settings">
              <button data-b>B</button>
            </Hint>
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )

const wait = (ms: number) => act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))))
const button = (name: 'a' | 'b') => host.querySelector<HTMLButtonElement>(`[data-${name}]`)!
const hover = (name: 'a' | 'b') =>
  act(async () => void button(name).dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })))
// React builds pointerleave from pointerout, so leaving A for B is one pointerout with B as where it went.
const leave = (from: 'a' | 'b', to: Element = document.body) =>
  act(async () => void button(from).dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: to })))
const bubbles = () =>
  [...document.querySelectorAll<HTMLElement>('[data-radix-popper-content-wrapper] > *')].map((el) => ({
    text: el.textContent,
    glide: el.hasAttribute('data-glide'),
  }))
const ghosts = () => [...document.querySelectorAll<HTMLElement>('[data-hint-ghost]')]
const glideCalls = () => animate.mock.calls.filter(([frames]) => String(frames[0]?.transform).startsWith('translate'))

test('moving to the next trigger swaps the tooltip without closing it, gliding from the old one', async () => {
  await draw('never')
  await hover('a')
  await wait(30)
  expect(bubbles()).toEqual([{ text: 'New space', glide: false }])

  await leave('a', button('b'))
  // Crossing the gap: the old one's ghost holds its place.
  expect(ghosts().map((g) => g.textContent)).toEqual(['New space'])
  await hover('b')
  await wait(30)
  // The new one glides out of it, and the ghost goes at once, so the two never show together.
  expect(bubbles()).toEqual([{ text: 'Settings', glide: true }])
  expect(ghosts()).toEqual([])
  expect(glideCalls()).toHaveLength(1)
})

test('a third tooltip in a row still opens at once, after a gap between triggers', async () => {
  await draw('never')
  await hover('a')
  await wait(30)
  await leave('a', button('b'))
  await hover('b')
  await wait(30)
  await leave('b')
  await wait(20)
  await hover('a')
  await wait(30)
  expect(bubbles()).toEqual([{ text: 'New space', glide: true }])
})

test('a tooltip left for empty space stays a moment, then fades', async () => {
  await draw('never')
  await hover('a')
  await wait(30)
  await leave('a')
  await wait(30)
  expect(bubbles()).toEqual([])
  const ghost = ghosts()[0]!
  // A copy for the eye only: screen readers never hear it as a second tooltip.
  expect(ghost.textContent).toBe('New space')
  expect(ghost.getAttribute('aria-hidden')).toBe('true')
  expect(ghost.querySelector('[role], [id]') ?? ghost.getAttribute('role')).toBeNull()
  await wait(300)
  expect(ghosts()).toEqual([])
})

test('a click closes the tooltip at once, with no ghost', async () => {
  await draw('never')
  await hover('a')
  await wait(30)
  await act(async () => {
    button('a').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }))
    button('a').click()
  })
  await wait(30)
  expect(bubbles()).toEqual([])
  expect(ghosts()).toEqual([])
})

test('reduced motion swaps tooltips at once, with no glide and no grace', async () => {
  await draw('always')
  await hover('a')
  await wait(30)
  await leave('a', button('b'))
  await hover('b')
  await wait(30)
  expect(bubbles()).toEqual([{ text: 'Settings', glide: false }])
  expect(ghosts()).toEqual([])
  expect(glideCalls()).toHaveLength(0)
})

test('a keyboard-focused trigger still shows its tooltip and is described by it', async () => {
  await draw('never')
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
    button('a').focus()
  })
  await wait(30)
  expect(bubbles().map((b) => b.text)).toEqual(['New space'])
  const described = document.getElementById(button('a').getAttribute('aria-describedby') ?? '')
  expect(described?.getAttribute('role')).toBe('tooltip')
  expect(described?.textContent).toBe('New space')
})
