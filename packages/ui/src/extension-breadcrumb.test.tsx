// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ExtensionAction } from '@kothar/extension-api'
import { Tooltip } from 'radix-ui'
import { Breadcrumb, goesUp } from './extension-breadcrumb.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
beforeEach(() => {
  host = document.createElement('div')
  host.setAttribute('role', 'dialog')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function show(up: boolean) {
  const acts: ExtensionAction[] = []
  const items = up ? [{ label: 'Whole chat', action: { name: 'crumb', value: 0 } }, { label: '#0–1023' }] : [{ label: 'Whole chat' }]
  act(() =>
    root.render(
      <Tooltip.Provider>
        <Breadcrumb node={{ type: 'breadcrumb', label: 'Where you are', items, ...(up && { up: { name: 'up' } }) }} act={(a) => acts.push(a)} />
        <button type="button">elsewhere in the popup</button>
        <input aria-label="a field" />
      </Tooltip.Provider>,
    ),
  )
  return acts
}
const press = (el: Element, key: string) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  act(() => void el.dispatchEvent(event))
  return event
}

test('Esc closes the popup at any depth; Backspace and ⌘↑ go one level up (KB-01)', () => {
  expect(goesUp({ key: 'Escape', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false })).toBe(false)
  expect(goesUp({ key: 'Backspace', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false })).toBe(true)
  expect(goesUp({ key: 'ArrowUp', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, true)).toBe(true)
  const acts = show(true)
  const button = host.querySelector('button:not([aria-label])')!
  // Esc deep in the path is left to the popup, which closes.
  const esc = press(button, 'Escape')
  expect(acts).toEqual([])
  expect(esc.defaultPrevented).toBe(false)
  // Backspace goes up, and is taken here.
  const back = press(button, 'Backspace')
  expect(acts).toEqual([{ name: 'up' }])
  expect(back.defaultPrevented).toBe(true)
  // Typing in a field keeps its Backspace.
  press(host.querySelector('input')!, 'Backspace')
  expect(acts).toHaveLength(1)
})

test('at the top Esc closes the popup as before', () => {
  const acts = show(false)
  const esc = press(host.querySelector('button')!, 'Escape')
  expect(acts).toEqual([])
  expect(esc.defaultPrevented).toBe(false)
})
