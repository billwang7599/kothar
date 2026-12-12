// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import { ExtensionViewer } from './extension-view.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const show = (view: ExtensionView, acted: ExtensionAction[] = []) =>
  act(() =>
    root.render(
      <Tooltip.Provider delayDuration={0}>
        <ExtensionViewer view={view} act={(a) => acted.push(a)} />
      </Tooltip.Provider>,
    ),
  )

const notice = () => container.querySelector<HTMLElement>('[data-notice]')!

test('a notice is the shared Callout in its tone, with its buttons at the end', () => {
  const acted: ExtensionAction[] = []
  show(
    { type: 'notice', tone: 'warning', text: 'Sign in to use it', buttons: [{ type: 'button', label: 'Sign in', variant: 'primary', action: { name: 'signin', value: 'notion' } }] },
    acted,
  )
  expect(notice().getAttribute('role')).toBe('status')
  expect(notice().className).toContain('bg-warning-bg')
  // The tone's dot is on, and there are no pulsing dots.
  expect(notice().className).toContain('before:rounded-full')
  expect(notice().querySelector('[aria-label="Working"]')).toBeNull()
  expect(notice().textContent).toContain('Sign in to use it')
  act(() => notice().querySelector('button')!.click())
  expect(acted).toEqual([{ name: 'signin', value: 'notion' }])
})

test('a busy notice swaps its dot for the pulsing dots and shows how long it has waited', () => {
  show({ type: 'notice', tone: 'info', busy: true, since: Date.now() - 5000, text: 'Waiting for your browser…' })
  expect(notice().className).not.toContain('before:rounded-full')
  expect(notice().querySelector('[aria-label="Working"]')).not.toBeNull()
  expect(notice().textContent).toMatch(/Waiting for your browser….*\d/)
})

test('a new state is a new notice, so it rises in again; the same state keeps its element', () => {
  show({ type: 'notice', tone: 'warning', text: 'Sign in to use it' })
  const first = notice()
  show({ type: 'notice', tone: 'warning', text: 'Sign in to use it' })
  expect(notice()).toBe(first)
  show({ type: 'notice', tone: 'info', busy: true, text: 'Waiting for your browser…' })
  expect(notice()).not.toBe(first)
  const waiting = notice()
  show({ type: 'notice', tone: 'error', text: 'Signing in took too long.' })
  expect(notice()).not.toBe(waiting)
  expect(notice().className).toContain('bg-error-bg')
})
