// @vitest-environment jsdom
// The first-launch particle field: it draws only while something moves, plays the intro backwards on the way out, and
// then stops for good: nothing idles once the exit is over.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createField, EXIT_MS, FORM_MS, resetRing, type ExitVariant, type Shape } from './intro-field.ts'
import { holdIdle, idleHeld, resetIdleGate, whenIdleFree } from './idle-gate.ts'
import { introNews, resetIntroNews } from './intro-news.ts'
import { RING } from './intro-ring.ts'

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
  resetIdleGate()
  resetIntroNews()
  resetRing()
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

/** An intro whose ring breaks up at once, unless the app isn't ready. */
function setUp(ready = true) {
  const canvas = document.createElement('canvas')
  vi.spyOn(canvas, 'getContext').mockReturnValue(fakeContext() as never)
  const box = document.createElement('div')
  const field = createField()
  const stopCanvas = field.canvas(canvas)!
  const release = field.mark(box)!
  if (ready) field.form()
  return { field, stopCanvas, release, canvas }
}

test('forms the mark, then stops asking for frames once the shimmer has passed', () => {
  setUp()
  runFrames(FORM_MS)
  expect(frames.size).toBe(1)
  runFrames(4000)
  expect(frames.size).toBe(0)
})

test('the ring stays until the app is ready, however long; then its dots form the K, and all of it stops', () => {
  const { field, canvas } = setUp(false)
  // Without the browser's own animations (jsdom), the ring draws its frames itself.
  runFrames(60_000)
  expect(frames.size).toBe(1)
  expect(canvas.dataset.introCanvas).toBeUndefined()
  field.form()
  expect(canvas.dataset.introCanvas).toBe('k')
  runFrames(clock + FORM_MS)
  expect(frames.size).toBe(1)
  runFrames(clock + 4000)
  expect(frames.size).toBe(0)
})

test('the ring has a dot for each of the K\'s, so none is left over as it breaks up', () => {
  // The K's outline and grid, as intro-field.ts has them: even-odd over its corners.
  const corners = [[251.8, 712.4], [251.8, 299.6], [400, 299.6], [400, 482], [599.8, 299.6], [783.4, 299.6], [601, 468.2], [788.2, 712.4], [607.6, 712.4], [491.8, 557], [400, 631.4], [400, 712.4]] as const
  const inside = (x: number, y: number) =>
    corners.reduce((within, [ax, ay], i) => {
      const [bx, by] = corners.at(i - 1)!
      return ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax ? !within : within
    }, false)
  const { context, counts } = countingContext()
  Object.assign(counts.target, { isPointInPath: (_: unknown, x: number, y: number) => inside(x, y) })
  const canvas = document.createElement('canvas')
  vi.spyOn(canvas, 'getContext').mockReturnValue(context as never)
  const field = createField()
  field.canvas(canvas)
  field.mark(document.createElement('div'))
  runFrames(RING.form + 100)
  const ringArcs = counts.arc
  runFrames(clock + 16)
  expect(counts.arc - ringArcs).toBe(RING.dots)
  field.form()
  runFrames(clock + 16)
  expect(counts.arc - ringArcs).toBe(RING.dots * 2)
})

test('a key during the ring, setup done: its dots go straight to the app\'s lines, with no K in between', () => {
  const { field } = setUp(false)
  runFrames(RING.form)
  const end = vi.fn()
  expect(field.exit({ variant: 'lines', words: [], targets: () => [line], reveal: () => {}, end })).toBe(true)
  // The app says it's ready after all: too late to form anything.
  field.form()
  runFrames(clock + 1250)
  expect(end).toHaveBeenCalledTimes(1)
  expect(frames.size).toBe(0)
})

test('Reduce Motion: the still ring fades to the K, and no dot moves', () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }))
  const { field } = setUp(false)
  expect(frames.size).toBe(0)
  field.form()
  runFrames(clock + 300)
  expect(frames.size).toBe(1)
  runFrames(clock + 200)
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

// --- Cheap frames: a slow first launch has little time to spare per frame ---------------------------------------------

/** A context that counts what each frame asks it to do, and keeps the last fillRect. */
function countingContext() {
  const counts = { fill: 0, arc: 0, fillRect: [] as number[][] }
  const target: Record<string, unknown> = {
    isPointInPath: () => true,
    createLinearGradient: () => ({ addColorStop() {} }),
    fill: () => void counts.fill++,
    arc: () => void counts.arc++,
    fillRect: (...args: number[]) => void counts.fillRect.push(args),
  }
  const context = new Proxy(target, {
    get: (t, key) => (key in t ? t[key as string] : () => {}),
    set: () => true,
  }) as unknown as CanvasRenderingContext2D
  return { context, counts: Object.assign(counts, { target }) }
}

function setUpMeasured() {
  const canvas = document.createElement('canvas')
  const { context, counts } = countingContext()
  vi.spyOn(canvas, 'getContext').mockReturnValue(context as never)
  Object.defineProperty(canvas, 'clientWidth', { value: 1440 })
  Object.defineProperty(canvas, 'clientHeight', { value: 900 })
  const box = document.createElement('div')
  vi.spyOn(box, 'getBoundingClientRect').mockReturnValue(new DOMRect(642, 300, 156, 120))
  const field = createField()
  const stopCanvas = field.canvas(canvas)!
  const release = field.mark(box)!
  field.form()
  return { field, counts, stopCanvas, release, canvas, box }
}

test('a frame of the intro reads no sizes, boxes or styles: the page is measured once, and again on a resize', () => {
  const { box } = setUpMeasured()
  const styles = vi.spyOn(window, 'getComputedStyle')
  const boxes = vi.mocked(box.getBoundingClientRect)
  runFrames(32)
  const [styleReads, boxReads] = [styles.mock.calls.length, boxes.mock.calls.length]
  expect(boxReads).toBeGreaterThan(0)
  runFrames(FORM_MS)
  expect(styles.mock.calls.length).toBe(styleReads)
  expect(boxes.mock.calls.length).toBe(boxReads)
  window.dispatchEvent(new Event('resize'))
  runFrames(FORM_MS + 64)
  expect(boxes.mock.calls.length).toBeGreaterThan(boxReads)
})

test('the travelling dots are drawn a few fills a frame, not one per dot', () => {
  const { counts } = setUpMeasured()
  runFrames(700)
  const [fills, arcs] = [counts.fill, counts.arc]
  runFrames(716)
  const frameFills = counts.fill - fills
  const frameArcs = counts.arc - arcs
  expect(frameArcs).toBeGreaterThan(100)
  expect(frameFills).toBeLessThanOrEqual(12)
})

test('the light passes over the K only, not the whole window', () => {
  const { counts } = setUpMeasured()
  runFrames(1300)
  // Nothing fills the window: the light's band covers the K's box (and the K's cut, in the K's own units, its width).
  expect(counts.fillRect.length).toBeGreaterThan(0)
  for (const [, , width, height] of counts.fillRect) {
    expect(width).toBeLessThan(1000)
    expect(height).toBeLessThan(200)
  }
})

test('while the K forms, the window\'s idle loads wait; once it is still, or gone, they go', () => {
  const { release, stopCanvas } = setUpMeasured()
  runFrames(100)
  expect(idleHeld()).toBe(true)
  runFrames(4000)
  expect(frames.size).toBe(0)
  expect(idleHeld()).toBe(false)
  release()
  stopCanvas()
  // Gone mid-way, too.
  const again = setUpMeasured()
  runFrames(100)
  expect(idleHeld()).toBe(true)
  again.release()
  again.stopCanvas()
  expect(idleHeld()).toBe(false)
})

test('idle work waits for every hold to be released, and runs once', () => {
  const ran = vi.fn()
  const a = holdIdle()
  const b = holdIdle()
  whenIdleFree(ran)
  a()
  a()
  expect(ran).not.toHaveBeenCalled()
  b()
  expect(ran).toHaveBeenCalledTimes(1)
  whenIdleFree(ran)
  expect(ran).toHaveBeenCalledTimes(2)
})

test('what the core said since its snapshot is drawn once the K stands formed, and what it says after that not before the dots have gone', () => {
  const { field } = setUpMeasured()
  const heard: string[] = []
  const { push } = introNews<{ type: string }>(({ type }) => heard.push(type))
  runFrames(200)
  push({ type: 'snapshot' })
  push({ type: 'first' })
  runFrames(FORM_MS)
  expect(heard).toEqual(['snapshot'])
  // The Intro holds idle work of its own until the exit is over.
  const release = holdIdle()
  runFrames(4000)
  expect(frames.size).toBe(0)
  expect(heard).toEqual(['snapshot', 'first'])
  field.exit({ variant: 'lines', words: [], targets: () => [line], reveal: () => {}, end: release })
  runFrames(clock + 100)
  push({ type: 'second' })
  runFrames(clock + 200)
  expect(heard).toEqual(['snapshot', 'first'])
  runFrames(clock + 3000)
  expect(heard).toEqual(['snapshot', 'first', 'second'])
})

test("measuring the app's lines, just drawn, takes nothing off the dots' flight", () => {
  const { field } = setUpMeasured()
  runFrames(4000)
  const end = vi.fn()
  // Laying the app out took 600 ms.
  const targets = () => ((clock += 600), [line])
  field.exit({ variant: 'lines', words: [], targets, reveal: () => {}, end })
  const start = clock
  runFrames(start + EXIT_MS.lines.travel[0])
  expect(end).not.toHaveBeenCalled()
  runFrames(start + 3000)
  expect(end).toHaveBeenCalled()
  expect(clock - start).toBeGreaterThan(EXIT_MS.lines.travel[1])
})
