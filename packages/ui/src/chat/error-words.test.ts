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
