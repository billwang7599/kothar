// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage } from '@kothar/core/shared'
import { FLUSH_MS, HELD_NOTES, nameOf, note, recordScroll, recording, stopRecording } from './scroll-recorder.ts'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  stopRecording()
  vi.useRealTimers()
})

const sender = () => {
  const sent: ClientMessage[] = []
  const lines = () => sent.flatMap((m) => (m.type === 'debug.scroll' ? m.lines.map((l) => JSON.parse(l) as { k: string }) : []))
  return { send: (m: ClientMessage) => void sent.push(m), sent, lines }
}

test('Off (Debug mode off): notes do nothing and nothing is sent', () => {
  const { send, sent } = sender()
  recordScroll(false, 'c1', send)
  expect(recording()).toBe(false)
  note('wheel', { dy: -40 })
  vi.advanceTimersByTime(FLUSH_MS * 3)
  expect(sent).toEqual([])
})

test('On: notes go to the core as one batch a second, for the chat being recorded', () => {
  const { send, sent, lines } = sender()
  recordScroll(true, 'c1', send)
  note('wheel', { dy: -40 })
  note('put', { why: 'eye', before: 100, to: 99, after: 99 })
  expect(sent).toEqual([])
  vi.advanceTimersByTime(FLUSH_MS)
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({ type: 'debug.scroll', chatId: 'c1' })
  expect(lines().map((l) => l.k)).toEqual(['start', 'wheel', 'put'])
  expect(lines()[2]).toMatchObject({ why: 'eye', before: 100, to: 99, after: 99 })
  // Nothing new, nothing sent.
  vi.advanceTimersByTime(FLUSH_MS * 3)
  expect(sent).toHaveLength(1)
})

test('Turning Debug mode off sends what is held and stops; another chat starts its own recording', () => {
  const { send, sent, lines } = sender()
  recordScroll(true, 'c1', send)
  note('scroll', { top: 5 })
  recordScroll(false, 'c1', send)
  expect(recording()).toBe(false)
  expect(lines().map((l) => l.k)).toEqual(['start', 'scroll'])
  recordScroll(true, 'c1', send)
  recordScroll(true, 'c2', send)
  vi.advanceTimersByTime(FLUSH_MS)
  expect(sent.map((m) => m.type === 'debug.scroll' && m.chatId)).toEqual(['c1', 'c1', 'c2'])
})

test('A runaway loop keeps only the newest notes between batches, and says how many it dropped', () => {
  const { send, lines } = sender()
  recordScroll(true, 'c1', send)
  for (let i = 0; i < HELD_NOTES + 10; i++) note('put', { i })
  vi.advanceTimersByTime(FLUSH_MS)
  const got = lines()
  expect(got[0]).toEqual({ k: 'dropped', n: 11 })
  expect(got).toHaveLength(HELD_NOTES + 1)
})

/** A PerformanceObserver that reports layout shifts when told to, as Chrome's does. */
function stubShifts() {
  const observers: { report: (entries: unknown[]) => void; observed: boolean; disconnected: boolean }[] = []
  class Observer {
    static supportedEntryTypes = ['layout-shift']
    state: (typeof observers)[number]
    constructor(callback: (list: { getEntries: () => unknown[] }) => void) {
      this.state = { report: (entries) => callback({ getEntries: () => entries }), observed: false, disconnected: false }
      observers.push(this.state)
    }
    observe() {
      this.state.observed = true
    }
    disconnect() {
      this.state.disconnected = true
    }
  }
  vi.stubGlobal('PerformanceObserver', Observer)
  return observers
}

const rect = (y: number, height: number) => ({ x: 0, y, width: 100, height }) as DOMRectReadOnly

test('On: each layout shift is noted with what moved, its transcript row by kind and log entry, and by how much', () => {
  const observers = stubShifts()
  const { send, lines } = sender()
  recordScroll(true, 'c1', send)
  expect(observers).toHaveLength(1)
  expect(observers[0]!.observed).toBe(true)
  const row = document.createElement('div')
  row.dataset.itemKind = 'report'
  row.dataset.entry = '412'
  const text = row.appendChild(document.createElement('p'))
  observers[0]!.report([
    { value: 0.0123456, hadRecentInput: false, sources: [{ node: text, previousRect: rect(300, 40), currentRect: rect(274, 40) }] },
    { value: 0.2, hadRecentInput: true, sources: [{ node: document.createElement('header'), previousRect: rect(0, 44), currentRect: rect(0, 45.5) }] },
  ])
  vi.advanceTimersByTime(FLUSH_MS)
  expect(lines().filter((l) => l.k === 'shift')).toEqual([
    expect.objectContaining({ value: 0.0123, input: false, sources: 'report@412>p dy=-26 dh=0' }),
    expect.objectContaining({ value: 0.2, input: true, sources: 'header dy=0 dh=1.5' }),
  ])
  stopRecording()
  expect(observers[0]!.disconnected).toBe(true)
  vi.unstubAllGlobals()
})

test('Off: nothing watches for layout shifts', () => {
  const observers = stubShifts()
  recordScroll(false, 'c1', sender().send)
  expect(observers).toHaveLength(0)
  vi.unstubAllGlobals()
})

test('a node outside any row is named by its tag and first class', () => {
  const el = document.createElement('div')
  el.className = 'composer wide'
  expect(nameOf(el)).toBe('div.composer')
  expect(nameOf(null)).toBe('?')
})
