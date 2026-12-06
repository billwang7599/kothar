// @vitest-environment jsdom
import { expect, test } from 'vitest'
import { summaryOf } from './extensions.tsx'

test('an extension row shows its summary, or else its description up to the first stop', () => {
  const description = 'Agents propose a plan first: you approve it before they build. More on its page.'
  expect(summaryOf({ description, summary: 'Agree on a plan before the agent builds' })).toBe('Agree on a plan before the agent builds')
  expect(summaryOf({ description })).toBe('Agents propose a plan first')
  expect(summaryOf({ description, summary: '  ' })).toBe('Agents propose a plan first')
  expect(summaryOf({ description: 'No stop at all' })).toBe('No stop at all')
})
