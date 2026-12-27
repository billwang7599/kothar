// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import type { ClientMessage, ExtensionInfo, UpgradeInfo } from '@kothar/core/shared'
import { UpgradeNotice, upgradeStatus } from './upgrade-notice.tsx'
import { UpgradeSection } from './settings/upgrade-section.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const memory = (upgrade: UpgradeInfo): ExtensionInfo => ({ id: 'memory', name: 'Memory', description: '', enabled: true, settings: [], values: {}, upgrade })

function draw(node: (send: (m: ClientMessage) => void) => React.ReactNode) {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const sent: ClientMessage[] = []
  const send = (m: ClientMessage) => void sent.push(m)
  act(() => root.render(node(send)))
  const click = (label: string) => act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === label)!.click())
  const labels = () => [...host.querySelectorAll('button')].map((b) => b.textContent)
  const redraw = (next: (send: (m: ClientMessage) => void) => React.ReactNode) => act(() => root.render(next(send)))
  return { host, sent, click, labels, redraw, done: () => (act(() => root.unmount()), host.remove()) }
}
const actions = (sent: ClientMessage[]) => sent.flatMap((m) => (m.type === 'extension.upgrade' ? [m.action] : []))

test('the tab offers a waiting update like the app does: Update runs it, Not now mutes that version', () => {
  const available = memory({ status: 'available', version: 1, title: 'Sort Learned rules into topics' })
  const t = draw((send) => <UpgradeNotice extension={available} connected send={send} />)
  expect(t.host.textContent).toContain('Update available: Sort Learned rules into topics')
  expect(t.labels()).toEqual(['Update', 'Not now'])
  t.click('Update')
  t.click('Not now')
  expect(actions(t.sent)).toEqual(['run', 'decline'])
  // Muted: gone from the tab.
  t.redraw((send) => <UpgradeNotice extension={memory({ status: 'available', version: 1, title: 'Sort', muted: true })} connected send={send} />)
  expect(t.host.querySelector('[data-upgrade-notice]')).toBeNull()
  t.done()
})

test('Settings always keeps Update until it’s done, muted or not, and says up to date after', () => {
  const t = draw((send) => <UpgradeSection extension={memory({ status: 'available', version: 1, title: 'Sort Learned rules into topics', muted: true })} connected send={send} />)
  expect(t.host.textContent).toContain('Update available: Sort Learned rules into topics')
  t.click('Update')
  expect(actions(t.sent)).toEqual(['run'])
  t.redraw((send) => <UpgradeSection extension={memory({ status: 'current' })} connected send={send} />)
  expect(t.host.textContent).toContain('Up to date')
  expect(t.labels()).toEqual([])
  t.done()
})

test('"Updated" offers Undo and OK, and tells the core once that a window showed it', () => {
  const done = memory({ status: 'done', title: 'Learned rules sorted into topics', undo: true })
  const t = draw((send) => <UpgradeNotice extension={done} connected send={send} />)
  expect(t.host.textContent).toContain('Updated: Learned rules sorted into topics')
  expect(t.labels()).toEqual(['Undo', 'OK'])
  t.redraw((send) => <UpgradeNotice extension={{ ...done }} connected send={send} />)
  expect(actions(t.sent)).toEqual(['seen'])
  t.click('Undo')
  t.click('OK')
  expect(actions(t.sent)).toEqual(['seen', 'undo', 'dismiss'])
  t.done()
})

test('a failed update says why, with Try again', () => {
  const t = draw((send) => <UpgradeNotice extension={memory({ status: 'failed', version: 1, title: 'Sort', error: 'Rate limited' })} connected send={send} />)
  expect(t.host.textContent).toContain('Couldn’t update: Rate limited')
  expect(t.labels()).toEqual(['Try again', 'Not now'])
  expect(upgradeStatus({ status: 'running', title: 'Sort', progress: '2 of 5 spaces' })).toBe('Updating: Sort (2 of 5 spaces)…')
  t.done()
})
