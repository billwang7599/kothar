import { expect, test } from 'vitest'
import { tokenForRequest } from './core-token.ts'

const window = { id: 1 }
const ui = 'http://127.0.0.1:4317'
const ask = (sender: { id: number }, frame: { url: string; parent: unknown } | null) =>
  tokenForRequest({ sender, senderFrame: frame }, { window, uiUrl: ui, token: 'secret' })

test("the window's own page gets the token, on any of its routes and after a reload", () => {
  expect(ask(window, { url: `${ui}/`, parent: null })).toBe('secret')
  expect(ask(window, { url: `${ui}/settings?x=1#y`, parent: null })).toBe('secret')
})

test('nothing else gets it: another window, a frame inside the page, another origin, a frame already gone', () => {
  expect(ask({ id: 2 }, { url: `${ui}/`, parent: null })).toBe('')
  expect(ask(window, { url: `${ui}/`, parent: {} })).toBe('')
  expect(ask(window, { url: 'http://127.0.0.1:9999/', parent: null })).toBe('')
  expect(ask(window, { url: 'https://example.com/', parent: null })).toBe('')
  expect(ask(window, { url: 'about:blank', parent: null })).toBe('')
  expect(ask(window, null)).toBe('')
})
