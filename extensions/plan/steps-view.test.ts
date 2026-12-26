import { describe, expect, it } from 'vitest'
import { stepList, stepMarkdown, stepRows, withoutCodeMarks } from './steps-view.ts'

describe('a plan step as Markdown', () => {
  it('draws code, and shows everything else as it was written', () => {
    expect(stepMarkdown('Cache `Intl.NumberFormat` in `src/*.ts`')).toBe('Cache `Intl.NumberFormat` in `src/*.ts`')
    expect(stepMarkdown('Read src/*.ts and test/*.ts')).toBe('Read src/\\*.ts and test/\\*.ts')
    expect(stepMarkdown('Return Array<string> from __init__')).toBe('Return Array\\<string\\> from \\_\\_init\\_\\_')
    expect(stepMarkdown('# comes first')).toBe('\\# comes first')
    expect(stepMarkdown('See https://kothar.sh/a_b*c_d')).toBe('See https://kothar.sh/a_b*c_d')
  })

  it('a backtick that closes nothing stays a backtick', () => {
    expect(stepMarkdown('Press ` twice')).toBe('Press \\` twice')
    expect(stepMarkdown('Quote ``a ` b`` and ` alone')).toBe('Quote ``a ` b`` and \\` alone')
  })

  it('titles lose only their code marks', () => {
    expect(withoutCodeMarks('Draw `Switch` with ``a ` b``, not `')).toBe('Draw Switch with a ` b, not `')
  })

  it('a note starts on a line of its own under its step', () => {
    expect(stepList([{ text: 'One' }, { text: 'Two', note: 'Done\nin *a*' }])).toEqual({ type: 'markdown', text: '1. One\n2. Two\\\n   *Done in \\*a\\**' })
    expect(stepRows([{ text: 'One' }], () => [{ type: 'badge', text: 'Next' }])).toEqual({
      type: 'stack',
      children: [{ type: 'row', justify: 'between', children: [{ type: 'markdown', text: '1. One' }, { type: 'badge', text: 'Next' }] }],
    })
  })
})
