// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { followWindowFocus } from './window-focus.ts'

// By folder name: under jsdom import.meta.url isn't a file URL.
const css = readFileSync(join(import.meta.dirname, 'styles.css'), 'utf8')
const marked = () => document.documentElement.hasAttribute('data-unfocused')
let stop: (() => void) | undefined
let focused = true
let visibility: DocumentVisibilityState = 'visible'

function track() {
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused)
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  stop = followWindowFocus(window)
}

afterEach(() => {
  stop?.()
  vi.restoreAllMocks()
  vi.useRealTimers()
  focused = true
  visibility = 'visible'
  document.documentElement.removeAttribute('data-unfocused')
})

test('the window is marked unfocused on blur and clear again on focus', () => {
  vi.useFakeTimers()
  track()
  expect(marked()).toBe(false)
  focused = false
  window.dispatchEvent(new Event('blur'))
  vi.runAllTimers()
  expect(marked()).toBe(true)
  focused = true
  window.dispatchEvent(new Event('focus'))
  expect(marked()).toBe(false)
})

test('focus moving into an iframe (the document still has focus) is not unfocused', () => {
  vi.useFakeTimers()
  track()
  window.dispatchEvent(new Event('blur'))
  vi.runAllTimers()
  expect(marked()).toBe(false)
})

test('a hidden window is unfocused', () => {
  track()
  visibility = 'hidden'
  document.dispatchEvent(new Event('visibilitychange'))
  expect(marked()).toBe(true)
  visibility = 'visible'
  document.dispatchEvent(new Event('visibilitychange'))
  expect(marked()).toBe(false)
})

test('starts marked when the window opens without focus', () => {
  focused = false
  track()
  expect(marked()).toBe(true)
})

// Smooth endless animations repaint every display frame (60-120 a second) for as long as a chat runs; stepped ones
// paint 20. Measured on kothar-ci with three running chats: 25% CPU smooth, 4% stepped, 0.5% paused.
test('every endless animation in styles.css is stepped', () => {
  const endless = [...css.matchAll(/(?:animation|--animate-[\w-]+):\s*([^;]*\binfinite\b[^;]*);/g)].map((m) => m[1]!)
  expect(endless.length).toBeGreaterThan(2)
  for (const animation of endless) expect(animation).toMatch(/steps\(\d+\)/)
})

test('endless animations pause while the window is unfocused', () => {
  const rule = /:root\[data-unfocused\] :is\(([^)]*)\)\s*\{\s*animation-play-state: paused;/.exec(css)
  expect(rule).not.toBeNull()
  for (const target of ['.shimmer', "[class*='animate-blink']", '.indeterminate']) expect(rule![1]).toContain(target)
})
