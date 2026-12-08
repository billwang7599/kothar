// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import { ExtensionViewer } from './extension-view.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
const sent: ExtensionAction[] = []
beforeEach(() => {
  sent.length = 0
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  delete window.kothar
})

const show = (view: ExtensionView) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <ExtensionViewer view={view} act={(action) => sent.push(action)} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )

const trigger = () => host.querySelector<HTMLButtonElement>('button[aria-label="More for Plan"]')
// The ⋯ opens the shared searchable Actions list (menu.tsx MoreMenu): one flat list, its rows options.
const open = () => {
  act(() => trigger()!.click())
  return [...document.querySelectorAll<HTMLElement>('[role="option"]')]
}

const menu: ExtensionView = {
  type: 'menu',
  label: 'More for Plan',
  items: [
    { label: 'Sort by edited', action: { name: 'sort', value: 'edited' }, checked: true },
    { label: 'Sort by title', action: { name: 'sort', value: 'title' }, checked: false },
    { type: 'divider' },
    { label: 'Import…', action: { name: 'import' }, pick: { kind: 'folder' } },
    { type: 'divider' },
    { label: 'Rename', action: { name: 'rename' } },
    { label: 'Locked', action: { name: 'locked' }, disabled: true },
    { label: 'Delete', action: { name: 'delete' }, danger: true },
  ],
}

test('a menu is one ⋯ button that opens its entries; picking one sends its action', () => {
  show(menu)
  expect(trigger()!.hasAttribute('data-more-button')).toBe(true)
  expect(trigger()!.querySelector('svg')).not.toBeNull()
  const items = open()
  expect(items.map((i) => i.textContent)).toEqual([
    '✓(selected) Sort by edited',
    'Sort by title',
    'Import…',
    'Rename',
    'Locked',
    'Delete',
  ])
  // One flat list, searchable: the extension's dividers go, and danger entries sit last under the list's one divider.
  expect(document.querySelector('[data-actions-search]')).not.toBeNull()
  expect(items[5]!.className).toContain('before:border-t')
  expect(items[2]!.getAttribute('aria-disabled')).toBe('true')
  expect(items[4]!.getAttribute('aria-disabled')).toBe('true')
  expect(items[5]!.className).toContain('text-red')
  act(() => items[2]!.click())
  expect(sent).toEqual([])
  act(() => items[1]!.click())
  expect(sent).toEqual([{ name: 'sort', value: 'title' }])
})

test('in the desktop app a pick entry is drawn and sends the picked path', async () => {
  window.kothar = { pickFolder: async () => '/notes', pickFiles: async () => [] } as unknown as NonNullable<Window['kothar']>
  show(menu)
  const item = open().find((i) => i.textContent === 'Import…')!
  await act(async () => item.click())
  expect(sent).toEqual([{ name: 'import', value: '/notes' }])
})

test('a menu with nothing it can show draws no button', () => {
  show({ type: 'menu', label: 'More for Plan', items: [{ type: 'divider' }] })
  expect(trigger()).toBeNull()
})

test('in a browser tab a menu of only pick entries still draws, its entries disabled', () => {
  show({ type: 'menu', label: 'More for Plan', items: [{ label: 'Import…', action: { name: 'import' }, pick: { kind: 'folder' } }] })
  const items = open()
  expect(items.map((i) => i.textContent)).toEqual(['Import…'])
  expect(items[0]!.getAttribute('aria-disabled')).toBe('true')
})
