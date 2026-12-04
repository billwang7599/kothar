import { expect, test } from 'vitest'
import { docsOf, extensionSummary } from './extension-settings.ts'

test('an extension docs page reaches Settings only as an http(s) address', () => {
  expect(docsOf({ docs: 'https://kothar.sh/docs/memory/' })).toBe('https://kothar.sh/docs/memory/')
  expect(docsOf({ docs: 'http://localhost:4321/docs/' })).toBe('http://localhost:4321/docs/')
  expect(docsOf({})).toBeUndefined()
  for (const docs of ['javascript:alert(1)', 'file:///etc/passwd', 'docs/memory.md', '', 42]) expect(docsOf({ docs })).toBeUndefined()
})

test('an extension summary reaches Settings trimmed, and only as real text', () => {
  expect(extensionSummary({ summary: '  Agree on a plan before the agent builds ' })).toBe('Agree on a plan before the agent builds')
  for (const summary of [undefined, '', '   ', 42, null]) expect(extensionSummary({ summary })).toBeUndefined()
})
