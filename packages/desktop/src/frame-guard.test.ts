import { expect, test } from 'vitest'
import { fromAppWindow, leavesSrcdoc } from './frame-guard.ts'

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

test('IPC is answered only for the app window’s own main frame on its own origin', () => {
  const contents = {}
  const main = { url: 'http://127.0.0.1:4317/?computer=a#token=x', parent: null }
  expect(fromAppWindow({ sender: contents, senderFrame: main }, contents, 'http://127.0.0.1:4317')).toBe(true)
  // A frame inside the window (an extension's page, an artifact), another window, a page elsewhere, no frame.
  expect(fromAppWindow({ sender: contents, senderFrame: { url: 'about:srcdoc', parent: main } }, contents, 'http://127.0.0.1:4317')).toBe(false)
  expect(fromAppWindow({ sender: {}, senderFrame: main }, contents, 'http://127.0.0.1:4317')).toBe(false)
  expect(fromAppWindow({ sender: contents, senderFrame: { url: 'https://box.ts.net/', parent: null } }, contents, 'http://127.0.0.1:4317')).toBe(false)
  expect(fromAppWindow({ sender: contents, senderFrame: { url: 'http://127.0.0.1:4318/', parent: null } }, contents, 'http://127.0.0.1:4317')).toBe(false)
  expect(fromAppWindow({ sender: contents, senderFrame: null }, contents, 'http://127.0.0.1:4317')).toBe(false)
  expect(fromAppWindow({ sender: contents, senderFrame: { url: 'not a url', parent: null } }, contents, 'http://127.0.0.1:4317')).toBe(false)
})
