import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage } from '@kothar/core/shared'
import { FLUSH_MS, HELD_NOTES, note, recordScroll, recording, stopRecording } from './scroll-recorder.ts'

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
