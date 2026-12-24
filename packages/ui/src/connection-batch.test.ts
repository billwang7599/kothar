import { afterEach, expect, test, vi } from 'vitest'
import { BATCH_FALLBACK_MS, frameBatcher, WORDS_MS } from './connection.ts'

/** Frames and timers run by hand, so a test says exactly when a frame or a timer comes. */
function handFrames(hidden = false) {
  const frames = new Map<number, () => void>()
  const timers = new Map<number, { run: () => void; ms: number }>()
  let next = 1
  return {
    hidden: () => hidden,
    setHidden: (h: boolean) => void (hidden = h),
    frame: (run: () => void) => (frames.set(next, run), next++),
    cancelFrame: (h: number) => void frames.delete(h),
    timeout: (run: () => void, ms: number) => (timers.set(next, { run, ms }), next++) as unknown as ReturnType<typeof setTimeout>,
    cancelTimeout: (h: ReturnType<typeof setTimeout>) => void timers.delete(h as unknown as number),
    runFrame: () => [...frames.values()].forEach((run) => run()),
    runTimers: () => [...timers.values()].forEach(({ run }) => run()),
    timers,
    frames,
  }
}

test('messages arriving within one frame are handed on together, once, in the order they came', () => {
  const hand = handFrames()
  const batches: number[][] = []
  const batch = frameBatcher<number>((m) => batches.push(m), hand)
  batch.push(1)
  batch.push(2)
  batch.push(3)
  expect(batches).toEqual([])
  expect(hand.frames.size).toBe(1)
  hand.runFrame()
  expect(batches).toEqual([[1, 2, 3]])
  // The stand-by timer was cancelled, so nothing is handed on twice.
  expect(hand.timers.size).toBe(0)
  batch.push(4)
  hand.runFrame()
  expect(batches).toEqual([[1, 2, 3], [4]])
})

test("a hidden window gets no frames: a timer hands the batch on at once", () => {
  const hand = handFrames(true)
  const batches: string[][] = []
  const batch = frameBatcher<string>((m) => batches.push(m), hand)
  batch.push('a')
  batch.push('b')
  expect(hand.frames.size).toBe(0)
  expect([...hand.timers.values()].map((t) => t.ms)).toEqual([0])
  hand.runTimers()
  expect(batches).toEqual([['a', 'b']])
})

test('a frame that never comes (the window hid after the message) is covered by the stand-by timer', () => {
  const hand = handFrames()
  const batches: string[][] = []
  const batch = frameBatcher<string>((m) => batches.push(m), hand)
  batch.push('a')
  expect([...hand.timers.values()].map((t) => t.ms)).toEqual([BATCH_FALLBACK_MS])
  hand.setHidden(true)
  hand.runTimers()
  expect(batches).toEqual([['a']])
  expect(hand.frames.size).toBe(0)
  hand.runFrame()
  expect(batches).toEqual([['a']])
})

test('flush hands on what waits at once, so news after it (the socket closing) keeps its place', () => {
  const hand = handFrames()
  const order: string[] = []
  const batch = frameBatcher<string>((m) => order.push(...m), hand)
  batch.push('delta')
  batch.flush()
  order.push('closed')
  hand.runFrame()
  hand.runTimers()
  expect(order).toEqual(['delta', 'closed'])
  batch.flush()
  expect(order).toEqual(['delta', 'closed'])
})

afterEach(() => void vi.restoreAllMocks())

test('streamed words wait for more of them, and anything else takes them along, in order, with the next frame', () => {
  let now = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const hand = handFrames()
  const batches: string[][] = []
  const batch = frameBatcher<string>((m) => batches.push(m), hand, (m) => m.startsWith('word'))
  // The first words after a pause go with the next frame.
  batch.push('word 1')
  expect(hand.frames.size).toBe(1)
  hand.runFrame()
  now += 10
  batch.push('word 2')
  batch.push('word 3')
  expect(hand.frames.size).toBe(0)
  expect([...hand.timers.values()].map((t) => t.ms)).toEqual([WORDS_MS - 10])
  now += WORDS_MS - 10
  hand.runTimers()
  hand.runFrame()
  expect(batches).toEqual([['word 1'], ['word 2', 'word 3']])
  now += 5
  batch.push('word 4')
  batch.push('ended')
  expect(hand.frames.size).toBe(1)
  hand.runFrame()
  expect(batches.at(-1)).toEqual(['word 4', 'ended'])
  expect(hand.timers.size).toBe(0)
})
