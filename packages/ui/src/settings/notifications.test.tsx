// @vitest-environment jsdom
// Settings → General → Notifications: when the browser blocks them, a quiet line under the switch says so.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { setNotificationPref } from '../notifications.ts'
import { NotificationsSection } from './notifications.tsx'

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
  vi.unstubAllGlobals()
  setNotificationPref('enabled', true)
})

const show = () => act(() => root.render(<Tooltip.Provider><NotificationsSection /></Tooltip.Provider>))

test('blocked by the browser: a muted line under the switch with Allow…, no button beside the switch', () => {
  const requestPermission = vi.fn(async () => 'granted')
  vi.stubGlobal('Notification', { permission: 'default', requestPermission })
  setNotificationPref('enabled', true)
  show()
  const row = document.getElementById('setting-notifications')!
  const controls = row.querySelector('[data-row-controls]')!
  expect(controls.querySelectorAll('button:not([role="switch"])')).toHaveLength(0)
  const line = row.querySelector('[data-notify-blocked]')!
  // The row's description: a muted line under the name, so the switch stays centred beside both.
  expect(line.closest('[data-row-description]')!.className).toContain('text-muted')
  expect(line.textContent).toBe('Your browser blocks them. Allow…')
  act(() => line.querySelector('button')!.click())
  expect(requestPermission).toHaveBeenCalled()
})

test('allowed, or switched off: no line', () => {
  vi.stubGlobal('Notification', { permission: 'granted', requestPermission: vi.fn() })
  show()
  expect(document.querySelector('[data-notify-blocked]')).toBeNull()
  act(() => root.unmount())
  root = createRoot(container)
  vi.stubGlobal('Notification', { permission: 'default', requestPermission: vi.fn() })
  setNotificationPref('enabled', false)
  show()
  expect(document.querySelector('[data-notify-blocked]')).toBeNull()
})
