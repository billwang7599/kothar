// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { FULL_DISK_ACCESS_HINT, FullDiskAccessSection, type FullDiskAccess } from './settings/full-disk-access.tsx'
import { ANCHORS } from './settings/search.ts'
import { searchSettings, settingsIndex } from './settings/search-index.ts'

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
  delete window.kothar
})

const bridge = (statuses: FullDiskAccess[]) => {
  const status = vi.fn(async () => statuses.shift() ?? 'unknown')
  const open = vi.fn()
  window.kothar = { fullDiskAccess: { status, open } } as unknown as NonNullable<Window['kothar']>
  return { status, open }
}

const flush = () => act(async () => {})
const row = () => document.getElementById(ANCHORS.fullDiskAccess)

test('hidden without the desktop bridge (a browser tab, an unpackaged or non-Mac app)', () => {
  act(() => root.render(<Tooltip.Provider><FullDiskAccessSection /></Tooltip.Provider>))
  expect(container.textContent).toBe('')
})

test('shows whether Full Disk Access is on, and opens System Settings', async () => {
  const { open } = bridge(['off'])
  act(() => root.render(<Tooltip.Provider><FullDiskAccessSection /></Tooltip.Provider>))
  await flush()
  expect(row()?.textContent).toContain('Full Disk Access')
  expect(row()?.textContent).toContain('Off')
  expect(row()?.querySelector('[data-row-hint]')?.textContent).toBe(FULL_DISK_ACCESS_HINT)
  const button = [...row()!.querySelectorAll('button')].find((b) => b.textContent === 'Open System Settings…')!
  act(() => button.click())
  expect(open).toHaveBeenCalledOnce()
})

test('checks again when the window comes back to the front', async () => {
  const { status } = bridge(['off', 'on'])
  act(() => root.render(<Tooltip.Provider><FullDiskAccessSection /></Tooltip.Provider>))
  await flush()
  expect(row()?.textContent).toContain('Off')
  act(() => void dispatchEvent(new Event('focus')))
  await flush()
  expect(status).toHaveBeenCalledTimes(2)
  expect(row()?.textContent).toContain('On')
})

test('says Unknown when the check fails', async () => {
  window.kothar = {
    fullDiskAccess: { status: async () => Promise.reject(new Error('no')), open: () => {} },
  } as unknown as NonNullable<Window['kothar']>
  act(() => root.render(<Tooltip.Provider><FullDiskAccessSection /></Tooltip.Provider>))
  await flush()
  expect(row()?.textContent).toContain('Unknown')
})

test('search finds it only where the row shows', () => {
  const index = () => settingsIndex({ engines: [], extensions: [] })
  expect(searchSettings(index(), 'full disk').map((e) => e.anchor)).not.toContain(ANCHORS.fullDiskAccess)
  bridge(['off'])
  for (const query of ['full disk', 'documents prompt', 'privacy']) {
    expect(searchSettings(index(), query)[0]?.anchor).toBe(ANCHORS.fullDiskAccess)
  }
})
