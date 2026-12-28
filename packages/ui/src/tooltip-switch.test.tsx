// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Hint } from './controls.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

type Box = [x: number, y: number, width: number, height: number]
// A and B side by side, and A's tooltip below them, wide enough that the path from A towards it crosses B.
const BOXES: Record<string, Box> = { a: [0, 0, 24, 24], b: [30, 0, 24, 24], tip: [0, 30, 120, 30] }

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const id = this.closest('[data-radix-popper-content-wrapper]') ? 'tip' : (this.getAttribute('data-box') ?? '')
    const [x, y, width, height] = BOXES[id] ?? [0, 0, 0, 0]
    return DOMRect.fromRect({ x, y, width, height })
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

const pointer = (target: Element, type: string, x: number, y: number, init: PointerEventInit = {}) =>
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse', clientX: x, clientY: y, ...init }))

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 50))))

const shownText = () => document.querySelector('[data-radix-popper-content-wrapper]')?.textContent ?? ''

test('moving from one hinted control onto its neighbour shows the neighbour’s tooltip', async () => {
  await act(async () =>
    root.render(
      <LazyMotion features={domAnimation}>
        <MotionConfig reducedMotion="always">
          <Tooltip.Provider delayDuration={0}>
            <Hint text="Inbox" side="bottom" align="start">
              <button data-box="a">A</button>
            </Hint>
            <Hint text="Artifacts" side="bottom" align="start">
              <button data-box="b">B</button>
            </Hint>
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  const [a, b] = [...host.querySelectorAll('button')] as [HTMLButtonElement, HTMLButtonElement]
  await act(async () => void pointer(a, 'pointermove', 12, 12))
  await settle()
  expect(shownText()).toBe('Inbox')

  await act(async () => {
    pointer(a, 'pointerout', 24, 12, { relatedTarget: b })
    a.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse', clientX: 24, clientY: 12 }))
    pointer(b, 'pointerover', 32, 12, { relatedTarget: a })
    pointer(b, 'pointermove', 32, 12)
  })
  await settle()
  expect(shownText()).toBe('Artifacts')
})

test('a tooltip lets the pointer through to what it covers', async () => {
  await act(async () =>
    root.render(
      <LazyMotion features={domAnimation}>
        <Tooltip.Provider delayDuration={0}>
          <Hint text="Inbox" open>
            <button>A</button>
          </Hint>
        </Tooltip.Provider>
      </LazyMotion>,
    ),
  )
  const tip = document.querySelector('[data-radix-popper-content-wrapper] > *')
  expect(tip?.className).toContain('pointer-events-none')
})

test('a hint whose text comes and goes stays controlled: no warning, shut while empty, and shown again on hover', async () => {
  const said: unknown[][] = []
  for (const level of ['error', 'warn'] as const) vi.spyOn(console, level).mockImplementation((...args) => void said.push(args))
  const draw = (text: string) =>
    root.render(
      <LazyMotion features={domAnimation}>
        <MotionConfig reducedMotion="always">
          <Tooltip.Provider delayDuration={0}>
            <Hint text={text}>
              <button data-box="a">A</button>
            </Hint>
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    )
  await act(async () => draw(''))
  const a = host.querySelector('button')!
  await act(async () => void pointer(a, 'pointermove', 12, 12))
  await settle()
  expect(shownText()).toBe('')

  await act(async () => draw('Where agents edit'))
  await act(async () => {
    pointer(a, 'pointerout', 40, 40, { relatedTarget: document.body })
    pointer(a, 'pointerover', 12, 12, { relatedTarget: document.body })
    pointer(a, 'pointermove', 12, 12)
  })
  await settle()
  expect(shownText()).toBe('Where agents edit')

  // Emptied while open, it shuts, and its text coming back doesn't reopen it by itself.
  await act(async () => draw(''))
  expect(shownText()).toBe('')
  await act(async () => void pointer(a, 'pointerout', 40, 40, { relatedTarget: document.body }))
  await act(async () => draw('Back again'))
  await settle()
  expect(shownText()).toBe('')

  const flips = said.filter((call) => /controlled/i.test(call.map(String).join(' ')))
  expect(flips).toEqual([])
})

test('a tooltip wraps between words, and breaks only a path or URL too long for its box', async () => {
  const path = '/Users/someone/Library/Application-Support/a-folder-name-that-keeps-on-going/and-on/notes.md'
  await act(async () =>
    root.render(
      <LazyMotion features={domAnimation}>
        <Tooltip.Provider delayDuration={0}>
          <Hint text={path} open>
            <button>A</button>
          </Hint>
        </Tooltip.Provider>
      </LazyMotion>,
    ),
  )
  const box = document.querySelector('[data-radix-popper-content-wrapper] > *')!
  const words = [...box.querySelectorAll('div')].find((el) => el.textContent === path)!
  // The box is capped, so the words need a way to break: break-word, never anywhere or break-all, which split any word.
  expect(box.className).toContain('max-w-280')
  expect(words.className.split(' ')).toContain('wrap-break-word')
  expect(words.className).not.toMatch(/wrap-anywhere|break-all/)
})
