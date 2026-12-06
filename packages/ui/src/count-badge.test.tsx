// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { CountBadge, returnFocus } from './controls.tsx'
import { InboxButton } from './inbox-badge.tsx'
import { setWaiting } from './inbox.ts'
import { Tooltip } from 'radix-ui'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

test('a count badge is drawn above its button, with a ring the colour of the surface behind', () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  act(() => setWaiting(2))
  act(() => root.render(<Tooltip.Provider><InboxButton /></Tooltip.Provider>))
  const badge = host.querySelector<HTMLElement>('[data-inbox-count]')!
  const button = host.querySelector<HTMLElement>('[data-inbox-button] button')!
  // The button used to sit at z-20 over its own badge, covering all but a sliver of it.
  expect(button.className).not.toMatch(/\bz-\d/)
  expect(badge.className).toMatch(/\bz-10\b/)
  expect(badge.className).toMatch(/\bring-bg\b/)
  act(() => root.render(<CountBadge count={3} on="panel" data-test />))
  expect(host.querySelector('[data-test]')!.className).toMatch(/\bring-panel\b/)
  act(() => root.render(<CountBadge count={0} data-test />))
  expect(host.querySelector('[data-test]')).toBeNull()
  act(() => root.unmount())
  act(() => setWaiting(0))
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
