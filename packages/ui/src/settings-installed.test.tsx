// @vitest-environment jsdom
// Settings → Extensions lists what's installed from the Marketplace: one Category select (the Marketplace's categories)
// and one Sort by with its direction arrow, both kept for next time.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ExtensionInfo, InstalledItem, WorkFolder } from '@kothar/core/shared'
import { SettingsDialog } from './settings.tsx'
import { installedItems } from './settings/community.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

const workFolder: WorkFolder = { defaultPath: '/garage/work', path: '/garage/work', canSandbox: true }
const extension = (id: string, name: string): ExtensionInfo => ({
  id,
  name,
  description: `${name}.`,
  enabled: false,
  settings: [],
  values: {},
  community: { version: '1.0.0', author: 'Someone', uses: [], source: 'marketplace' },
})
const record = (kind: 'extension' | 'theme', id: string, name: string, installedAt: string, updatedAt: string): InstalledItem => ({
  kind,
  id,
  name,
  version: '1.0.0',
  source: 'marketplace',
  installedAt,
  updatedAt,
})
// Installed in the order Notes, Git, Nord; updated in the order Git, Nord, Notes.
const extensions = [extension('notes', 'Notes'), extension('git', 'Git'), { ...extension('memory', 'Memory'), community: undefined }]
const installed = [
  record('extension', 'notes', 'Notes', '2026-10-01T00:00:00Z', '2026-12-10T00:00:00Z'),
  record('extension', 'git', 'Git', '2026-10-05T00:00:00Z', '2026-10-05T00:00:00Z'),
  record('theme', 'nord', 'Nord', '2026-11-01T00:00:00Z', '2026-11-20T00:00:00Z'),
]

const names = (items: { name: string }[]) => items.map((i) => i.name)

test('installedItems: extensions and themes from the Marketplace, by name, install date or last update, either way', () => {
  expect(names(installedItems(extensions, installed, 'all', { by: 'name', direction: 'asc' }))).toEqual(['Git', 'Nord', 'Notes'])
  expect(names(installedItems(extensions, installed, 'all', { by: 'name', direction: 'desc' }))).toEqual(['Notes', 'Nord', 'Git'])
  expect(names(installedItems(extensions, installed, 'all', { by: 'installed', direction: 'desc' }))).toEqual(['Nord', 'Git', 'Notes'])
  expect(names(installedItems(extensions, installed, 'all', { by: 'installed', direction: 'asc' }))).toEqual(['Notes', 'Git', 'Nord'])
  expect(names(installedItems(extensions, installed, 'all', { by: 'updated', direction: 'desc' }))).toEqual(['Notes', 'Nord', 'Git'])
  expect(names(installedItems(extensions, installed, 'theme', { by: 'name', direction: 'asc' }))).toEqual(['Nord'])
  expect(names(installedItems(extensions, installed, 'extension', { by: 'name', direction: 'asc' }))).toEqual(['Git', 'Notes'])
  // A part of Kothar is never listed; an item with no dates (from before they were kept) sorts as the oldest.
  expect(names(installedItems([...extensions, extension('old', 'Old')], installed, 'all', { by: 'installed', direction: 'asc' }))[0]).toBe('Old')
})

function render() {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <SettingsDialog
              open
              page="extensions"
              openPage={() => {}}
              close={() => {}}
              engines={[]}
              accounts={[]}
              extensions={extensions}
              market={{ catalog: {}, themes: [], installed, marketFailures: {} }}
              modelLists={{ chat: [], workers: [] }}
              workFolder={workFolder}
              chooseWorkFolder={() => {}}
              communityExtensions
              connected
              send={() => {}}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}
const dialog = () => document.querySelector('[role="dialog"]') as HTMLElement
const listed = () =>
  ['Git', 'Nord', 'Notes'].filter((name) => dialog().textContent!.includes(name)).sort(
    (a, b) => dialog().textContent!.indexOf(`${a}`) - dialog().textContent!.indexOf(`${b}`),
  )
const pick = (label: string, option: string) => {
  const select = dialog().querySelector(`[aria-label="${label}"]`) as HTMLButtonElement
  act(() => select.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  act(() => select.click())
  const row = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.replace('✓', '') === option) as HTMLElement
  act(() => {
    row.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
    row.click()
  })
}

test('the list has one Category select and one Sort by, with no Built-in or Community tabs', () => {
  render()
  expect(dialog().querySelectorAll('[role="tablist"]')).toHaveLength(1)
  expect(dialog().querySelector('[aria-label="Category"]')!.textContent).toContain('All categories')
  expect(dialog().querySelector('[role="group"][aria-label="Sort"]')).not.toBeNull()
  expect(listed()).toEqual(['Git', 'Nord', 'Notes'])
  expect(document.getElementById('section-community-hub')!.textContent).not.toContain('Memory')
})

test('picking Themes narrows the list, Sort by and the arrow reorder it, and both are kept for next time', () => {
  render()
  pick('Category', 'Themes')
  expect(listed()).toEqual(['Nord'])
  pick('Category', 'All categories')
  pick('Sort by', 'Last updated')
  expect(listed()).toEqual(['Notes', 'Nord', 'Git'])
  const arrow = dialog().querySelector('[role="group"][aria-label="Sort"] button[data-direction]') as HTMLButtonElement
  expect(arrow.getAttribute('aria-label')).toBe('Newest first')
  act(() => arrow.click())
  expect(listed()).toEqual(['Git', 'Nord', 'Notes'])
  pick('Category', 'Extensions')
  act(() => root.unmount())
  root = createRoot(container)
  render()
  expect(listed()).toEqual(['Git', 'Notes'])
  expect(dialog().querySelector('[aria-label="Category"]')!.textContent).toContain('Extensions')
  expect(dialog().querySelector('[aria-label="Sort by"]')!.textContent).toContain('Last updated')
})

test('MCP servers and Skills point to their own pages instead of listing them here', () => {
  render()
  pick('Category', 'MCP servers')
  expect(dialog().textContent).toContain('MCP servers you add from the Marketplace are on their own page.')
  expect(listed()).toEqual([])
})
