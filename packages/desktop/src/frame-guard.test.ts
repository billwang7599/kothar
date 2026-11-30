import { expect, test } from 'vitest'
import { leavesSrcdoc } from './frame-guard.ts'

test('a srcdoc page may reload or jump to a fragment, never go elsewhere', () => {
  expect(leavesSrcdoc('about:srcdoc', 'about:srcdoc')).toBe(false)
  expect(leavesSrcdoc('about:srcdoc', 'about:srcdoc#totals')).toBe(false)
  for (const to of ['https://example.com/?d=secret', 'http://127.0.0.1:4317/', 'data:text/html,hi', 'about:blank', 'file:///etc/hosts']) {
    expect(leavesSrcdoc('about:srcdoc', to)).toBe(true)
  }
})

test('other frames, such as a PDF attachment, navigate as before', () => {
  expect(leavesSrcdoc('http://127.0.0.1:4317/attachments/a.pdf', 'https://example.com/')).toBe(false)
  expect(leavesSrcdoc(undefined, 'https://example.com/')).toBe(false)
  expect(leavesSrcdoc('about:blank', 'blob:http://127.0.0.1:4317/x')).toBe(false)
})
