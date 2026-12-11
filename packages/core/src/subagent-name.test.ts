import { describe, expect, it } from 'vitest'
import { reviewedWords, SUBAGENT_NAME_MAX, subagentName } from './shared.ts'

describe('subagentName', () => {
  const name = (text: string) => subagentName(text).name

  it('names a subagent by the name its task gives it', () => {
    expect(name('Name: COREDEAD. Goal: the first step of the deslop effort')).toBe('COREDEAD')
    expect(name('Name: HELPERNAMES. Goal: fix how a subagent’s name shows after it’s started and after Merge.')).toBe('HELPERNAMES')
    expect(name('bill wang. You are MEMSPLIT2. Never merge anything.')).toBe('MEMSPLIT2')
    expect(name('HOVER2: follow-up to QUIETHOVER (chat 7d81276e; read…')).toBe('HOVER2')
    expect(subagentName('Name: COREDEAD. Goal: x').cut).toBe(false)
    // A stored name from before, cut mid-task, still gives its name.
    expect(name('Name: HELPERNAMES. Goal: fix how a sub…')).toBe('HELPERNAMES')
  })

  it('takes a word in capitals inside a sentence, or a "Name:" with no name before its stop, as plain text', () => {
    expect(name('Fix the CSS: buttons')).toBe('Fix the CSS: buttons')
    expect(name('Name: the cart fix, please')).toBe('Name: the cart fix, please')
  })

  it('puts a short task on one line as it is', () => {
    expect(subagentName('Fix the cart')).toEqual({ name: 'Fix the cart', cut: false })
    expect(name('ok bill wang  here is\nthe plan for importing')).toBe('ok bill wang here is the plan for importing')
  })

  it('cuts a long task after its last whole word, never mid-word, with no stray punctuation before the ellipsis', () => {
    const long = subagentName('Design exploration for the website directions, with four options and a write-up')
    expect(long).toEqual({ name: 'Design exploration for the website directions…', cut: true })
    expect(long.name.length).toBeLessThanOrEqual(SUBAGENT_NAME_MAX + 1)
    // One word too long for a name is cut rather than dropped.
    expect(name('x'.repeat(80))).toBe(`${'x'.repeat(SUBAGENT_NAME_MAX)}…`)
  })

  it('drops the cut-off word of a name made before names were cut at words', () => {
    // The old rule cut tasks at 40 characters, mid-word.
    expect(subagentName('Audit ledger code and check ledger.ts s…')).toEqual({ name: 'Audit ledger code and check ledger.ts…', cut: true })
    // A name that only happens to end in an ellipsis, short of where the old rule cut, stays.
    expect(name('Wait for it…')).toBe('Wait for it…')
  })
})

describe('reviewedWords', () => {
  it('says what became of a subagent’s changes, and where they went', () => {
    expect(reviewedWords({ action: 'merge', into: ['main'] })).toBe('Merged into main')
    expect(reviewedWords({ action: 'squash', into: ['main', 'main'] })).toBe('Squashed into main')
    expect(reviewedWords({ action: 'merge', into: ['main', 'dev'] })).toBe('Merged into main, dev')
    expect(reviewedWords({ action: 'discard' })).toBe('Discarded')
  })
})
