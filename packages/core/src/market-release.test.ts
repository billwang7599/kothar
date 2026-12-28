import { describe, expect, it } from 'vitest'
import { trimNotes } from './market-release.ts'

const LINE = '- Fixes a thing that used to go wrong when you were not looking at it.'
const lines = (n: number) => Array.from({ length: n }, () => LINE).join('\n')
const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ')

describe('release notes too long to list', () => {
  it('stay whole up to 600 characters', () => {
    expect(trimNotes(lines(3))).toEqual({ notes: lines(3) })
    expect(trimNotes('x'.repeat(600)).notes).toBe('x'.repeat(600))
    expect(trimNotes('  ')).toEqual({})
    expect(trimNotes(undefined)).toEqual({})
  })

  it('end after a whole line, and say there is more', () => {
    const { notes } = trimNotes(lines(20))
    expect(notes).toBe(`${lines(8)}\n\n…`)
    expect(notes!.length).toBeLessThanOrEqual(600)
  })

  it('end after a whole word when the first paragraph is longer than that', () => {
    const { notes } = trimNotes(words(200))
    expect(words(200).startsWith(notes!.slice(0, -1))).toBe(true)
    expect(notes).toMatch(/ word\d+…$/)
    expect(words(200)[notes!.length - 1]).toBe(' ')
  })

  it('never end inside a link, code or bold text', () => {
    for (const open of ['[the whole guide to moving over](https://example.com/a/very/long/path)', '`npm run something --with many --flags`', '**every note you had before you updated it**']) {
      const lead = `${words(82)} `
      const { notes } = trimNotes(`${lead}${open} ${words(60)}`)
      // The cut falls inside it, so it goes whole.
      expect(lead.length).toBeLessThan(597)
      expect(lead.length + open.length).toBeGreaterThan(597)
      expect(notes).toBe(`${lead.trimEnd()}…`)
    }
  })

  it('never end inside a code block, nor on a heading with nothing under it', () => {
    const code = `\`\`\`sh\n${Array.from({ length: 40 }, (_, i) => `run step ${i}`).join('\n')}\n\`\`\``
    expect(trimNotes(`${lines(4)}\n\n### Moving over\n\n${code}`).notes).toBe(`${lines(4)}\n\n…`)
    expect(trimNotes(`${lines(8)}\n\n## Also\n\n${lines(9)}`).notes).toBe(`${lines(8)}\n\n…`)
  })

  it('are cut anywhere only when they are one unbroken run', () => {
    expect(trimNotes('x'.repeat(900)).notes).toMatch(/^x+…$/)
  })
})
