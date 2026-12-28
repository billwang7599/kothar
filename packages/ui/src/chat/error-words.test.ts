import { expect, test } from 'vitest'
import { resetWords } from '@kothar/core/shared'
import type { Item } from '../state.ts'
import { engineTooOld, errorReason, errorWords } from './error-words.ts'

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

const said: Item = { kind: 'user', text: 'Hello' }
const ran: Item = { kind: 'tool', toolId: 't', name: 'Bash', summary: 'npm test', state: 'error', output: "error: unknown option '--foo'" }
const failure = (text: string, errorKind?: 'other' | 'network'): Item => ({ kind: 'error', text, ...(errorKind && { errorKind }) })

test.each([
  "error: unknown option '--include-partial-messages'",
  "error: unexpected argument '--listen' found\nUsage: codex [OPTIONS]\nFor more information, try '--help'.",
  "  tip: to pass '--listen' as a value, use '-- --listen'\nUsage: codex [OPTIONS]\nFor more information, try '--help'.",
  'flags provided but not defined: -output-format\nUsage of agy:',
  'opencode acp\n\nstart ACP (Agent Client Protocol) server\n\nOptions:\n  -h, --help        show help        [boolean]\n      --port         port to listen on',
])('an engine that turns down the options Kothar starts it with is likely too old: %s', (text) => {
  const error = failure(text, 'other')
  expect(engineTooOld([said, error], error)).toBe(true)
  expect(errorWords(text, 'other', undefined, undefined, false, true)).toEqual({ sentence: 'This engine may be too old for Kothar. Update it in a terminal, then try again.', details: text })
  // Tried again without updating: the same.
  expect(engineTooOld([said, failure(text, 'other'), error], error)).toBe(true)
  // Once the turn is past, it only says what happened.
  expect(errorWords(text, 'other', undefined, undefined, true, true).sentence).toBe('This engine may be too old for Kothar.')
})

test('the same words are not an old engine when anything ran first, when they come later in an error, or when it was something else', () => {
  const error = failure("error: unknown option '--foo'", 'other')
  expect(engineTooOld([said, ran, error], error)).toBe(false)
  expect(engineTooOld([said, { kind: 'text', text: 'On it.' }, error], error)).toBe(false)
  for (const other of [failure("The build stopped: error: unknown option '--foo'"), failure("npm test said:\nerror: unknown option '--foo'"), failure("error: unknown option '--foo'", 'network'), failure('Something else')])
    expect(engineTooOld([said, other], other)).toBe(false)
})
