import { describe, expect, it } from 'vitest'
import { askedOf, clamp, EXCERPT_MAX_CHARS, excerptOf, openingOf, labelsOf, sharedOpenings, TITLE_MAX_CHARS } from './excerpt.ts'

type M = { entry: number; kind: 'user' | 'talk' | 'work'; text: string }
const log = (...messages: (M | undefined)[]) => (entry: number) => messages[entry]

describe('excerptOf', () => {
  it('skips a greeting the chat opens its messages with', () => {
    const replies = ['bill wang\n\nThe pi change is up.', 'bill wang\n\nThe podcast is built.', 'Hello there, Bill.\n\nDone.']
    const shared = sharedOpenings(replies)
    expect(shared).toEqual(new Set(['bill wang']))
    expect(excerptOf(replies[0]!, shared)).toBe('The pi change is up.')
    expect(excerptOf('Hello there, Bill.\n\nDone.', sharedOpenings(['Hello there, Bill.\nA', 'Hello there, Bill.\nB']))).toBe('Done.')
  })

  it('skips a few words with no punctuation when more follows, even when no other message shares them', () => {
    expect(excerptOf('bill wang\n\nYes, worth making.')).toBe('Yes, worth making.')
  })

  it('keeps a short first line that is the only line, or a real one, or a heading', () => {
    expect(excerptOf('Yes.')).toBe('Yes.')
    expect(excerptOf('bill wang')).toBe('bill wang')
    expect(excerptOf('Yes.\nMore here.')).toBe('Yes. More here.')
    expect(excerptOf('## Release plan\nShip on Friday')).toBe('Release plan Ship on Friday')
  })

  it('strips Markdown and drops code blocks', () => {
    const text = '**Done.** See [the PR](https://x.y/1) and `npm test`.\n\n```ts\nconst x = 1\n```\n- _one_ item\n> quoted ~~old~~ new\n---'
    expect(excerptOf(text)).toBe('Done. See the PR and npm test. one item quoted old new')
    expect(excerptOf('keep snake_case_names as they are')).toBe('keep snake_case_names as they are')
    expect(openingOf('\n\n> **Quoted** text\nmore')).toBe('Quoted text')
  })

  it('collapses whitespace and cuts long text at a word', () => {
    const long = excerptOf(`First   line.\n${'alpha '.repeat(30)}`)
    expect(long.length).toBeLessThanOrEqual(EXCERPT_MAX_CHARS)
    expect(long).toMatch(/^First line\. alpha( alpha)+…$/)
    expect(clamp('one two three', 9)).toBe('one two…')
  })
})

describe('askedOf', () => {
  it('finds the user message a reply answered, past tools and earlier replies of the turn', () => {
    const ask: M = { entry: 0, kind: 'user', text: 'Hide pi?' }
    const reply: M = { entry: 4, kind: 'talk', text: 'Done.' }
    expect(askedOf(reply, log(ask, undefined, { entry: 2, kind: 'talk', text: 'On it.' }, undefined, reply))).toBe(ask)
  })

  it('a user message, a report, and a reply woken by a report have none', () => {
    const user: M = { entry: 1, kind: 'user', text: 'Hi' }
    expect(askedOf(user, log(undefined, user))).toBeUndefined()
    const report: M = { entry: 1, kind: 'work', text: 'Report' }
    const reply: M = { entry: 2, kind: 'talk', text: 'It finished.' }
    expect(askedOf(reply, log({ entry: 0, kind: 'user', text: 'Go' }, report, reply))).toBeUndefined()
    expect(askedOf(report, log(undefined, report))).toBeUndefined()
    expect(askedOf({ entry: 0, kind: 'talk', text: 'First' }, log())).toBeUndefined()
  })
})

describe('labelsOf', () => {
  const shared = new Set(['bill wang'])
  const ask: M = { entry: 0, kind: 'user', text: 'should we make a **podcast** extension' }
  const first: M = { entry: 2, kind: 'talk', text: 'bill wang\n\n**Yes**, worth making.' }
  const second: M = { entry: 5, kind: 'talk', text: 'bill wang\n\nThe engines can’t speak.' }

  it('labels a reply by what was asked, and a user message by itself', () => {
    expect(labelsOf([{ message: first, asked: ask }], shared)).toEqual(['should we make a podcast extension'])
    expect(labelsOf([{ message: ask }])).toEqual(['should we make a podcast extension'])
  })

  it('a second row on the same question says its own words, by the order shown', () => {
    expect(labelsOf([{ message: first, asked: ask }, { message: second, asked: ask }], shared)).toEqual([
      'should we make a podcast extension',
      'The engines can’t speak.',
    ])
    expect(labelsOf([{ message: second, asked: ask }, { message: first, asked: ask }], shared)).toEqual([
      'should we make a podcast extension',
      'Yes, worth making.',
    ])
    expect(labelsOf([{ message: ask }, { message: first, asked: ask }], shared)).toEqual(['should we make a podcast extension', 'Yes, worth making.'])
  })

  it('falls back to the reply’s own words when it answered no one, greeting skipped', () => {
    expect(labelsOf([{ message: { entry: 5, kind: 'talk', text: 'bill wang\nThe stack is in order.' } }], shared)).toEqual(['The stack is in order.'])
    expect(labelsOf([{ message: { entry: 5, kind: 'talk', text: '' } }])).toEqual(['A message with no text'])
  })

  it('keeps a label to one line, cut at a word', () => {
    const [label] = labelsOf([{ message: { entry: 0, kind: 'user', text: 'word '.repeat(40) } }])
    expect(label!.length).toBeLessThanOrEqual(TITLE_MAX_CHARS)
    expect(label).toMatch(/^word( word)+…$/)
  })
})
