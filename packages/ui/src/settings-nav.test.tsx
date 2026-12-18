// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { EngineInfo, ExtensionInfo, WorkersSettings, WorkFolder } from '@kothar/core/shared'
import { MOVED_PAGES, pageOf, SettingsDialog, type SettingsPage } from './settings.tsx'
import { searchSettings, settingsIndex } from './settings/search.ts'
import { shortcutActions, useShortcuts } from './shortcuts.ts'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
let scrolled: string[]
let narrow = false

beforeEach(() => {
  localStorage.clear()
  scrolled = []
  narrow = false
  Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
    scrolled.push(this.id)
  })
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('max-width: 600px') ? narrow : false,
    addEventListener() {},
    removeEventListener() {},
  }))
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

const workFolder: WorkFolder = { defaultPath: '/garage/work', path: '/garage/work', canSandbox: true }
const engine: EngineInfo = { id: 'claude-code', name: 'Claude Code', enabled: true, installed: true, signedIn: true, models: [{ id: 'opus', label: 'Opus' }] }
const workers: WorkersSettings = {
  start: true,
  ownCheckouts: true, pickModels: false,
  limit: 4,
  instructions: { id: 'instructions', label: 'When to start subagents', where: 'instructions', default: 'Delegate.', text: 'Delegate.' },
}
const viewer: ExtensionInfo = {
  id: 'viewer',
  name: 'Viewer',
  description: 'Browse the web.',
  enabled: false,
  settings: [{ key: 'headless', label: 'Hide the viewer window', type: 'boolean', default: true }],
  values: { headless: true },
}
const git: ExtensionInfo = {
  id: 'git',
  name: 'Git',
  description: 'Commits and checks.',
  enabled: true,
  settings: [{ key: 'checkCommands', label: 'Check commands', type: 'text', default: '' }],
  values: { checkCommands: '' },
}
const plain: ExtensionInfo = { id: 'pins', name: 'Pins', description: 'Pins messages.', enabled: true, settings: [], values: {} }
// Extensions lists only what's installed from the Marketplace: these three are, and Usage limits is part of Kothar.
const fromMarket = (extension: ExtensionInfo): ExtensionInfo => ({ ...extension, community: { version: '1.0.0', author: 'Someone', uses: [], source: 'marketplace' } })
const rotation: ExtensionInfo = {
  id: 'account-rotation',
  name: 'Usage limits',
  description: 'Switches accounts at a usage limit.',
  enabled: true,
  alwaysOn: true,
  settings: [{ key: 'switch', label: 'Switch automatically', type: 'boolean', default: false }],
  values: { switch: false },
}
const space = { id: 'shop', name: 'shop', folders: [], files: [] } as unknown as ChatView
const props = {
  engines: [engine],
  accounts: [{ engine: 'claude-code', accounts: [], active: 'default', apiKeys: true }],
  extensions: [fromMarket(viewer), fromMarket(git), fromMarket(plain), rotation],
  communityExtensions: true,
  modelLists: { chat: [{ engine: 'claude-code', model: 'opus' }], workers: [{ engine: 'claude-code', model: 'opus' }] },
  workers,
  workFolder,
  chooseWorkFolder: () => {},
  openSetup: () => {},
  connected: true,
  send: () => {},
}

const frames = () => act(async () => await new Promise((done) => setTimeout(done, 60)))

// The dialog with its page in state, so a row's click, back and the Page select move it.
function Harness({ start, chats = [] }: { start: SettingsPage; chats?: ChatView[] }) {
  const [page, setPage] = useState<SettingsPage>(start)
  return (
    <LazyMotion features={domAnimation} strict>
      <MotionConfig transition={{ duration: 0 }}>
        <Tooltip.Provider>
          <SettingsDialog open page={page} openPage={setPage} close={() => {}} chats={chats} {...props} />
        </Tooltip.Provider>
      </MotionConfig>
    </LazyMotion>
  )
}

const render = (start: SettingsPage, chats?: ChatView[]) => act(() => root.render(<Harness start={start} chats={chats} />))
const dialog = () => document.querySelector('[role="dialog"]') as HTMLElement
const tabs = () => [...dialog().querySelectorAll('[role="tab"]')].map((t) => t.textContent)
const activeTab = () => dialog().querySelector('[role="tab"][data-state="active"]')?.textContent
const heading = () => dialog().querySelector('h2:not(.sr-only)')?.textContent
const click = (el: Element | null) => act(() => (el as HTMLElement).click())

test('the nav has the eight pages and one Extensions entry, and no entry per extension; a part’s page shows only while Kothar has it', () => {
  render('general')
  expect(tabs()).toEqual(['General', 'Appearance', 'Shortcuts', 'Engines', 'Usage', 'Agents', 'Permissions', 'Tools and context', 'Extensions'])
  for (const name of ['Viewer', 'Git', 'Built-in extensions', 'Community extensions']) expect(tabs()).not.toContain(name)
})

test('clicking an extension’s row opens its sub-page, off ones and ones with nothing to set too, and ‹ Extensions goes back with focus on that row', async () => {
  render('extensions')
  // A click on its short line opens it, as a click anywhere on the row does.
  click(document.getElementById('setting-extension-viewer')!.querySelector('[data-row-summary]'))
  await frames()
  expect(heading()).toBe('Viewer')
  expect(activeTab()).toBe('Extensions')
  const back = document.getElementById('settings-back-to-extensions') as HTMLButtonElement
  // An icon from the set, never a text glyph.
  expect(back.textContent).toBe('Extensions')
  expect(back.querySelector('svg')).not.toBeNull()
  expect(document.activeElement).toBe(back)
  click(back)
  await frames()
  expect(heading()).toBe('Extensions')
  expect(document.activeElement?.id).toBe('extension-options-viewer')
  // The name is the row's button, and its › opens it too; Pins has nothing to set and still gets a page.
  click(document.getElementById('setting-extension-pins')!.querySelector('[data-row-chevron]'))
  await frames()
  expect(heading()).toBe('Pins')
})

test('clicking an extension’s switch never opens its page', async () => {
  render('extensions')
  click(document.getElementById('setting-extension-viewer')!.querySelector('[role="switch"]'))
  await frames()
  expect(heading()).toBe('Extensions')
})

test('the Extensions entry leaves a sub-page for the list', () => {
  render('extension:git')
  expect(heading()).toBe('Git')
  click(dialog().querySelector('[role="tab"][data-state="active"]'))
  expect(heading()).toBe('Extensions')
})

test('links to an extension’s setting, and every moved page, land on their page and anchor', async () => {
  render('extension:git#setting-extension-git-checkCommands')
  await frames()
  expect(heading()).toBe('Git')
  expect(scrolled).toContain('setting-extension-git-checkCommands')
  const titles: Record<string, string> = { general: 'General', engines: 'Engines', agents: 'Agents', extensions: 'Extensions' }
  for (const [old, to] of Object.entries(MOVED_PAGES)) {
    scrolled = []
    act(() => root.render(<></>))
    render(old as SettingsPage)
    await frames()
    expect(activeTab(), old).toBe(titles[to.page])
    if ('anchor' in to) expect(scrolled, old).toContain(to.anchor)
  }
  expect(pageOf('community-extensions#section-marketplace')).toEqual({ page: 'extensions', anchor: 'section-marketplace' })
})

test('below 600 px a Page select replaces the nav list and switches pages', async () => {
  narrow = true
  render('general')
  expect(dialog().querySelector('[role="tablist"]')).toBeNull()
  const select = dialog().querySelector('[aria-label="Page"]') as HTMLButtonElement
  expect(select.textContent).toContain('General')
  act(() => select.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  act(() => select.click())
  const option = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === 'Agents') as HTMLElement
  expect([...document.querySelectorAll('[role="option"]')].map((o) => o.textContent?.replace('✓', ''))).toEqual(tabsWide)
  act(() => {
    option.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
    option.click()
  })
  await frames()
  expect(heading()).toBe('Agents')
})
const tabsWide = ['General', 'Appearance', 'Shortcuts', 'Engines', 'Usage', 'Agents', 'Permissions', 'Tools and context', 'Extensions']

test('above 600 px the nav list shows and there is no Page select', () => {
  render('general')
  expect(dialog().querySelector('[role="tablist"]')).not.toBeNull()
  expect(dialog().querySelector('[aria-label="Page"]')).toBeNull()
})

test('Shortcuts is a page of its own, not folded, and ⌘/ is its key; old General links land there', () => {
  render('general')
  expect(document.getElementById('section-shortcuts')).toBeNull()
  act(() => root.unmount())
  root = createRoot(container)
  render('shortcuts')
  const section = document.getElementById('section-shortcuts')!
  expect(section).not.toBeNull()
  expect(section.closest('details')).toBeNull()
  expect(section.querySelector('button[aria-label="Keys for Keyboard shortcuts"]')).not.toBeNull()
  expect(shortcutActions().find((a) => a.id === 'shortcuts')).toMatchObject({ label: 'Keyboard shortcuts', defaultKeys: 'Mod+/', menu: true })
  expect(pageOf('shortcuts')).toEqual({ page: 'shortcuts' })
  expect(pageOf('general#section-shortcuts')).toEqual({ page: 'shortcuts', anchor: 'section-shortcuts' })
  expect(pageOf('general#setting-shortcut-palette')).toEqual({ page: 'shortcuts', anchor: 'setting-shortcut-palette' })
  const fixed = [...section.querySelectorAll('[data-fixed-keys]')].map((group) => group.textContent).join(' ')
  expect(fixed).toContain('Move icon left')
  expect(fixed).toContain('Move icon right')
})

test('⌘/ runs the Keyboard shortcuts action', () => {
  const run = vi.fn()
  function Keys() {
    useShortcuts({ shortcuts: run })
    return null
  }
  act(() => root.render(<Keys />))
  const mac = /Mac/.test(navigator.platform)
  act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', code: 'Slash', metaKey: mac, ctrlKey: !mac, bubbles: true })))
  expect(run).toHaveBeenCalled()
})

test('the shortcut labels say which sidebar and which item', () => {
  const label = (id: string) => shortcutActions().find((a) => a.id === id)?.label
  expect(label('toggleSidebar')).toBe('Show or hide the left sidebar')
  expect(label('toggleContextPanel')).toBe('Show or hide the right sidebar')
  expect(label('jump3')).toBe('Go to the 3rd item in the sidebar')
})

test.each([
  ['dark mode', 'section-theme'],
  ['default subagent model', 'section-worker-models'],
  ['allow commands', 'setting-permission-autoRunCommands'],
  ['work folder', 'setting-work-folder'],
  ['show thinking', 'setting-steps'],
  ['subagent limit', 'setting-workers-limit'],
  ['viewer settings', 'setting-extension-page-viewer'],
  ['usage limit', 'section-usage'],
  ['keyboard', 'section-shortcuts'],
  ['reset', 'setting-shortcuts-reset'],
])('search finds “%s” first', (query, anchor) => {
  const index = settingsIndex({ engines: [engine], extensions: props.extensions, communityExtensions: true })
  expect(searchSettings(index, query)[0]?.anchor).toBe(anchor)
})

test('subagent models show in Agents', () => {
  render('agents')
  const section = document.getElementById('section-worker-models')!
  expect(section).not.toBeNull()
  expect(section.querySelector('ol[aria-label="Subagents models"]')?.textContent).toContain('Opus')
  expect(section.querySelector('ol[aria-label="Chat models"]')).toBeNull()
})

test('Engines › Accounts has no row for switching accounts: that’s a Marketplace extension, with its own page', () => {
  render('engines')
  expect(document.getElementById('setting-account-rotation')).toBeNull()
  expect(document.getElementById('section-accounts')?.textContent).not.toContain('Usage limits')
})

test('the Setup row shows only until first run is done, and search finds it by Get started too', () => {
  render('engines')
  expect(document.getElementById('setting-setup')).not.toBeNull()
  expect(searchSettings(settingsIndex({ engines: [engine], extensions: [] }), 'get started').map((e) => e.anchor)).toContain('setting-setup')
  act(() => root.render(<></>))
  render('engines', [space])
  expect(document.getElementById('setting-setup')).toBeNull()
  expect(searchSettings(settingsIndex({ engines: [engine], extensions: [], setUp: true }), 'get started').map((e) => e.anchor)).not.toContain('setting-setup')
})
