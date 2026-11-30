import { expect, it } from 'vitest'
import { checkedAnnotations, MAX_ANNOTATIONS } from './panels.ts'

it('keeps well-formed diff annotations and leaves out malformed ones', () => {
  const good = { line: 3, column: 2, severity: 'warning', message: 'Unused', source: 'ESLint', rule: 'no-unused-vars', id: '1' }
  const plain = { line: 1, severity: 'info', message: 'Note', source: 'tsc' }
  const bad = [
    null,
    'text',
    { ...good, line: 0 },
    { ...good, line: 2.5 },
    { ...good, line: '3' },
    { ...good, column: 0 },
    { ...good, severity: 'fatal' },
    { ...good, message: '' },
    { ...good, source: 7 },
    { ...good, rule: 4 },
    { ...good, id: 9 },
  ]
  expect(checkedAnnotations([good, ...bad, plain])).toEqual([good, plain])
  expect(checkedAnnotations('nope')).toEqual([])
})

it('keeps at most MAX_ANNOTATIONS', () => {
  const many = Array.from({ length: MAX_ANNOTATIONS + 5 }, (_, i) => ({ line: i + 1, severity: 'error', message: 'x', source: 's' }))
  expect(checkedAnnotations(many)).toHaveLength(MAX_ANNOTATIONS)
})
