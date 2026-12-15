// @vitest-environment jsdom
// The first-launch particle field: it draws only while something moves, and stops entirely when the screen goes.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createField, FORM_MS } from './intro-field.ts'

let frames: Map<number, FrameRequestCallback>
let nextFrame = 0
let clock = 0

/** A 2D context that records nothing but answers what the field asks: every point is inside the K. */
const fakeContext = () =>
  new Proxy({ isPointInPath: () => true, createLinearGradient: () => ({ addColorStop() {} }) } as Record<string, unknown>, {
    get: (target, key) => (key in target ? target[key as string] : () => {}),
    set: () => true,
  }) as unknown as CanvasRenderingContext2D

beforeEach(() => {
  frames = new Map()
  clock = 0
  vi.stubGlobal('Path2D', class {})
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback)
    return nextFrame
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Runs frames up to `until` ms, 16 ms apart, while any is asked for. */
function runFrames(until: number) {
  while (frames.size && clock < until) {
    clock += 16
    const pending = [...frames.values()]
    frames.clear()
    for (const frame of pending) frame(clock)
  }
}

function setUp() {
  const canvas = document.createElement('canvas')
  vi.spyOn(canvas, 'getContext').mockReturnValue(fakeContext() as never)
  const box = document.createElement('div')
  const field = createField()
  const stopCanvas = field.canvas(canvas)!
  const release = field.mark(box)!
  return { field, stopCanvas, release }
}

test('forms the mark, then stops asking for frames once the shimmer has passed', () => {
  setUp()
  runFrames(FORM_MS)
  expect(frames.size).toBe(1)
  runFrames(4000)
  expect(frames.size).toBe(0)
})

test('a skip jumps to the formed mark: one frame, then nothing', () => {
  const { field } = setUp()
  runFrames(100)
  field.skip()
  runFrames(4000)
  expect(clock).toBeLessThan(300)
  expect(frames.size).toBe(0)
})

test('when the intro goes the dots loosen into the swirl, and the screen going stops it all', () => {
  const { release, stopCanvas } = setUp()
  runFrames(4000)
  release()
  expect(frames.size).toBe(1)
  runFrames(6000)
  expect(frames.size).toBe(1)
  stopCanvas()
  expect(frames.size).toBe(0)
})
