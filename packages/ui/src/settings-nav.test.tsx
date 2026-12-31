// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { EngineInfo, ExtensionInfo, WorkersSettings, WorkFolder } from '@kothar/core/shared'
import { ROW_SELECTED } from './row-states.ts'
import { ACTIVE_PAGE, MOVED_PAGES, pageOf, SettingsDialog, type SettingsPage } from './settings.tsx'
import { searchSettings, settingsIndex } from './settings/search-index.ts'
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
  openMarketplace: () => {},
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
// A tab opens on the press, as Radix's do.
const press = (el: Element | null) => act(() => void (el as HTMLElement).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })))

test('the nav has the seven pages most people use, then each installed extension by name under Installed; a part’s page shows only while Kothar has it', () => {
  render('general')
  expect(tabs()).toEqual(tabsWide)
  for (const name of ['Extensions', 'Usage limits', 'Built-in extensions', 'Community extensions']) expect(tabs()).not.toContain(name)
  const installed = dialog().querySelector('[data-settings-group="settings-group-installed"]')!
  expect([...installed.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual(['Marketplace', 'Git', 'Pins', 'Viewer'])
})

// The current page looks like the sidebar's open row (lifted, accent edge), not like the grey hover wash that glides
// under the rows, so the user keeps their place while the pointer moves down the list.
test('the current page takes the open-row look, and the hover wash stays the flat half grey', () => {
  const selected = ROW_SELECTED.split(' ').filter((c) => !c.startsWith('text-'))
  expect(ACTIVE_PAGE.split(' ')).toEqual(selected.map((c) => `data-[state=active]:${c}`))
  render('engines')
  const current = dialog().querySelector('[role="tab"][data-state="active"]')!
  for (const c of ACTIVE_PAGE.split(' ')) expect(current.classList).toContain(c)
  expect(current.className).not.toContain('data-[state=active]:bg-raised')
  const wash = dialog().querySelector('[data-settings-nav] > span')!
  expect(wash.classList).toContain('bg-raised/50')
  expect(wash.classList).not.toContain('bg-raised')
})

test('clicking an installed row opens that extension’s page, off ones and ones with nothing to set too, with no ‹ back', async () => {
  render('general')
  press(dialog().querySelector('[data-installed-row="viewer"]'))
  await frames()
  expect(heading()).toBe('Viewer')
  expect(activeTab()).toBe('Viewer')
  expect(dialog().querySelector('[role="switch"][aria-label="Viewer on"]')).not.toBeNull()
  expect(document.getElementById('settings-back-to-extensions')).toBeNull()
  // Pins has nothing to set and still gets a page.
  press(dialog().querySelector('[data-installed-row="pins"]'))
  await frames()
  expect(heading()).toBe('Pins')
})

test('arrow keys move from the pages onto the installed rows and between them', async () => {
  render('permissions')
  const from = dialog().querySelector('[role="tab"][data-state="active"]') as HTMLElement
  from.focus()
  act(() => void from.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  await frames()
  expect(document.activeElement?.textContent).toBe('Marketplace')
  act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  await frames()
  expect(document.activeElement?.textContent).toBe('Git')
})

test('old links to Extensions land on the Marketplace page, and to an extension’s row on its page', async () => {
  render('extensions')
  await frames()
  expect(activeTab()).toBe('Marketplace')
  expect(scrolled).toContain('section-community-hub')
  act(() => root.render(<></>))
  render('extensions#setting-extension-git')
  await frames()
  expect(activeTab()).toBe('Git')
  act(() => root.render(<></>))
  render('extensions#section-marketplace')
  await frames()
  expect(activeTab()).toBe('Marketplace')
  expect(scrolled).toContain('section-marketplace')
})

test('links to an extension’s setting, and every moved page, land on their page and anchor', async () => {
  render('extension:git#setting-extension-git-checkCommands')
  await frames()
  expect(heading()).toBe('Git')
  expect(scrolled).toContain('setting-extension-git-checkCommands')
  const titles: Record<string, string> = { general: 'General', engines: 'Engines', agents: 'Agents', marketplace: 'Marketplace' }
  for (const [old, to] of Object.entries(MOVED_PAGES)) {
    scrolled = []
    act(() => root.render(<></>))
    render(old as SettingsPage)
    await frames()
    expect(activeTab(), old).toBe(titles[to.page])
    if ('anchor' in to) expect(scrolled, old).toContain(to.anchor)
  }
  expect(pageOf('community-extensions#section-marketplace')).toEqual({ page: 'marketplace', anchor: 'section-marketplace' })
})

const moreButton = () => [...dialog().querySelectorAll('[data-settings-nav] button')].find((b) => b.textContent === 'More') as HTMLButtonElement
const isOpen = () => moreButton().getAttribute('aria-expanded') === 'true'

test('More holds the pages few people need: shut at first, and as the user left it from then on', () => {
  localStorage.clear()
  render('general')
  expect(isOpen()).toBe(false)
  expect(tabs()).toEqual(tabsWide)
  act(() => moreButton().click())
  expect(isOpen()).toBe(true)
  expect(tabs()).toEqual([...tabsWide, 'Shortcuts', 'Tools and context'])
  // A tablist may hold only tabs, so the button is in neither.
  expect(moreButton().closest('[role="tablist"]')).toBeNull()
  act(() => root.render(<></>))
  render('general')
  expect(isOpen()).toBe(true)
  act(() => moreButton().click())
  act(() => root.render(<></>))
  render('general')
  expect(isOpen()).toBe(false)
})

test('a link, ⌘/ or search to a page under More opens it for that visit only; shut there, the page keeps its row', async () => {
  localStorage.clear()
  render('shortcuts')
  await frames()
  expect(isOpen()).toBe(true)
  expect(activeTab()).toBe('Shortcuts')
  act(() => moreButton().click())
  expect(isOpen()).toBe(false)
  // Once the other row has glided shut.
  await vi.waitFor(() => expect(tabs()).toEqual([...tabsWide, 'Shortcuts']))
  expect(activeTab()).toBe('Shortcuts')
  act(() => root.render(<></>))
  localStorage.clear()
  render('tools')
  expect(isOpen()).toBe(true)
  press([...dialog().querySelectorAll('[role="tab"]')].find((t) => t.textContent === 'General')!)
  await frames()
  expect(heading()).toBe('General')
  expect(isOpen()).toBe(false)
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
  expect([...document.querySelectorAll('[role="option"]')].map((o) => o.textContent?.replace('✓', ''))).toEqual([...tabsWide, 'Shortcuts', 'Tools and context'])
  // The same groups as the wide list, as headings.
  const headings = [...document.querySelectorAll('[role="listbox"] [role="group"]')].map((g) => document.getElementById(g.getAttribute('aria-labelledby') ?? '')?.textContent)
  expect(headings).toEqual(['App', 'Agents', 'Installed', 'More'])
  act(() => {
    option.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
    option.click()
  })
  await frames()
  expect(heading()).toBe('Agents')
})
const tabsWide = ['General', 'Appearance', 'Paired devices', 'Engines', 'Usage', 'Agents', 'Permissions', 'Marketplace', 'Git', 'Pins', 'Viewer']

test('above 600 px the nav list shows and there is no Page select', () => {
  render('general')
  expect(dialog().querySelector('[role="tablist"]')).not.toBeNull()
  expect(dialog().querySelector('[aria-label="Page"]')).toBeNull()
})

test('Shortcuts is a page of its own, its rows not folded, and ⌘/ is its key; old General links land there', () => {
  render('general')
  expect(document.getElementById('section-shortcuts')).toBeNull()
  act(() => root.unmount())
  root = createRoot(container)
  render('shortcuts')
  const section = document.getElementById('section-shortcuts')!
  expect(section).not.toBeNull()
  expect(section.closest('details')).toBeNull()
  // The button says its keys too, not only whose they are.
  const spoken = section.querySelector('button[aria-label^="Keys for Keyboard shortcuts: "]')!
  expect(spoken.getAttribute('aria-label')).toBe(`Keys for Keyboard shortcuts: ${spoken.textContent}`)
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

test('the shortcut labels say which sidebar and which space', () => {
  const label = (id: string) => shortcutActions().find((a) => a.id === id)?.label
  expect(label('toggleSidebar')).toBe('Show or hide the left sidebar')
  expect(label('toggleContextPanel')).toBe('Show or hide the right sidebar')
  expect(label('jump3')).toBe('Go to the 2nd space in the sidebar')
})

test.each([
  ['dark mode', 'section-theme'],
  ['default subagent model', 'setting-models-workers'],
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

test('Engines shows the Chat list; the other lists wait under More, and Agents links to the subagents’ one', async () => {
  render('engines')
  const more = () => dialog().querySelector('details[data-advanced="engines"]')!
  expect(document.getElementById('setting-models-chat')!.closest('details')).toBeNull()
  expect(more().contains(document.getElementById('setting-models-workers'))).toBe(true)
  // A list with models of its own is named in view, as it's a choice that costs usage.
  expect(dialog().querySelector('[data-other-models]')!.textContent).toContain('Subagents: Opus')
  expect(more().contains(dialog().querySelector('[data-other-models]'))).toBe(false)
  act(() => root.render(<></>))
  render('agents')
  act(() => [...document.getElementById('section-worker-models')!.querySelectorAll('button')].find((b) => b.textContent === 'Open…')!.click())
  await frames()
  expect(heading()).toBe('Engines')
  expect(scrolled).toContain('setting-models-workers')
  expect((more() as HTMLDetailsElement).open).toBe(true)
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

test('the list of pages is as much wider as the text is larger, so their names fit at every text size', () => {
  render('general')
  const pane = dialog().querySelector('[data-settings-nav]')!.parentElement!
  expect(pane.className).toContain('w-[min(200px*var(--text-scale),40%)]')
  expect(pane.className).toContain('max-[720px]:w-[min(170px*var(--text-scale),40%)]')
})
