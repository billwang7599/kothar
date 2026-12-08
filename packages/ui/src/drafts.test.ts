// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { DRAFT_SAVE_MS, draftOf, draftQuotesOf, flushDrafts, pruneDrafts, saveDraft, saveDraftQuotes, saveDraftSoon } from './drafts.ts'

beforeEach(() => localStorage.clear())
afterEach(() => vi.useRealTimers())

test('drafts of chats that no longer exist are dropped', () => {
  saveDraft('a', 'one')
  saveDraft('b', 'two')
  pruneDrafts(['b', 'c'])
  expect(draftOf('a')).toBe('')
  expect(draftOf('b')).toBe('two')
})

test('saving empty text clears the draft, and bad saved data reads as none', () => {
  saveDraft('a', 'one')
  saveDraft('a', '')
  expect(localStorage.getItem('kothar.drafts')).toBeNull()
  localStorage.setItem('kothar.drafts', 'not json')
  expect(draftOf('a')).toBe('')
})

test('typed text is written once typing pauses, or sooner when flushed, and reads back before then', () => {
  vi.useFakeTimers()
  saveDraftSoon('a', 'o')
  saveDraftSoon('a', 'one')
  expect(localStorage.getItem('kothar.drafts')).toBeNull()
  expect(draftOf('a')).toBe('one')
  vi.advanceTimersByTime(DRAFT_SAVE_MS)
  expect(JSON.parse(localStorage.getItem('kothar.drafts')!)).toEqual({ a: 'one' })
  saveDraftSoon('b', 'two')
  flushDrafts()
  expect(JSON.parse(localStorage.getItem('kothar.drafts')!)).toEqual({ a: 'one', b: 'two' })
  saveDraftSoon('a', 'changed')
  saveDraft('a', '')
  vi.advanceTimersByTime(DRAFT_SAVE_MS)
  expect(draftOf('a')).toBe('')
})

test('quotes waiting in the box are kept per chat, cleared when none are left, and dropped with their chat', () => {
  saveDraftQuotes('a', [{ text: 'one', entry: 3 }, { text: 'two' }])
  saveDraftQuotes('b', [{ text: 'three' }])
  expect(draftQuotesOf('a')).toEqual([{ text: 'one', entry: 3 }, { text: 'two' }])
  saveDraftQuotes('b', [])
  expect(draftQuotesOf('b')).toEqual([])
  pruneDrafts(['b'])
  expect(draftQuotesOf('a')).toEqual([])
  expect(localStorage.getItem('kothar.draftQuotes')).toBeNull()
})

test('bad saved quotes read as none, and a broken one is skipped', () => {
  localStorage.setItem('kothar.draftQuotes', 'not json')
  expect(draftQuotesOf('a')).toEqual([])
  localStorage.setItem('kothar.draftQuotes', JSON.stringify({ a: [{ text: 'ok' }, { text: 4 }, null, { text: 'x', entry: 'no' }] }))
  expect(draftQuotesOf('a')).toEqual([{ text: 'ok' }])
})
