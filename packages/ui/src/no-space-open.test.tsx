// @vitest-environment jsdom
// The window with no space open (after setup's New space was cancelled, say): one line saying so, one quiet line on
// what a space is, and New space…, the one action that makes one.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { NO_SPACE, NoSpaceOpen } from './no-space-open.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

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

const buttons = () => [...container.querySelectorAll('button')]

test('loaded with no space open: the line, a calm hint, and New space… as its one action', () => {
  const newSpace = vi.fn()
  act(() => root.render(<NoSpaceOpen loaded connected newSpace={newSpace} />))
  expect(container.querySelector('strong')?.textContent).toBe(NO_SPACE.title)
  expect(container.querySelector('p')?.textContent).toBe(NO_SPACE.hint)
  expect(buttons().map((b) => b.textContent)).toEqual(['New space…'])
  act(() => buttons()[0]!.click())
  expect(newSpace).toHaveBeenCalledOnce()
})

test('still loading or connecting: just says so, with no hint or button', () => {
  act(() => root.render(<NoSpaceOpen loaded={false} connected newSpace={() => {}} />))
  expect(container.textContent).toBe('Loading…')
  act(() => root.render(<NoSpaceOpen loaded={false} connected={false} newSpace={() => {}} />))
  expect(container.textContent).toBe('Connecting to the core…')
  expect(buttons()).toHaveLength(0)
})

test('offline once loaded, New space… waits for the core', () => {
  act(() => root.render(<NoSpaceOpen loaded connected={false} newSpace={() => {}} />))
  expect(buttons()[0]!.disabled).toBe(true)
})
