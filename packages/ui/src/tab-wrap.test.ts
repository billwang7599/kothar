// @vitest-environment jsdom
import { afterEach, expect, test } from 'vitest'
import { tabStops, wrapTabAtEnds } from './tab-wrap.ts'

let stop: (() => void) | undefined
afterEach(() => {
  stop?.()
  document.body.innerHTML = ''
})

const page = () => {
  document.body.innerHTML = `
    <button id="first">Space</button>
    <button disabled>Send</button>
    <input type="hidden" />
    <span tabindex="-1">skip</span>
    <div inert><button>behind a dialog</button></div>
    <textarea id="box"></textarea>
    <button id="last">Mode</button>`
  stop = wrapTabAtEnds()
}
const press = (id: string, shift = false) => {
  const el = document.getElementById(id)!
  el.focus()
  const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: shift, bubbles: true, cancelable: true })
  el.dispatchEvent(event)
  return event
}

test('Tab stops leave out what Tab skips: disabled, hidden, tabindex -1, inert', () => {
  page()
  expect(tabStops().map((el) => el.id)).toEqual(['first', 'box', 'last'])
})

test('Tab past the last control goes to the first, and Shift+Tab before the first to the last', () => {
  page()
  expect(press('last').defaultPrevented).toBe(true)
  expect(document.activeElement!.id).toBe('first')
  expect(press('first', true).defaultPrevented).toBe(true)
  expect(document.activeElement!.id).toBe('last')
})

test('in the middle, and when a dialog took the key first, Tab is left alone', () => {
  page()
  expect(press('box').defaultPrevented).toBe(false)
  expect(press('first').defaultPrevented).toBe(false)
  document.addEventListener('keydown', (e) => e.preventDefault(), { capture: true, once: true })
  expect(press('last').defaultPrevented).toBe(true)
  expect(document.activeElement!.id).toBe('last')
})
