// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, InstalledItem, MarketEntry, ExtensionInfo, RestartState } from '@kothar/core/shared'
import { ConfirmDialog } from './controls.tsx'
import { dropLookUps } from './market-lookup.ts'
import { MarketplaceDialog, type Market } from './marketplace.tsx'
import { SettingsDialog, type SettingsPage } from './settings.tsx'
import { COMMUNITY_TAGS } from './settings/community.tsx'
import { reduce, initialState } from './state.ts'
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
  // An install one test sent isn't still under way in the next.
  dropLookUps()
  container.remove()
  document.body.innerHTML = ''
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
const builtIn: ExtensionInfo = { id: 'home', name: 'Home', description: 'Your assistant.', enabled: true, settings: [], values: {} }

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

type Extra = { communityExtensions?: boolean; marketplace?: boolean; openMarketplace?: (kind?: 'tool' | 'skill') => void; restart?: RestartState; running?: number }

function settings(extensions: ExtensionInfo[], sent: ClientMessage[] = [], extra: Extra = { communityExtensions: true }, page: SettingsPage = 'marketplace') {
  render(
    <SettingsDialog
      open
      page={page}
      openPage={() => {}}
      close={() => {}}
      engines={[]}
      accounts={[]}
      extensions={extensions}
      modelLists={{ chat: [], planning: [], searching: [], workers: [] }}
      workFolder={{ defaultPath: '/garage/work', canSandbox: true }}
      chooseWorkFolder={() => {}}
      connected
      // An installed extension's page asks for its tools' cost as it opens; these tests are about what the user does.
      send={(m) => void (m.type !== 'toolCost.get' && sent.push(m))}
      {...extra}
    />,
  )
  return sent
}

const buttons = (label: string) => [...document.querySelectorAll('button')].filter((b) => b.textContent === label)
const confirmText = () => document.querySelector('[role="alertdialog"]')?.textContent ?? ''
// The confirm's own button (OK, Turn on, Restart…) or Cancel.
const answer = async (ok: boolean) => {
  const dialog = document.querySelector('[role="alertdialog"]')!
  const [cancel, confirming] = [...dialog.querySelectorAll('button')]
  await act(async () => (ok ? confirming : cancel)!.click())
}
// An installed extension's page (where its own switch is), and General's Extensions section (the master switch).
const PAGE: SettingsPage = 'extension:counter'
const extensionSwitch = (name = 'Counter on') => document.querySelector(`[role="switch"][aria-label="${name}"]`) as HTMLButtonElement

// The tags in a list named label, by their words.
const tagsOf = (root: Element, label: string) => [...root.querySelectorAll(`ul[aria-label="${label}"] > li`)].map((li) => li.textContent)

test('Installed lists only community extensions; each one’s page has the warning, what it uses and where it came from', () => {
  settings([builtIn, counter()])
  const dialog = document.querySelector('[role="dialog"]')!
  const tabs = [...dialog.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)
  expect(tabs).toContain('Counter')
  expect(tabs).not.toContain('Extensions')
  expect(tabs).not.toContain('Home')
  expect(tabs).not.toContain('Community extensions')
  expect(dialog.querySelector('#section-community-hub')!.textContent).toContain('runs code on your computer with your permissions')
  expect(dialog.querySelector('#section-community-hub')!.textContent).not.toContain('Your assistant.')
  settings([builtIn, counter()], [], { communityExtensions: true }, PAGE)
  const text = dialog.textContent!
  expect(text).toContain('Counter')
  expect(text).toContain('1.0.0 by Someone')
  expect(tagsOf(dialog, 'What Counter asks for')).toEqual(['Programs', 'Panels'])
  expect(text).toContain('Off.')
  expect(dialog.querySelector('a[href="https://github.com/someone/counter"]')).toBeTruthy()
})

test('no part of Kothar is listed on Extensions, with or without a switch; Home’s prompts are in Agents', () => {
  const home: ExtensionInfo = {
    ...builtIn,
    alwaysOn: true,
    ownsChat: true,
    prompts: [{ id: 'role', label: 'Home’s role', where: 'instructions', text: 'Be Home.', default: 'Be Home.' }],
  }
  const other: ExtensionInfo = { id: 'plan', name: 'Plan', description: 'Plans first.', enabled: true, settings: [], values: {} }
  settings([home, other], [], { communityExtensions: true }, 'extensions')
  let dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.querySelector('[role="switch"][aria-label="Plan"]')).toBeNull()
  expect(document.getElementById('setting-extension-plan')).toBeNull()
  expect(dialog.querySelector('[role="switch"][aria-label="Home"]')).toBeNull()
  expect(dialog.textContent).not.toContain('Your assistant.')
  const tabs = [...dialog.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)
  expect(tabs).not.toContain('Home')

  const sent = settings([home, other], [], { communityExtensions: true }, 'extension:home')
  dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.querySelector('h2:not(.sr-only)')?.textContent).toBe('Agents')
  const role = dialog.querySelector('textarea[aria-label="Home’s role"]') as HTMLTextAreaElement
  expect(role.value).toBe('Be Home.')
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  act(() => {
    setter.call(role, 'Be brief.')
    role.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => role.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
  expect(sent).toContainEqual({ type: 'extension.prompt.set', extensionId: 'home', promptId: 'role', text: 'Be brief.' })
})

test('turning an extension on asks first, naming its repo and what it uses; nothing says it needs a restart, and the status says it is starting', async () => {
  const sent = settings([counter()], [], { communityExtensions: true }, PAGE)
  await act(async () => extensionSwitch().click())
  expect(confirmText()).toContain('Turn on Counter 1.0.0?')
  expect(confirmText()).toContain('Kothar runs exactly these files.')
  expect(confirmText()).toContain('From github.com/someone/counter.')
  expect(tagsOf(document.querySelector('[data-confirm]')!, 'What Counter asks for')).toEqual(['Programs', 'Panels'])
  expect(buttons('Turn on')).toHaveLength(1)
  expect(confirmText()).not.toContain('restart')
  await answer(false)
  expect(sent).toEqual([])

  await act(async () => extensionSwitch().click())
  await answer(true)
  expect(sent).toEqual([{ type: 'extension.setEnabled', extensionId: 'counter', enabled: true, asks: { uses: ['run', 'panels'] } }])

  settings([counter({ enabled: true }, { switching: {} })], sent, { communityExtensions: true }, PAGE)
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain('Starting…')
})

test('the master switch is off by default: every installed row is muted, and turning one on asks to turn both on', async () => {
  const both = [counter(), counter({ id: 'notes', name: 'Notes', enabled: true })]
  const sent = settings(both, [], {})
  const text = document.querySelector('[role="dialog"]')!.textContent!
  // The row says what the switch does, never its state, so it reads the same on and off.
  expect(text).toContain('Lets extensions you install run inside Kothar. Each also has its own switch.')
  expect(text).not.toContain('Off. No community extension runs')
  expect(extensionSwitch('Community extensions').getAttribute('aria-checked')).toBe('false')
  for (const row of document.querySelectorAll('[data-installed-row]')) expect(row.className).toContain('text-faint')
  settings(both, sent, {}, 'extension:notes')
  // One that's on can still be turned off.
  expect(extensionSwitch('Notes on').disabled).toBe(false)
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain('Off while community extensions are off.')
  settings(both, sent, {}, PAGE)
  await act(async () => extensionSwitch().click())
  expect(confirmText()).toContain('Turn on Counter 1.0.0?')
  await answer(true)
  expect(sent).toEqual([
    { type: 'communityExtensions.setEnabled', enabled: true },
    { type: 'extension.setEnabled', extensionId: 'counter', enabled: true, asks: { uses: ['run', 'panels'] } },
  ])
})

test('turning community extensions on warns about the risks first; turning them off asks nothing', async () => {
  const sent = settings([counter()], [], { communityExtensions: false })
  await act(async () => extensionSwitch('Community extensions').click())
  expect(confirmText()).toContain('Turn on community extensions?')
  // UI-25: one sentence, then what it means as tags (each with a short tooltip), like the install confirm; never a
  // block of text with typed bullets.
  const dialog = document.querySelector('[role="alertdialog"]')!
  expect(confirmText()).toContain('They’re other people’s code, and they run inside Kothar with your permissions.')
  expect(confirmText()).not.toContain('•')
  const tags = dialog.querySelector('ul[data-tags][aria-label="What turning them on allows"]')!
  expect([...tags.querySelectorAll('li')].map((t) => t.textContent)).toEqual(['Your files', 'Settings', 'Network', 'Not reviewed', 'Updates can change it'])
  // Each tag has a tooltip, so each can take focus: the row is one Tab stop (its first tag) and ← → reach the rest; the
  // tooltip never repeats the tag's own words, and stays short.
  expect([...tags.querySelectorAll('li > *')].map((tag) => tag.getAttribute('tabindex'))).toEqual(['0', '-1', '-1', '-1', '-1'])
  for (const { label, hint } of COMMUNITY_TAGS) {
    expect(hint!.toLowerCase()).not.toContain(label.toLowerCase())
    expect(hint!.split(' ').length).toBeLessThanOrEqual(8)
  }
  expect(confirmText()).toContain('Each one stays off until you turn it on.')
  expect(buttons('Turn on community extensions')).toHaveLength(1)
  await answer(false)
  expect(sent).toEqual([])
  await act(async () => extensionSwitch('Community extensions').click())
  await answer(true)
  expect(sent).toEqual([{ type: 'communityExtensions.setEnabled', enabled: true }])

  settings([counter()], sent, { communityExtensions: true })
  await act(async () => extensionSwitch('Community extensions').click())
  expect(confirmText()).toBe('')
  expect(sent.at(-1)).toEqual({ type: 'communityExtensions.setEnabled', enabled: false })
})

test('a change waiting for a restart shows with a Restart button that warns about running chats', async () => {
  const restart: RestartState = {
    changes: [
      { id: 'counter', name: 'Counter', change: 'start' },
      { id: 'notes', name: 'Notes', change: 'stop' },
    ],
    canRestart: true,
  }
  const sent = settings([counter({ enabled: true })], [], { communityExtensions: true, restart, running: 2 })
  const notice = document.querySelector('[role="dialog"] [role="status"]')!
  expect(notice.textContent).toContain('Restart Kothar to apply changes to Counter, Notes.')
  await act(async () => buttons('Restart')[0]!.click())
  expect(confirmText()).toContain('Restart Kothar?')
  expect(confirmText()).toContain('2 chats are running and will stop.')
  await answer(false)
  expect(sent).toEqual([])
  await act(async () => buttons('Restart')[0]!.click())
  await answer(true)
  expect(sent).toEqual([{ type: 'app.restart' }])

  // Nothing running: no question.
  settings([counter({ enabled: true })], sent, { communityExtensions: true, restart, running: 0 })
  await act(async () => buttons('Restart')[0]!.click())
  expect(confirmText()).toBe('')
  expect(sent.at(-1)).toEqual({ type: 'app.restart' })

  // A Kothar that can't restart itself says what to do instead.
  settings([counter({ enabled: true })], sent, { communityExtensions: true, restart: { ...restart, canRestart: false } })
  expect(buttons('Restart')).toHaveLength(0)
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain('stop the dev server and start it again')

  settings([counter({ enabled: true })], sent, { communityExtensions: true, restart: { changes: [], canRestart: true } })
  expect(document.querySelector('[role="dialog"] [role="status"]')).toBeNull()
})

test('the state follows the master switch and what waits for a restart', () => {
  expect(initialState.communityExtensions).toBe(false)
  let state = reduce(initialState, { type: 'communityExtensions.updated', enabled: true })
  expect(state.communityExtensions).toBe(true)
  const restart: RestartState = { changes: [{ id: 'counter', name: 'Counter', change: 'update' }], canRestart: true }
  state = reduce(state, { type: 'restart.updated', restart })
  expect(state.restart).toEqual(restart)
})

test('turning an extension off, uninstalling it, and an extension that failed to load', async () => {
  const sent = settings([counter({ enabled: true, loadError: 'boom' }, { running: undefined })], [], { communityExtensions: true }, PAGE)
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain("Couldn't load: boom")
  await act(async () => extensionSwitch().click())
  expect(sent).toEqual([{ type: 'extension.setEnabled', extensionId: 'counter', enabled: false }])
  await act(async () => buttons('Uninstall…')[0]!.click())
  expect(confirmText()).toContain('Uninstall Counter?')
  // What the user made with it comes first, and nothing says "deleted".
  expect(confirmText()).toContain('Everything you made with it stays, and so do its settings. Only the extension goes')
  expect(confirmText()).toContain('Install it again to get them back.')
  expect(confirmText()).not.toContain('deleted')
  expect(sent.at(-1)).toEqual({ type: 'extension.setEnabled', extensionId: 'counter', enabled: false })
  await answer(true)
  expect(sent.at(-1)).toEqual({ type: 'market.uninstall', kind: 'extension', id: 'counter' })
})

test('says what an update waits for, with Restart to have it sooner', async () => {
  const waiting = counter({ enabled: true }, { version: '1.1.0', running: '1.0.0', switching: { waitsFor: 'you close it' } })
  const sent = settings([waiting], [], { communityExtensions: true, restart: { canRestart: true, changes: [] }, running: 0 }, PAGE)
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain('Running 1.0.0. Updates to 1.1.0 when you close it.')
  await act(async () => buttons('Restart')[0]!.click())
  expect(sent.at(-1)).toEqual({ type: 'app.restart' })
})

test('says when a running extension has an update waiting for a restart', () => {
  settings([counter({ enabled: true }, { version: '1.1.0', running: '1.0.0' })], [], { communityExtensions: true }, PAGE)
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain('Running 1.0.0. Restart Kothar to run 1.1.0.')
})

test("an extension's own settings page lists what it uses", () => {
  const withSettings = counter({ enabled: true, settings: [{ key: 'n', label: 'N', type: 'number', default: 1 }], values: { n: 1 } }, { running: '1.0.0' })
  render(
    <SettingsDialog
      open
      page="extension:counter"
      openPage={() => {}}
      close={() => {}}
      engines={[]}
      accounts={[]}
      extensions={[withSettings]}
      modelLists={{ chat: [], planning: [], searching: [], workers: [] }}
      workFolder={{ defaultPath: '/garage/work', canSandbox: true }}
      chooseWorkFolder={() => {}}
      connected
      send={() => {}}
      communityExtensions
    />,
  )
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain('Asks forProgramsPanels')
})

function market(m: Partial<Market>, sent: ClientMessage[] = []) {
  render(<MarketplaceDialog open close={() => {}} market={{ marketFailures: {}, themes: [], installed: [], ...m }} connected send={(x) => sent.push(x)} />)
  return sent
}
// Picks the entry in the Marketplace's list and returns its detail pane.
const detail = (name: string) => {
  act(() => (document.querySelector(`[role="option"][aria-label="${name}"]`) as HTMLElement).click())
  return document.querySelector(`article[aria-label="${name}"]`)!
}

test('the Marketplace lists extensions with what they use and the warning, and asks once before installing and turning on', async () => {
  const sent = market({ catalog: { entries: [entry] } })
  const row = detail('Counter')
  expect(tagsOf(row, 'What Counter asks for')).toEqual(['Programs', 'Panels'])
  expect(row.textContent).toContain('1.0.0')
  expect(row.textContent).toContain('Runs with your permissions. Install only what you trust.')
  await act(async () => buttons('Install')[0]!.click())
  // The one install confirmation every item gets: name, type, publisher and what it uses as tags; an extension
  // adds how it runs, as Install turns it on too.
  expect(confirmText()).toContain('Install Counter?')
  expect(confirmText()).toContain('Extension · by Someone')
  expect(tagsOf(document.querySelector('[data-confirm]')!, 'What Counter asks for')).toEqual(['Programs', 'Panels'])
  expect(confirmText()).toContain('Runs with your permissions')
  expect(confirmText()).not.toContain('stays off')
  // It works at once, so the confirm says nothing of a restart.
  expect(confirmText()).not.toContain('restart')
  await answer(true)
  expect(sent.at(-1)).toEqual({ type: 'market.install', kind: 'extension', id: 'counter', turnOn: true, asks: { uses: ['run', 'panels'] } })
})

test('the Marketplace says an installed extension is off, and offers its update', () => {
  market({ catalog: { entries: [entry] }, installed: [installed], extensions: [counter()] })
  const row = detail('Counter')
  expect(row.textContent).toContain('Off.')
  market({
    catalog: { entries: [{ ...entry, latest: { ...entry.latest!, version: '2.0.0' } }] },
    installed: [installed],
    extensions: [counter()],
  })
  expect(buttons('Update to 2.0.0')).toHaveLength(1)
})

test('turning an extension on again names what changed since the version the user turned on', async () => {
  const changed = counter(
    {},
    {
      version: '2.0.0',
      tag: 'v2.0.0',
      uses: ['run', 'panels', 'readChats'],
      approved: { version: '1.0.0', uses: ['run', 'panels'], tag: 'v1.0.0' },
      held: 'it changed from 1.0.0, which you turned on, to 2.0.0',
    },
  )
  settings([changed], [], { communityExtensions: true }, PAGE)
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain(
    'Off: it changed from 1.0.0, which you turned on, to 2.0.0. Turn it on again to run 2.0.0.',
  )
  await act(async () => extensionSwitch().click())
  const text = confirmText()
  expect(text).toContain('Turn on Counter 2.0.0?')
  expect(text).toContain('Changed since you turned it on: 1.0.0 → 2.0.0.')
  expect(text).toContain('It now also asks for Your chats (marked with a dot).')
  // The new use is marked among the tags, and said so to a screen reader.
  const tags = [...document.querySelectorAll('[role="alertdialog"] ul[aria-label="What Counter asks for"] > li')]
  expect(tags.map((li) => li.textContent)).toEqual(['Programs', 'Panels', 'Your chats, new'])
  expect(tags.map((li) => !!li.querySelector('[data-tag-added]'))).toEqual([false, false, true])
  expect(text).toContain('https://github.com/someone/counter/compare/v1.0.0...v2.0.0')
})

test('turning on an extension that froze Kothar says so, and says its files changed only if they did', async () => {
  settings([counter({}, { froze: true, approved: { version: '1.0.0', uses: ['run', 'panels'] } })], [], { communityExtensions: true }, PAGE)
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain('Off: it froze Kothar last time it started. Turn it on again to run 1.0.0.')
  await act(async () => extensionSwitch().click())
  expect(confirmText()).toContain('It froze Kothar last time it started, and may again.')
  expect(confirmText()).not.toContain('Its files changed')
  await answer(false)

  const held = 'its files changed since you turned on 1.0.0'
  settings([counter({}, { froze: true, held, approved: { version: '1.0.0', uses: ['run', 'panels'] } })], [], { communityExtensions: true }, PAGE)
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain(`Off: it froze Kothar last time it started, and ${held}. Turn it on again to run 1.0.0.`)
  await act(async () => extensionSwitch().click())
  expect(confirmText()).toContain('It froze Kothar last time it started, and may again.')
  expect(confirmText()).toContain('Its files changed since you turned on 1.0.0.')
  await answer(false)
})

test('updating an extension that is on asks first, says whether it stays on, and links the changes', async () => {
  const sent = market({
    catalog: { entries: [{ ...entry, latest: { ...entry.latest!, tag: 'v2.0.0', version: '2.0.0' } }] },
    installed: [installed],
    extensions: [counter({ enabled: true }, { approved: { version: '1.0.0', uses: ['run', 'panels'] } })],
  })
  detail('Counter')
  await act(async () => buttons('Update to 2.0.0')[0]!.click())
  expect(confirmText()).toContain('Update Counter to 2.0.0?')
  // This listing doesn't say which code the release has, so it can't be held to it.
  expect(confirmText()).toContain('Counter turns off until you turn it on again.')
  expect(document.querySelector<HTMLAnchorElement>('[role="alertdialog"] a')!.href).toBe('https://github.com/someone/counter/compare/v1.0.0...v2.0.0')
  await answer(false)
  expect(sent.filter((m) => m.type === 'market.install')).toEqual([])
  await act(async () => buttons('Update to 2.0.0')[0]!.click())
  await answer(true)
  expect(sent.at(-1)).toEqual({ type: 'market.install', kind: 'extension', id: 'counter' })
})

test('the state adds a newly installed extension and drops an uninstalled one', () => {
  let state = reduce({ ...initialState, extensions: [builtIn] }, { type: 'extension.updated', extension: counter() })
  expect(state.extensions.map((m) => m.id)).toEqual(['home', 'counter'])
  state = reduce(state, { type: 'extension.updated', extension: counter({ enabled: true }) })
  expect(state.extensions.find((m) => m.id === 'counter')!.enabled).toBe(true)
  state = reduce(state, { type: 'extension.removed', extensionId: 'counter' })
  expect(state.extensions.map((m) => m.id)).toEqual(['home'])
})

test('a local install is marked Local, offers Reinstall from its folder, and never an update', () => {
  const local: InstalledItem = { kind: 'extension', id: 'counter', name: 'Counter', version: '0.1.0', source: 'local', path: '/Users/me/counter' }
  const sent = market({ catalog: { entries: [entry] }, installed: [local], extensions: [counter({}, { source: 'local', path: '/Users/me/counter' })] })
  const row = detail('Counter')
  expect(row.textContent).toContain('Local')
  expect(buttons('Update to 1.0.0')).toHaveLength(0)
  act(() => buttons('Reinstall')[0]!.click())
  expect(sent.at(-1)).toEqual({ type: 'market.installLocal', path: '/Users/me/counter' })
})

test('the state keeps the last answer to Install from folder, counted', () => {
  let state = reduce(initialState, { type: 'market.localFailed', path: '/x', error: 'nope' })
  state = reduce(state, { type: 'market.localInstalled', path: '/x', kind: 'theme', ids: ['nord'] })
  expect(state.localInstall).toEqual({ path: '/x', kind: 'theme', ids: ['nord'], count: 2 })
})

test("the Marketplace's switch: on by default; off, Browse… is disabled until it's on again", () => {
  expect(initialState.marketplace).toBe(true)
  expect(reduce(initialState, { type: 'marketplace.updated', enabled: false }).marketplace).toBe(false)
  const openMarketplace = vi.fn()
  const sent = settings([], [], { marketplace: false, openMarketplace })
  // Off, its switch is first on the page, right above the Browse… it greys; on, it waits under More.
  expect(extensionSwitch('Let Kothar contact the Marketplace').getAttribute('aria-checked')).toBe('false')
  expect(extensionSwitch('Let Kothar contact the Marketplace').closest('#section-marketplace')).not.toBeNull()
  // UI-24: the page's intro says what the Marketplace is; the Browse row doesn't say it again.
  const browseRow = buttons('Browse…')[0]!.closest('[data-row-controls]')!.parentElement!
  expect(browseRow.querySelector('[data-row-hint]')).toBeNull()
  expect(browseRow.textContent).toBe('Browse the MarketplaceBrowse…')
  expect(document.querySelector('[role="dialog"]')!.textContent).not.toContain('Where you find themes, extensions, skills and MCP servers to install.')
  expect(buttons('Browse…')[0]!.disabled).toBe(true)
  act(() => extensionSwitch('Let Kothar contact the Marketplace').click())
  expect(sent).toContainEqual({ type: 'marketplace.setEnabled', enabled: true })

  settings([], [], { marketplace: true, openMarketplace })
  expect(extensionSwitch('Let Kothar contact the Marketplace').closest('details[data-advanced="marketplace"]')).not.toBeNull()
  expect(buttons('Browse…')[0]!.disabled).toBe(false)
  act(() => buttons('Browse…')[0]!.click())
  expect(openMarketplace).toHaveBeenCalled()
})

test("a built-in extension that fills a Marketplace tab has Add skills… on its page, opening that tab, which the MCP tab's link lands on", () => {
  const openMarketplace = vi.fn()
  const skillsInfo: ExtensionInfo = {
    id: 'skills',
    name: 'Skills',
    description: 'Saved instructions',
    enabled: true,
    settings: [],
    values: {},
    settingsView: { view: { type: 'text', text: 'Your skills' } },
    market: { kind: 'skill', items: [] },
  }
  settings([skillsInfo], [], { openMarketplace }, 'extension:skills' as SettingsPage)
  const button = document.querySelector('[data-open-market-tab]') as HTMLButtonElement
  expect(button.textContent).toBe('Add skills…')
  expect(button.closest('#setting-extension-skills-add')).not.toBeNull()
  expect(document.body.textContent).not.toContain('whether or not the Marketplace is on')
  act(() => button.click())
  expect(openMarketplace).toHaveBeenCalledWith('skill')
})

test('the Marketplace page has no amber warning; the risk is under ⓘ', () => {
  settings([], [], { communityExtensions: false, openMarketplace: () => {} }, 'extensions')
  const page = document.getElementById('section-community-hub')!
  expect(page.querySelector('.text-amber')).toBeNull()
  expect(page.querySelector('[data-community-warning]')).toBeNull()
  // Turned on, the risk shows once, muted, under the switch.
  settings([], [], { communityExtensions: true, openMarketplace: () => {} }, 'extensions')
  const warning = document.querySelector('[data-community-warning]')!
  expect(warning.className).toContain('text-muted')
  expect(warning.className).not.toContain('text-amber')
})

test('the Marketplace’s switch row holds only its switch; Browse… has a row of its own', () => {
  settings([], [], { communityExtensions: true, openMarketplace: () => {} }, 'extensions')
  const browse = buttons('Browse…')[0]!
  const switchRow = extensionSwitch('Let Kothar contact the Marketplace').closest('[data-row-controls]')!
  expect(switchRow.contains(browse)).toBe(false)
  expect(browse.closest('#section-marketplace')).not.toBeNull()
})

// Browser (the "browser" use): a short amber tag among the uses, its tooltip saying what it means.
test('an extension that uses Browser says so with a Browser tag in the install confirm', async () => {
  market({ catalog: { entries: [{ ...entry, latest: { ...entry.latest!, uses: ['network', 'browser'] } }] } })
  detail('Counter')
  await act(async () => buttons('Install')[0]!.click())
  expect(tagsOf(document.querySelector('[data-confirm]')!, 'What Counter asks for')).toEqual(['Network', 'Browser'])
  const tag = [...document.querySelectorAll('[data-confirm] [data-tag]')].find((t) => t.textContent === 'Browser')!
  expect(tag.getAttribute('data-tag')).toBe('warning')
  // Focusable for its tooltip, by ← → within the row (one Tab stop for the row).
  expect(tag.getAttribute('tabindex')).toBe('-1')
  expect(confirmText()).not.toContain('signed-in Chrome')
  await answer(false)
})

// Runs in background (ExtensionManifest.background): a tag after its uses, in the install and the turn-on confirms, the
// Marketplace pane and its Settings page; its tooltip says what it means without repeating it.
test('an extension that runs in the background says so with a tag in the install confirm, last, after its uses', async () => {
  market({ catalog: { entries: [{ ...entry, latest: { ...entry.latest!, background: true } }] } })
  const row = detail('Counter')
  expect(tagsOf(row, 'What Counter asks for')).toEqual(['Programs', 'Panels', 'Runs in background'])
  await act(async () => buttons('Install')[0]!.click())
  const confirmTags = tagsOf(document.querySelector('[data-confirm]')!, 'What Counter asks for')
  expect(confirmTags).toEqual(['Programs', 'Panels', 'Runs in background'])
  // A muted tag like most uses, focusable for its tooltip.
  const tag = [...document.querySelectorAll('[data-confirm] [data-tag]')].find((t) => t.textContent === 'Runs in background')!
  expect(tag.getAttribute('data-tag')).toBe('')
  expect(tag.getAttribute('tabindex')).toBe('-1')
  await answer(false)
})

test('one that keeps running but asks for nothing else still says it asks for nothing through the extension API', async () => {
  market({ catalog: { entries: [{ ...entry, latest: { ...entry.latest!, uses: [], background: true } }] } })
  detail('Counter')
  await act(async () => buttons('Install')[0]!.click())
  expect(tagsOf(document.querySelector('[data-confirm]')!, 'What Counter asks for')).toEqual(['Runs in background'])
  expect(confirmText()).toContain('Asks for nothing through the extension API.')
  await answer(false)
})

test('no tag for an extension whose manifest leaves it out', async () => {
  market({ catalog: { entries: [entry] } })
  detail('Counter')
  await act(async () => buttons('Install')[0]!.click())
  expect(confirmText()).not.toContain('Runs in background')
  await answer(false)
})

test('the turn-on confirm and its Settings page show the tag from the installed manifest', async () => {
  const sent: ClientMessage[] = []
  settings([counter({}, { background: true })], sent, { communityExtensions: true }, 'extension:counter' as SettingsPage)
  expect(tagsOf(document.body, 'What Counter asks for')).toEqual(['Programs', 'Panels', 'Runs in background'])
  act(() => extensionSwitch().click())
  expect(tagsOf(document.querySelector('[data-confirm]')!, 'What Counter asks for')).toEqual(['Programs', 'Panels', 'Runs in background'])
  await answer(false)
})

test('an update that starts running in the background marks the tag as new when it’s turned on again', async () => {
  const updated = counter({}, { version: '2.0.0', background: true, approved: { version: '1.0.0', uses: ['run', 'panels'] } })
  settings([updated], [], { communityExtensions: true }, 'extension:counter' as SettingsPage)
  act(() => extensionSwitch().click())
  const dialog = document.querySelector('[data-confirm]')!
  const tag = [...dialog.querySelectorAll('[data-tag]')].find((t) => t.textContent?.startsWith('Runs in background'))!
  expect(tag.querySelector('[data-tag-added]')).not.toBeNull()
  expect(confirmText()).toContain('It now also asks for Runs in background (marked with a dot).')
  await answer(false)
  // And one that stops running in the background says so.
  const calmer = counter({}, { version: '2.0.0', approved: { version: '1.0.0', uses: ['run', 'panels'], background: true } })
  settings([calmer], [], { communityExtensions: true }, 'extension:counter' as SettingsPage)
  act(() => extensionSwitch().click())
  expect(confirmText()).toContain('It no longer asks for Runs in background.')
  await answer(false)
})

test('a folder installed again under the same version still marks what it newly asks for', async () => {
  const again = counter({}, { version: '1.0.0', background: true, approved: { version: '1.0.0', uses: ['panels'] } })
  settings([again], [], { communityExtensions: true }, 'extension:counter' as SettingsPage)
  act(() => extensionSwitch().click())
  expect(confirmText()).toContain('Its files changed since you turned on 1.0.0.')
  expect(confirmText()).toContain('It now also asks for Programs and Runs in background (marked with a dot).')
  const marked = [...document.querySelectorAll('[data-confirm] [data-tag]')].filter((t) => t.querySelector('[data-tag-added]'))
  expect(marked).toHaveLength(2)
  await answer(false)
})

test('while the latest release can’t be read, the Marketplace falls back to the installed manifest for the tag', () => {
  market({
    catalog: { entries: [{ ...entry, latest: undefined, problem: 'GitHub answered 503' }] },
    installed: [installed],
    extensions: [counter({}, { background: true })],
  })
  const fallen = detail('Counter')
  expect(fallen.textContent).toContain('GitHub answered 503')
  expect(tagsOf(fallen, 'What Counter asks for')).toEqual(['Programs', 'Panels', 'Runs in background'])
  // Not listed at all (offline): the installed one's row still knows.
  market({ catalog: { entries: [] }, installed: [installed], extensions: [counter({}, { background: true })] })
  expect(tagsOf(detail('Counter'), 'What Counter asks for')).toEqual(['Programs', 'Panels', 'Runs in background'])
  // A listed release that doesn't say it keeps running wins over the installed one: that's what an update installs.
  market({ catalog: { entries: [entry] }, installed: [installed], extensions: [counter({}, { background: true })] })
  expect(tagsOf(detail('Counter'), 'What Counter asks for')).toEqual(['Programs', 'Panels'])
})

test('an open settings view is asked for once', () => {
  const sent: ClientMessage[] = []
  const withView = counter({ enabled: true, settingsView: { view: { type: 'text', text: 'Using 2 MB' } } }, { running: '1.0.0' })
  settings([withView], sent, { communityExtensions: true }, 'extension:counter' as SettingsPage)
  expect(sent.filter((m) => m.type.startsWith('extension.settingsView'))).toEqual([{ type: 'extension.settingsView.get', extensionId: 'counter' }])
})
