// How a message reads in the Memory popup's rows.
import { expect, it } from 'vitest'
import { clipWords, plain, plainLine, PREVIEW_CHARS, previewOf } from './plain.ts'

it('leaves Markdown marks out, and keeps blocks apart', () => {
  expect(plain('Most build the string by hand.\n\n## What changes\n\n1. **One formatter** in `src/money.ts`\n2. The [invoice table](https://a.b/c)')).toBe(
    'Most build the string by hand. · What changes · One formatter in src/money.ts · The invoice table',
  )
  expect(plain('Two tables still round:\n- `a_b.ts:91`\n- [x] *done*\n> quoted\n---\nlast\nline')).toBe('Two tables still round: a_b.ts:91 · done · quoted · last line')
  expect(plain('| Test | Time |\n|---|---|\n| one | 2 s |')).toBe('Test Time · one 2 s')
  expect(plain('Run:\n```ts\nconst a = 1\n```')).toBe('Run: const a = 1')
})

it('leaves words that only look marked alone', () => {
  for (const text of ['use snake_case_names and 2 * 3 * 4', 'a || b, #12 and -5', '__init__ is `__init__`'.slice(12)]) expect(plain(text)).toBe(text.replaceAll('`', ''))
  expect(plain('`**kept**` and **`cut`**')).toBe('**kept** and cut')
})

it('opens a report with its name, not its id', () => {
  expect(plain('Report from subagent "Check rounding" (subdone):\n\nTwo tables still round.')).toBe('Check rounding: Two tables still round.')
  expect(plainLine('user: go work: Report from subagent "Check rounding" (a1b2): ## Done **All** good')).toBe('user: go work: Check rounding: Done All good')
})

it('cuts between words, with an ellipsis', () => {
  expect(clipWords('The invoice table, the totals', 21)).toBe('The invoice table…')
  expect(clipWords('short', 21)).toBe('short')
  // No spaces near the end: cut where it must be, never through an emoji.
  expect(clipWords('字'.repeat(30), 21)).toBe(`${'字'.repeat(20)}…`)
  expect(clipWords('🙂'.repeat(30), 20)).toBe(`${'🙂'.repeat(9)}…`)
  const long = previewOf({ kind: 'talk', text: 'word '.repeat(5_000) })
  expect(long.length).toBeLessThanOrEqual(PREVIEW_CHARS)
  expect(long).toMatch(/word…$/)
  expect(previewOf({ kind: 'talk', text: `${'-'.repeat(1_990)}\nwords here and then more of them` })).toMatch(/…$/)
})

it('shows a tool call as it is', () => {
  expect(previewOf({ kind: 'tool', text: 'Bash: {"command":"ls **/*.ts"}' })).toBe('Bash: {"command":"ls **/*.ts"}')
})
