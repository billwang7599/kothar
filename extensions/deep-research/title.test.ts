import { describe, expect, it } from 'vitest'
import { TITLE_CHARS, titleOf } from './title.ts'

describe('a research run’s short title', () => {
  it('keeps a short question whole, question mark and all', () => {
    expect(titleOf('Greek letters?')).toBe('Greek letters?')
    expect(titleOf('  which   is cheaper? ')).toBe('Which is cheaper?')
  })

  it('cuts a long question at a word, never mid-word, and drops a dangling small word', () => {
    const title = titleOf('How do heat pumps compare with gas boilers on running cost in the UK?')
    expect(title).toBe('How do heat pumps compare with gas boilers')
    expect(title.length).toBeLessThanOrEqual(TITLE_CHARS)
  })

  it('stops at the first clause of a long sentence', () => {
    expect(
      titleOf(
        'Design philosophy research for Kothar, a macOS desktop app for driving coding agents (sidebar tabs, popups, a composer, settings). The user finds its tabs cluttered.',
      ),
    ).toBe('Design philosophy research for Kothar')
  })

  it('takes the asking off the front', () => {
    expect(titleOf('Can you please research the history of the Greek alphabet and its letters in detail?')).toBe('The history of the Greek alphabet')
    expect(titleOf('Please look into whether variable fonts load faster than static ones on the web')).toBe('Variable fonts load faster than static ones')
  })

  it('takes only the first sentence', () => {
    expect(titleOf('Compare Postgres and SQLite. I care about write speed and backups.')).toBe('Compare Postgres and SQLite')
    expect(titleOf('Is Node 26 e.g. faster than Node 24 at startup?')).toBe('Is Node 26 e.g. faster than Node 24 at startup?')
  })

  it('keeps one very long word whole rather than cut it', () => {
    const word = 'Pneumonoultramicroscopicsilicovolcanoconiosis-and-more-words-joined'
    expect(titleOf(`${word} explained`)).toBe(word)
  })

  it('never comes back empty', () => {
    expect(titleOf('   ')).toBe('Research')
    expect(titleOf('Please?')).toBe('Please?')
  })
})
