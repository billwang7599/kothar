// @vitest-environment jsdom
// The first-launch particle field: it draws only while something moves, plays the intro backwards on the way out, and
// then stops for good: nothing idles once the exit is over.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createField, EXIT_MS, FORM_MS, type ExitVariant, type Shape } from './intro-field.ts'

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

test('the screen going before any exit stops it all: no swirl, no frames', () => {
  const { release, stopCanvas } = setUp()
  runFrames(4000)
  release()
  stopCanvas()
  runFrames(8000)
  expect(frames.size).toBe(0)
})

const line: Shape = { kind: 'line', x1: 240, y1: 0, x2: 240, y2: 900, colour: 'rgb(0, 0, 0)' }
const card: Shape = { kind: 'outline', x: 400, y: 300, width: 200, height: 80, radius: 8, colour: 'rgb(0, 0, 0)' }

/** A formed intro, then its exit: what was called when, in ms from the key. */
function playExit(variant: ExitVariant, targets?: Shape[]) {
  const set = setUp()
  runFrames(4000)
  const start = clock
  const at: Record<'gather' | 'reveal' | 'end', number | undefined> = { gather: undefined, reveal: undefined, end: undefined }
  const played = set.field.exit({
    variant,
    words: [],
    targets: targets && (() => targets),
    gather: () => (at.gather = clock - start),
    reveal: () => (at.reveal = clock - start),
    end: () => (at.end = clock - start),
  })
  return { ...set, played, at, start }
}

test('dissolve: the K breaks into dots that drift off; the next screen comes in partway, then nothing is left running', () => {
  const { played, at } = playExit('dissolve')
  expect(played).toBe(true)
  expect(frames.size).toBe(1)
  runFrames(clock + 3000)
  expect(at.reveal).toBeGreaterThanOrEqual(EXIT_MS.dissolve.reveal)
  expect(at.end).toBeLessThanOrEqual(1200)
  expect(at.reveal!).toBeLessThan(at.end!)
  expect(frames.size).toBe(0)
})

test('lines into the app: the dots draw its hairlines, the app comes in once they have landed, then it all stops', () => {
  const { at, field } = playExit('lines', [line, card])
  expect(at.gather).toBeUndefined()
  runFrames(clock + 3000)
  expect(at.reveal).toBeGreaterThan(EXIT_MS.lines.travel[0])
  expect(at.reveal).toBeLessThanOrEqual(EXIT_MS.lines.latest + 16)
  expect(at.end).toBeLessThanOrEqual(1250)
  expect(frames.size).toBe(0)
  expect(field.running()).toBe(false)
})

test('lines into setup: it asks for the first step, then gathers on what it measured', () => {
  const { at, field } = playExit('lines')
  expect(at.gather).toBe(0)
  runFrames(clock + 48)
  expect(at.reveal).toBeUndefined()
  field.target([card])
  runFrames(clock + 3000)
  expect(at.reveal).toBeDefined()
  expect(at.end).toBeLessThanOrEqual(1250)
  expect(frames.size).toBe(0)
})

test('lines with nothing to draw dissolve instead, and still end on time', () => {
  const { at } = playExit('lines', [])
  runFrames(clock + 3000)
  expect(at.end).toBeLessThanOrEqual(1200)
  expect(frames.size).toBe(0)
  const late = playExit('lines')
  runFrames(clock + 3000)
  expect(late.at.end).toBeLessThanOrEqual(1200)
})

test('a key or click during the exit jumps to its end at once, and stops listening', () => {
  const { at } = playExit('lines', [line])
  runFrames(clock + 100)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
  expect(at.end).toBeUndefined()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }))
  expect(at.reveal).toBe(at.end)
  expect(frames.size).toBe(0)
  const before = at.end
  window.dispatchEvent(new PointerEvent('pointerdown'))
  expect(at.end).toBe(before)
})

test('the canvas going mid-exit ends it, so nothing waits on it', () => {
  const { at, stopCanvas } = playExit('dissolve')
  runFrames(clock + 100)
  stopCanvas()
  expect(at.end).toBeDefined()
  expect(frames.size).toBe(0)
})

test('reduced motion: no particle exit; the screen crossfades instead', () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }))
  const { played, at } = playExit('lines', [line])
  expect(played).toBe(false)
  expect(at.reveal).toBeUndefined()
  runFrames(clock + 2000)
  expect(frames.size).toBe(0)
})

/** A setup step: a heading's box and a card with an outline, for a hand-off to break up. */
function step() {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(100, 100, 400, 80))
  const section = document.body.appendChild(document.createElement('section'))
  const card = section.appendChild(document.createElement('button'))
  card.dataset.hairline = 'outline'
  return section
}

function playHandoff(targets: Shape[]) {
  const canvas = document.createElement('canvas')
  vi.spyOn(canvas, 'getContext').mockReturnValue(fakeContext() as never)
  const field = createField()
  const stopCanvas = field.canvas(canvas)!
  const start = clock
  const at: Record<'reveal' | 'end', number | undefined> = { reveal: undefined, end: undefined }
  const played = field.handoff({
    from: step(),
    words: [],
    targets: () => targets,
    reveal: () => (at.reveal = clock - start),
    end: () => (at.end = clock - start),
  })
  return { field, played, at, stopCanvas }
}

test('hand-off from a setup step: no K, its outlines break into dots that draw the app\'s lines, then it all stops', () => {
  const { played, at } = playHandoff([line, card])
  expect(played).toBe(true)
  runFrames(4000)
  expect(at.reveal).toBeLessThanOrEqual(EXIT_MS.lines.latest + 16)
  expect(at.end).toBeLessThanOrEqual(1250)
  expect(frames.size).toBe(0)
})

test('hand-off: a key jumps to its end; reduced motion or nothing to break up plays nothing', () => {
  const { at, field } = playHandoff([line])
  runFrames(80)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x' }))
  expect(at.reveal).toBeDefined()
  expect(at.end).toBeDefined()
  expect(field.running()).toBe(false)
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }))
  expect(playHandoff([line]).played).toBe(false)
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  const canvas = document.createElement('canvas')
  vi.spyOn(canvas, 'getContext').mockReturnValue(fakeContext() as never)
  const empty = createField()
  empty.canvas(canvas)
  const nothing = document.body.appendChild(document.createElement('section'))
  expect(empty.handoff({ from: nothing, words: [], targets: () => [line], reveal() {}, end() {} })).toBe(false)
})
