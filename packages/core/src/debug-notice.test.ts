import { describe, expect, it } from 'vitest'
import { needsUser, openDebugNotices } from './debug-notice.ts'

const notices = (debug: boolean) => {
  const shown: string[] = []
  const logged: string[] = []
  const notice = openDebugNotices({ debug: () => debug, show: (m) => void shown.push(m), log: (m) => void logged.push(m) })
  return { notice, shown, logged }
}

describe('debug notices', () => {
  it('logs a retrying error with Debug mode off, and shows nothing', () => {
    const { notice, shown, logged } = notices(false)
    expect(notice("Memory: summaries paused: the reply wasn't JSON ({…}). They'll resume on their own.", { retrying: true })).toBe(false)
    expect(shown).toEqual([])
    expect(logged).toHaveLength(1)
  })

  it('shows a retrying error whole in Debug mode', () => {
    const { notice, shown, logged } = notices(true)
    const long = `Memory: summaries paused: ${'x'.repeat(5_000)}`
    expect(notice(long, { retrying: true })).toBe(true)
    expect(shown).toEqual([long])
    expect(logged).toEqual([])
  })

  it('always shows an ordinary error', () => {
    const { notice, shown } = notices(false)
    notice('Memory: could not write learned.md')
    expect(shown).toEqual(['Memory: could not write learned.md'])
  })

  it.each([
    'summaries paused: usage limit reached',
    "summaries paused: You've hit your limit · resets 3pm",
    'summaries paused: Not logged in · Please run /login',
    'summaries paused: OAuth token has expired',
    'summaries paused: No engine that is on can write summaries',
    'summaries paused: Engine "claude-code" is off. Turn it on in Settings.',
    'summaries paused: Choose a work folder first, in Settings → General',
  ])('shows a retrying error the user must act on, Debug mode off: %s', (text) => {
    const { notice, shown } = notices(false)
    expect(notice(text, { retrying: true })).toBe(true)
    expect(shown).toEqual([text])
    expect(needsUser(text)).toBe(true)
  })

  it("doesn't read a bad reply or a timeout as needing the user", () => {
    expect(needsUser("the reply wasn't JSON ({\"summaries\":[…)")).toBe(false)
    expect(needsUser('claude timed out after 180000ms')).toBe(false)
  })
})
