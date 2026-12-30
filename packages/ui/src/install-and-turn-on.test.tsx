// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, ExtensionInfo, InstalledItem, MarketEntry, RestartState } from '@kothar/core/shared'
import { ConfirmDialog, resetControlsForTests } from './controls.tsx'
import { localChecked } from './local-install.ts'
import { MarketplaceDialog, turnOnQuestion, type Market } from './marketplace.tsx'
import { asksForMarketplace, SearchPalette } from './search.tsx'
import { SettingsDialog } from './settings.tsx'
import { reloadShortcuts, shortcutActions, useShortcuts } from './shortcuts.ts'
import { searchSettings, settingsIndex } from './settings/search-index.ts'
import type { ChatView } from './state.ts'
import { startAppearance } from './themes.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: !query.includes('max-width'), addEventListener: () => {} }))
  localStorage.clear()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  startAppearance()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  act(() => resetControlsForTests())
  vi.unstubAllGlobals()
})

const counter = (change: Partial<ExtensionInfo> = {}, community: Partial<NonNullable<ExtensionInfo['community']>> = {}): ExtensionInfo => ({
  id: 'counter',
  name: 'Counter',
  description: 'Counts words.',
  enabled: false,
  settings: [],
  values: {},
  community: { version: '1.0.0', author: 'Someone', uses: ['run', 'panels'], source: 'marketplace', repo: 'someone/counter', ...community },
  ...change,
})
const entry: MarketEntry = {
  id: 'counter',
  kind: 'extension',
  name: 'Counter',
  author: 'Someone',
  description: 'Counts words.',
  repo: 'someone/counter',
  latest: { tag: 'v1.0.0', version: '1.0.0', uses: ['run', 'panels'] },
}
const installed: InstalledItem = { kind: 'extension', id: 'counter', name: 'Counter', version: '1.0.0', source: 'marketplace', repo: 'someone/counter', tag: 'v1.0.0' }
const CAN_RESTART: RestartState = { changes: [], canRestart: true }

function render(node: ReactNode) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            {node}
            <ConfirmDialog />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

type MarketOptions = { restart?: RestartState; pickFolder?: (title?: string) => Promise<string | null> }

function market(change: Partial<Market>, sent: ClientMessage[] = [], options: MarketOptions = {}) {
  const value: Market = { marketFailures: {}, themes: [], installed: [], catalog: { entries: [entry] }, ...change }
  render(<MarketplaceDialog open close={() => {}} market={value} connected send={(m) => sent.push(m)} {...options} />)
  return sent
}

function settings(extensions: ExtensionInfo[], sent: ClientMessage[], communityExtensions: boolean) {
  render(
    <SettingsDialog
      open
      page="extension:counter"
      openPage={() => {}}
      close={() => {}}
      engines={[]}
      accounts={[]}
      extensions={extensions}
      modelLists={{ chat: [], planning: [], searching: [], workers: [] }}
      workFolder={{ defaultPath: '/garage/work', canSandbox: true }}
      chooseWorkFolder={() => {}}
      communityExtensions={communityExtensions}
      connected
      send={(m) => sent.push(m)}
    />,
  )
}

const buttons = (label: string) => [...document.querySelectorAll('button')].filter((b) => b.textContent === label)
const confirmText = () => document.querySelector('[role="alertdialog"]')?.textContent ?? ''
const answer = async (ok: boolean) => {
  const dialog = document.querySelector('[role="alertdialog"]')!
  const [cancel, confirming] = [...dialog.querySelectorAll('button')]
  await act(async () => (ok ? confirming : cancel)!.click())
}
const detail = (name: string) => {
  act(() => (document.querySelector(`[role="option"][aria-label="${name}"]`) as HTMLElement).click())
  return document.querySelector(`article[aria-label="${name}"]`)!
}
const typeInto = (input: HTMLInputElement, text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
// The ⋯ opens the shared Actions list (menu.tsx MoreMenu); its rows are options.
const openMore = () => act(() => document.querySelector<HTMLButtonElement>('button[aria-label="More Marketplace actions"]')!.click())
const menuItem = (label: string) => [...document.querySelectorAll('[role="option"]')].find((i) => i.textContent === label) as HTMLElement

test('after Install, the detail offers Turn on…, whose confirm names the source, the warning and every use', async () => {
  const sent = market({ installed: [installed], extensions: [counter()], communityExtensions: false })
  const row = detail('Counter')
  expect(row.textContent).toContain('Off.')
  expect(buttons('Install')).toHaveLength(0)
  await act(async () => buttons('Turn on…')[0]!.click())
  const text = confirmText()
  expect(text).toContain('Turn on Counter 1.0.0?')
  expect(text).toContain('From github.com/someone/counter.')
  expect(text).toContain('It runs code on your computer with your permissions.')
  expect([...document.querySelectorAll('[role="alertdialog"] ul[aria-label="What Counter asks for"] > li')].map((li) => li.textContent)).toEqual(['Programs', 'Panels'])
  expect(text).not.toContain('•')
  expect(text).toContain('Kothar runs exactly these files. An update runs only once you confirm it.')
  expect(text).toContain('Community extensions are off, so this turns them on too.')
  expect(text).not.toContain('restart')
  await answer(true)
  expect(sent).toEqual([
    { type: 'communityExtensions.setEnabled', enabled: true },
    { type: 'extension.setEnabled', extensionId: 'counter', enabled: true, asks: { uses: ['run', 'panels'] } },
  ])
})

test('only one with chats of its own starts with a restart, and its question says so', async () => {
  const chats = { uses: ['run' as const, 'chats' as const] }
  market({ installed: [installed], extensions: [counter({}, { ...chats, running: '1.0.0' })], communityExtensions: true })
  detail('Counter')
  await act(async () => buttons('Turn on…')[0]!.click())
  expect(confirmText()).toContain('Turn on Counter 1.0.0?')
  expect(confirmText()).not.toMatch(/restart/i)
  // Not loaded in this run, or an older version is: it waits.
  expect(turnOnQuestion(counter({}, chats), true).after).toContain('Starts when Kothar restarts.')
  expect(turnOnQuestion(counter({}, { ...chats, running: '0.9.0' }), true).after).toContain('Starts when Kothar restarts.')
})

test('Cancel on Turn on… sends nothing', async () => {
  const sent = market({ installed: [installed], extensions: [counter()], communityExtensions: false })
  detail('Counter')
  await act(async () => buttons('Turn on…')[0]!.click())
  await answer(false)
  expect(sent).toEqual([])
})

test('with community extensions on, Turn on… turns on only the extension and says nothing about the master switch', async () => {
  const sent = market({ installed: [installed], extensions: [counter()], communityExtensions: true })
  detail('Counter')
  await act(async () => buttons('Turn on…')[0]!.click())
  expect(confirmText()).not.toContain('Community extensions are off')
  await answer(true)
  expect(sent).toEqual([{ type: 'extension.setEnabled', extensionId: 'counter', enabled: true, asks: { uses: ['run', 'panels'] } }])
})

test('an extension that is on while community extensions are off offers Turn on… for the master switch', async () => {
  const sent = market({ installed: [installed], extensions: [counter({ enabled: true })], communityExtensions: false })
  expect(detail('Counter').textContent).toContain('Off while community extensions are off.')
  await act(async () => buttons('Turn on…')[0]!.click())
  await answer(true)
  expect(sent).toEqual([{ type: 'communityExtensions.setEnabled', enabled: true }])
})

test('the Marketplace and the Community switch in Settings ask the same question', async () => {
  const held = counter({}, { approved: { version: '0.9.0', uses: ['run'] } })
  market({ installed: [installed], extensions: [held], communityExtensions: true })
  detail('Counter')
  await act(async () => buttons('Turn on…')[0]!.click())
  const fromMarketplace = confirmText()
  await answer(false)
  act(() => root.unmount())
  root = createRoot(container)
  const sent: ClientMessage[] = []
  settings([held], sent, true)
  await act(async () => (document.querySelector('[role="switch"][aria-label="Counter on"]') as HTMLElement).click())
  expect(confirmText()).toBe(fromMarketplace)
  expect(fromMarketplace).toContain('Changed since you turned it on: 0.9.0 → 1.0.0.')
  const asked = turnOnQuestion(held, true)
  expect(fromMarketplace).toContain(asked.text)
})

test('once on, the detail says it is starting, with no Restart button', () => {
  market({ installed: [installed], extensions: [counter({ enabled: true }, { switching: {} })], communityExtensions: true }, [], { restart: CAN_RESTART })
  expect(detail('Counter').textContent).toContain('Starting…')
  expect(buttons('Restart')).toHaveLength(0)
})

test('one that needs a restart says so in the detail, with the Restart button', async () => {
  const sent = market({ installed: [installed], extensions: [counter({ enabled: true })], communityExtensions: true }, [], { restart: CAN_RESTART })
  const row = detail('Counter')
  expect(buttons('Turn on…')).toHaveLength(0)
  expect(row.textContent).toContain('Starts when Kothar restarts.')
  // Installed and on, Restart is the one thing left to do: the pane's primary button.
  expect(buttons('Restart')[0]!.className).toContain('bg-accent')
  await act(async () => buttons('Restart')[0]!.click())
  expect(sent.at(-1)).toEqual({ type: 'app.restart' })
})

test('an update that waits for its extension says for what, and a restart starts it sooner', async () => {
  const waiting = counter({ enabled: true }, { version: '1.0.0', running: '0.9.0', switching: { waitsFor: 'an agent finishes using it' } })
  const sent = market({ installed: [installed], extensions: [waiting], communityExtensions: true }, [], { restart: CAN_RESTART })
  expect(detail('Counter').textContent).toContain('Running 0.9.0. Updates to 1.0.0 when an agent finishes using it.')
  // Only an offer: nothing is left to do.
  expect(buttons('Restart')[0]!.className).not.toContain('bg-accent')
  await act(async () => buttons('Restart')[0]!.click())
  expect(sent.at(-1)).toEqual({ type: 'app.restart' })
})

test("one that's on but failed to start says so in the detail, as its Settings page does, not as if it were fine", () => {
  // Started (running) and failed: before, the detail showed nothing at all, so a Restart seemed to have done nothing.
  market({ installed: [installed], extensions: [counter({ enabled: true, loadError: 'boom at load' }, { running: '1.0.0' })], communityExtensions: true })
  const row = detail('Counter')
  expect(row.textContent).toContain("Couldn't start: boom at load")
  expect(row.querySelector('[role="alert"], .text-red')).not.toBeNull()
  // Off, nothing runs, so nothing failed to start.
  market({ installed: [installed], extensions: [counter({ enabled: false, loadError: 'boom at load' })], communityExtensions: true })
  expect(detail('Counter').textContent).not.toContain("Couldn't start")
})

test("where Kothar can't restart itself, the detail says what to do instead", () => {
  market({ installed: [installed], extensions: [counter({ enabled: true })], communityExtensions: true }, [], { restart: { changes: [], canRestart: false } })
  const row = detail('Counter')
  expect(row.textContent).toContain('Starts when Kothar restarts.')
  expect(row.textContent).toContain('stop the dev server and start it again')
  expect(buttons('Restart')).toHaveLength(0)
})

test('a running extension shows no restart line', () => {
  market({ installed: [installed], extensions: [counter({ enabled: true }, { running: '1.0.0' })], communityExtensions: true }, [], { restart: CAN_RESTART })
  detail('Counter')
  expect(buttons('Restart')).toHaveLength(0)
  expect(buttons('Turn on…')).toHaveLength(0)
})

test('Install from folder sits behind ⋯ and, in a browser tab, takes a typed path', async () => {
  const sent = market({ catalog: { entries: [] } })
  expect(document.querySelector('input[aria-label="Install from a folder by path"]')).toBeNull()
  openMore()
  act(() => menuItem('Install from folder…').click())
  const input = document.querySelector('input[aria-label="Install from a folder by path"]') as HTMLInputElement
  typeInto(input, '/Users/me/my-extension')
  act(() => buttons('Install')[0]!.click())
  // Checked first, then confirmed like any Marketplace item.
  expect(sent.at(-1)).toEqual({ type: 'market.checkLocal', path: '/Users/me/my-extension' })
  await act(async () => localChecked({ type: 'market.localChecked', path: '/Users/me/my-extension', kind: 'extension', items: [{ id: 'mine', name: 'Mine', uses: [] }] }))
  expect(confirmText()).toContain('Install Mine?')
  await answer(true)
  expect(sent.at(-1)).toEqual({ type: 'market.installLocal', path: '/Users/me/my-extension' })
  expect(document.body.textContent).toContain('Installing…')

  const local: InstalledItem = { kind: 'extension', id: 'mine', name: 'Mine', version: '0.1.0', source: 'local', path: '/Users/me/my-extension' }
  const mine = counter({ id: 'mine', name: 'Mine' }, { source: 'local', path: '/Users/me/my-extension', repo: undefined })
  const answered = { path: '/Users/me/my-extension', kind: 'extension' as const, ids: ['mine'], count: 1 }
  market({ catalog: { entries: [] }, installed: [local], extensions: [mine], localInstall: answered }, sent)
  expect(document.body.textContent).toContain('Installed Mine from /Users/me/my-extension.')
  expect(document.querySelector('article[aria-label="Mine"]')).toBeTruthy()
  expect(buttons('Turn on…')).toHaveLength(1)
})

test('Install from folder in the desktop app opens the picker from ⋯, and a failure shows why', async () => {
  const sent: ClientMessage[] = []
  const pickFolder = vi.fn(async () => '/Users/me/broken')
  market({ catalog: { entries: [] } }, sent, { pickFolder })
  openMore()
  expect(menuItem('Install from a folder path…')).toBeTruthy()
  await act(async () => menuItem('Install from folder…').click())
  expect(pickFolder).toHaveBeenCalledWith('Install from folder')
  expect(sent.at(-1)).toEqual({ type: 'market.checkLocal', path: '/Users/me/broken' })
  // A folder that can't be installed says why, with nothing to confirm and nothing installed.
  const error = '/Users/me/broken has no main.mjs. Build the extension first.'
  await act(async () => localChecked({ type: 'market.localChecked', path: '/Users/me/broken', error }))
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  expect(sent.some((m) => m.type === 'market.installLocal')).toBe(false)
  expect(document.body.textContent).toContain('has no main.mjs. Build the extension first.')
  act(() => (document.querySelector('button[aria-label="Close Install from folder"]') as HTMLElement).click())
  expect(document.querySelector('section[aria-label="Install from folder"]')).toBeNull()
})

// Every item type asks first, themes included: a folder of themes is named in the same short confirmation, and
// Cancel installs nothing.
test('a theme from a folder shows the install confirmation first, and Cancel installs nothing', async () => {
  const sent: ClientMessage[] = []
  const pickFolder = vi.fn(async () => '/Users/me/themes')
  market({ catalog: { entries: [] } }, sent, { pickFolder })
  openMore()
  await act(async () => menuItem('Install from folder…').click())
  expect(sent.at(-1)).toEqual({ type: 'market.checkLocal', path: '/Users/me/themes' })
  await act(async () => localChecked({ type: 'market.localChecked', path: '/Users/me/themes', kind: 'theme', items: [{ id: 'nord', name: 'Nord', author: 'Ann' }] }))
  expect(confirmText()).toContain('Install Nord?')
  expect(confirmText()).toContain('Theme · by Ann')
  expect(confirmText()).toContain('Colours and fonts')
  expect(confirmText()).toContain('From /Users/me/themes')
  await answer(false)
  expect(sent.some((m) => m.type === 'market.installLocal')).toBe(false)
  // Several themes at once: one question naming them all.
  openMore()
  await act(async () => menuItem('Install from folder…').click())
  await act(async () =>
    localChecked({ type: 'market.localChecked', path: '/Users/me/themes', kind: 'theme', items: [{ id: 'nord', name: 'Nord' }, { id: 'dusk', name: 'Dusk' }] }),
  )
  expect(confirmText()).toContain('Install 2 themes?')
  expect(confirmText()).toContain('Nord, Dusk')
  await answer(true)
  expect(sent.at(-1)).toEqual({ type: 'market.installLocal', path: '/Users/me/themes' })
})

test('the Marketplace filters are 24 px controls', () => {
  market({})
  const kinds = document.querySelectorAll('[role="group"][aria-label="Category"] button')
  expect(kinds.length).toBe(4)
  kinds.forEach((b) => expect(b.className).toContain('h-24'))
})

const chat = (change: Partial<ChatView>): ChatView => ({
  id: 'c1',
  name: 'demo',
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
  ...change,
})

test('⌘O lists the Marketplace first for words like extensions, and Enter opens it', () => {
  const openMarketplace = vi.fn()
  const close = vi.fn()
  render(
    <SearchPalette
      open
      close={close}
      chats={[chat({ id: 'web', name: 'Website' })]}
      selectedId="web"
      connected={false}
      send={() => {}}
      select={() => {}}
      openMarketplace={openMarketplace}
    />,
  )
  const input = document.querySelector('input[aria-label="Search"]') as HTMLInputElement
  typeInto(input, 'extensions')
  const first = document.querySelector('[role="option"]')!
  expect(first.textContent).toContain('Marketplace')
  expect(first.textContent).toContain('Extensions, MCP servers, themes and skills')
  expect(first.getAttribute('aria-selected')).toBe('true')
  act(() => void input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(close).toHaveBeenCalled()
  expect(openMarketplace).toHaveBeenCalledTimes(1)
  typeInto(input, 'website')
  expect(document.body.textContent).not.toContain('Extensions, MCP servers, themes and skills')
})

test('the Marketplace row answers its own words and nothing else', () => {
  for (const q of ['marketplace', 'Market', 'extensions', 'themes', 'install', 'browse themes']) expect(asksForMarketplace(q)).toBe(true)
  for (const q of ['ma', 'website', 'install website', 'fix the theme bug']) expect(asksForMarketplace(q)).toBe(false)
})

test('Settings search finds the Marketplace row', () => {
  const index = settingsIndex({ engines: [], extensions: [] })
  const first = (q: string) => searchSettings(index, q)[0]?.label
  expect(first('marketplace')).toBe('Marketplace')
  expect(first('install an extension')).toBe('Marketplace')
  expect(first('browse themes')).toBe('Marketplace')
})

function MarketKey({ ran }: { ran: string[] }) {
  useShortcuts({ marketplace: () => ran.push('marketplace') })
  return null
}

test('the Marketplace has a default key, in the menu, that works from the page and from the message box', () => {
  reloadShortcuts()
  const action = shortcutActions().find((a) => a.id === 'marketplace')!
  // Off macOS, where jsdom runs.
  expect(action.defaultKeys).toBe('Alt+Shift+X')
  expect(action.menu).toBe(true)
  const taken = shortcutActions().filter((a) => a.id !== 'marketplace').map((a) => a.defaultKeys)
  expect(taken).not.toContain('Alt+Shift+X')
  expect(taken).not.toContain('Mod+Shift+X')
  const ran: string[] = []
  render(<MarketKey ran={ran} />)
  const box = document.body.appendChild(document.createElement('textarea'))
  box.value = 'A draft'
  for (const target of [document.body, box]) {
    act(() => void target.dispatchEvent(new KeyboardEvent('keydown', { key: 'X', code: 'KeyX', altKey: true, shiftKey: true, bubbles: true, cancelable: true })))
  }
  expect(ran).toEqual(['marketplace', 'marketplace'])
})
