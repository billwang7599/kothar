// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { CountBadge, returnFocus } from './controls.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

test('a count badge is drawn above its button, with a ring the colour of the surface behind', () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  act(() => root.render(<CountBadge count={2} data-test />))
  const badge = host.querySelector<HTMLElement>('[data-test]')!
  expect(badge.className).toMatch(/\bz-10\b/)
  expect(badge.className).toMatch(/\bring-bg\b/)
  act(() => root.render(<CountBadge count={3} on="panel" data-test />))
  expect(host.querySelector('[data-test]')!.className).toMatch(/\bring-panel\b/)
  act(() => root.render(<CountBadge count={0} data-test />))
  expect(host.querySelector('[data-test]')).toBeNull()
  act(() => root.unmount())
  host.remove()
})

test('focus put back after a click is quiet until a key is pressed; after a key it rings', () => {
  const button = document.body.appendChild(document.createElement('button'))
  const other = document.body.appendChild(document.createElement('button'))
  document.dispatchEvent(new Event('pointerdown'))
  returnFocus(button)
  expect(document.activeElement).toBe(button)
  expect(button.dataset.quietFocus).toBe('')
  button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
  expect(button.dataset.quietFocus).toBeUndefined()
  other.focus()
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  returnFocus(button)
  expect(button.dataset.quietFocus).toBeUndefined()
  button.remove()
  other.remove()
})
