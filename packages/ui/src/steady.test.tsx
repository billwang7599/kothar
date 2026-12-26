// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Steady } from './steady.tsx'

// jsdom has no layout: that nothing moves is measured in a browser (scripts/check-squeeze.mjs). This holds what the
// room is made of.
let root: Root
let container: HTMLElement
beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})
const draw = (node: React.ReactNode) => {
  act(() => root.render(node))
  return container.firstElementChild as HTMLElement
}

test('a status keeps a line of room while it says nothing, and is one live region throughout', () => {
  const empty = draw(<Steady status>{''}</Steady>)
  expect(empty.className).toContain('min-h-[1lh]')
  expect([empty.getAttribute('role'), empty.getAttribute('aria-live'), empty.textContent]).toEqual(['status', 'polite', ''])
  expect(draw(<Steady status>Saved</Steady>)).toBe(empty)
  expect(empty.textContent).toBe('Saved')
})

test("the room for other words is CSS's, so nobody finds or hears them twice", () => {
  const label = draw(<Steady room={['Updating…', 'Try again']}>Update</Steady>)
  expect([label.dataset.room, label.dataset.roomToo, label.textContent]).toEqual(['Updating…', 'Try again', 'Update'])
  expect(label.className).toContain('steady-room')
  expect(label.getAttribute('role')).toBeNull()
})

test("a button that's there only sometimes leaves a button's room, and no button", () => {
  const place = draw(<Steady button room="Reset to default">{false}</Steady>)
  expect(place.className).toContain('before:h-24')
  expect([place.textContent, place.querySelector('button')]).toEqual(['', null])
})
