// @vitest-environment jsdom
// Settings' list in groups: small headings, a quiet icon per page, and / to search.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ExtensionInfo, WorkFolder } from '@kothar/core/shared'
import { drawsIcon } from './panel-icons.tsx'
import { groupPages, SettingsDialog, SETTINGS_PAGES, type SettingsPage } from './settings.tsx'
import { PAGE_ICONS, SETTINGS_GROUPS, SETTINGS_PAGE_LIST } from './settings/page-list.ts'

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
const part = (id: string, name: string): ExtensionInfo => ({ id, name, description: `${name}.`, enabled: true, alwaysOn: true, settings: [], values: {} })
const parts = [part('memory', 'Memory'), part('plan', 'Plan'), part('skills', 'Skills'), part('mcp', 'MCP servers'), part('browser', 'Browser')]

const render = (page: SettingsPage = 'general') =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <SettingsDialog
              open
              page={page}
              openPage={() => {}}
              close={() => {}}
              engines={[]}
              accounts={[]}
              extensions={parts}
              modelLists={{ chat: [], workers: [] }}
              workFolder={workFolder}
              chooseWorkFolder={() => {}}
              connected
              send={() => {}}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
const dialog = () => document.querySelector('[role="dialog"]') as HTMLElement
const search = () => dialog().querySelector('input[aria-label="Search settings"]') as HTMLInputElement

test('every page sits in exactly one group, in the order the palette lists them, with an icon Kothar draws', () => {
  const grouped = SETTINGS_GROUPS.flatMap((g) => g.pages)
  expect(grouped).toEqual(SETTINGS_PAGE_LIST.map((p) => p.id))
  expect(new Set(grouped).size).toBe(grouped.length)
  expect(SETTINGS_PAGES).toEqual(SETTINGS_PAGE_LIST)
  for (const page of SETTINGS_PAGE_LIST) expect(drawsIcon(PAGE_ICONS[page.id]), page.id).toBe(true)
  expect(SETTINGS_GROUPS.length).toBeGreaterThanOrEqual(3)
  expect(SETTINGS_GROUPS.filter((g) => !g.folded).length).toBeLessThanOrEqual(4)
  expect(SETTINGS_GROUPS.filter((g) => g.folded).map((g) => g.title)).toEqual(['More'])
})

test('a page no group names goes under Installed, and a group with no pages goes', () => {
  const groups = groupPages([{ id: 'general' }, { id: 'extension:counter' }, { id: 'plan' }])
  expect(groups.map((g) => [g.title, g.pages.map((p) => p.id)])).toEqual([
    ['App', ['general']],
    ['Installed', ['extension:counter']],
    ['More', ['plan']],
  ])
})

test('Installed has a heading only once an extension is installed: the Marketplace row alone is not an installed extension', () => {
  const heading = (ids: string[]) => groupPages(ids.map((id) => ({ id }))).map((g) => [g.title, g.heading])
  expect(heading(['general', 'marketplace'])).toEqual([['App', true], ['Installed', false]])
  expect(heading(['general', 'marketplace', 'extension:counter'])).toEqual([['App', true], ['Installed', true]])
})

test('with nothing installed the nav shows no Installed heading, and the Marketplace row stays last, apart from Features', () => {
  render()
  const list = dialog().querySelector('[role="tablist"]')!
  expect(document.getElementById('settings-group-installed')).toBeNull()
  expect(list.textContent).not.toContain('Installed')
  const last = list.querySelector('[data-settings-group="settings-group-installed"]')!
  expect(last.className).toContain('mt-12')
  const marketplace = last.querySelector('[role="tab"]')!
  expect(marketplace.textContent).toBe('Marketplace')
  // No heading to name, so no description pointing at one that isn't there.
  expect(marketplace.hasAttribute('aria-describedby')).toBe(false)
})

test('the tablist holds only tabs, so screen readers find them; each tab names its group as its description', () => {
  render()
  const list = dialog().querySelector('[role="tablist"]')!
  expect(list.querySelector('[role="group"]')).toBeNull()
  const general = [...list.querySelectorAll('[role="tab"]')].find((t) => t.textContent === 'General')!
  expect(document.getElementById(general.getAttribute('aria-describedby')!)!.textContent).toBe('App')
})

test('the list shows each group under a small heading, each page with a quiet icon and its capitalised title', () => {
  render()
  const list = dialog().querySelector('[role="tablist"]')!
  const groups = [...list.querySelectorAll('[data-settings-group]')]
  // Installed has no heading here: nothing is installed, so its only row is the Marketplace.
  expect(groups.map((g) => document.getElementById(g.getAttribute('data-settings-group')!)?.textContent)).toEqual(['App', 'Agents', 'Features', undefined])
  expect(groups.map((g) => [...g.querySelectorAll('[role="tab"]')].map((t) => t.textContent))).toEqual([
    ['General', 'Appearance', 'Paired devices'],
    ['Engines', 'Usage', 'Agents', 'Permissions'],
    ['Memory', 'Skills', 'MCP servers', 'Browser'],
    ['Marketplace'],
  ])
  // The heading is a label-k kicker, never a tab arrows land on.
  expect(document.getElementById('settings-group-features')!.className).toContain('label-k')
  for (const tab of list.querySelectorAll('[role="tab"]')) {
    const icon = tab.querySelector('svg')!
    expect(icon).not.toBeNull()
    expect(icon.getAttribute('stroke')).toBe('currentColor')
    expect(icon.getAttribute('class')).not.toContain('accent')
  }
})

test('/ focuses Settings search from the list, but types a / into a text field', () => {
  render()
  const tab = dialog().querySelector('[role="tab"]') as HTMLButtonElement
  tab.focus()
  act(() => void tab.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true })))
  expect(document.activeElement).toBe(search())
  expect(search().getAttribute('aria-keyshortcuts')).toBe('/')
  expect(dialog().querySelector('[data-search-key]')!.textContent).toBe('/')
  // In a text field, / is just a character: nothing moves and nothing is held back.
  const field = document.createElement('input')
  dialog().querySelector('[role="tabpanel"]')!.appendChild(field)
  field.focus()
  const typed = new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true })
  act(() => void field.dispatchEvent(typed))
  expect(typed.defaultPrevented).toBe(false)
  expect(document.activeElement).toBe(field)
  field.remove()
  // With ⌘ (⌘/ is Shortcuts), it's not the search key either.
  tab.focus()
  const withMod = new KeyboardEvent('keydown', { key: '/', metaKey: true, bubbles: true, cancelable: true })
  act(() => void tab.dispatchEvent(withMod))
  expect(withMod.defaultPrevented).toBe(false)
})
