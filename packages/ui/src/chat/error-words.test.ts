import { expect, test } from 'vitest'
import { resetWords } from '@kothar/core/shared'
import { errorReason, errorWords } from './error-words.ts'

test('the logged errorKind comes first; the text is read only for old logs that lack it', () => {
  expect(errorReason('401 Unauthorized while rate limited', 'rate_limit')).toBe('rate_limit')
  expect(errorReason('fetch failed', 'other')).toBe('network')
  expect(errorReason('fetch failed')).toBe('network')
})

test('a usage limit names when it resets while that is still ahead', () => {
  const now = new Date(2026, 10, 28, 14, 0)
  const at = (days: number, hour: number, minute = 0) => new Date(2026, 10, 28 + days, hour, minute)
  expect(resetWords(at(0, 18), now)).toMatch(/^at 6:00\sPM$/)
  expect(resetWords(at(1, 9, 30), now)).toMatch(/^tomorrow at 9:30\sAM$/)
  expect(resetWords(at(3, 18), now)).toMatch(/^on \w+day at 6:00\sPM$/)
  expect(errorWords('Out of usage', 'rate_limit', at(0, 18).toISOString(), now).sentence).toMatch(
    /^This engine’s usage limit is reached\. It resets at 6:00\sPM\.$/,
  )
  const past = errorWords('Out of usage', 'rate_limit', at(0, 9).toISOString(), now)
  expect(past.sentence).not.toContain('It resets')
  expect(past.details).toBe('Out of usage')
})

test("a usage limit never tells the user to retry, since Kothar carries on by itself, and reads quiet, not red", () => {
  const now = new Date(2026, 10, 28, 14, 0)
  const passed = errorWords("You've hit your limit · resets 5am", 'rate_limit', undefined, now)
  expect(passed).toEqual({ sentence: 'This engine’s usage limit was reached.', details: "You've hit your limit · resets 5am", quiet: true })
  const ahead = errorWords('Out of usage', 'rate_limit', new Date(2026, 10, 28, 18).toISOString(), now)
  expect(ahead.quiet).toBe(true)
  expect(ahead.sentence).not.toMatch(/try again/i)
  // An error the user must act on stays red.
  expect(errorWords('Invalid API key · Please run /login').quiet).toBeUndefined()
})

test('a plain 500 from the engine reads as a sentence, with the raw text under Details', () => {
  for (const raw of ['API Error: 500 Internal server error', 'API Error: 500 {"type":"error","error":{"type":"api_error","message":"Internal server error"}}', 'HTTP 500']) {
    expect(errorReason(raw)).toBe('overloaded')
    expect(errorWords(raw)).toEqual({ sentence: 'The engine’s service is having trouble right now. Try again in a moment.', details: raw })
  }
  // A number that merely contains 500 isn't one.
  expect(errorReason('Read 1500 lines, then stopped')).toBe('other')
})

test.each(['ENOSPC: no space left on device, write', 'claude exited with code 1: Error: spawn ENOSPC', 'Error: database or disk is full'])('a full disk reads in plain words: %s', (raw) => {
  expect(errorWords(raw)).toEqual({ sentence: 'Your disk is full. Free some space, then try again.', details: raw })
})
