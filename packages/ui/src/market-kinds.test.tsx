// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ExtensionView } from '@kothar/extension-api'
import type { ClientMessage, ExtensionInfo, MarketEntry } from '@kothar/core/shared'
import { ConfirmDialog } from './controls.tsx'
import { partsOf } from './market-page.tsx'
import { MarketplaceDialog, type Market } from './marketplace.tsx'
import { initialState, reduce } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: !query.includes('max-width'), addEventListener: () => {} }))
  localStorage.clear()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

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

const extensionEntry: MarketEntry = { id: 'pomodoro', kind: 'extension', name: 'Pomodoro', author: 'Ana', description: 'A timer', repo: 'ana/pomodoro' }
const info = (change: Partial<ExtensionInfo>): ExtensionInfo => ({ id: 'x', name: 'X', description: '', enabled: true, settings: [], values: {}, ...change })
const mcp = (enabled = true) =>
  info({
    id: 'mcp',
    name: 'MCP servers',
    enabled,
    market: {
      kind: 'tool',
      uninstall: true,
      ...(enabled && {
        items: [
          { id: 'github', name: 'GitHub', author: 'GitHub', description: 'Issues and pull requests', badge: { text: 'Official', tone: 'muted' } },
          { id: 'linear', name: 'Linear', author: 'Linear', description: 'Linear issues', installed: true },
        ],
      }),
    },
  })
const skills = (enabled = true) =>
  info({
    id: 'skills',
    name: 'Skills',
    enabled,
    market: {
      kind: 'skill',
      uninstall: true,
      empty: 'No skills in the Marketplace yet.',
      ...(enabled && { items: [{ id: 'release-notes', name: 'release-notes', description: 'Writes release notes', installed: true, badge: { text: 'On', tone: 'success' } }] }),
    },
  })

function show(market: Partial<Market>, sent: ClientMessage[] = []) {
  render(
    <MarketplaceDialog
      open
      close={() => {}}
      market={{ catalog: { entries: [extensionEntry] }, marketFailures: {}, extensions: [mcp(), skills()], ...market }}
      connected
      send={(m) => sent.push(m)}
    />,
  )
  return sent
}
const kindButtons = () => [...document.querySelectorAll('[role="group"][aria-label="Category"] button')]
const pickKind = (label: string) => act(() => (kindButtons().find((b) => b.textContent === label) as HTMLElement).click())
const options = () => [...document.querySelectorAll('[role="option"]')].map((o) => o.getAttribute('aria-label'))
const pick = (name: string) => act(() => (document.querySelector(`[role="option"][aria-label="${name}"]`) as HTMLElement).click())
const pane = (name: string) => document.querySelector(`article[aria-label="${name}"]`) as HTMLElement

test('the categories are Extensions, MCP servers, Themes and Skills, with no All; it opens on Extensions', () => {
  show({})
  expect(kindButtons().map((b) => b.textContent)).toEqual(['Extensions', 'MCP servers', 'Themes', 'Skills'])
  expect(document.querySelector('[role="group"][aria-label="Category"] [aria-pressed="true"]')!.textContent).toBe('Extensions')
  expect(options()).toEqual(['Pomodoro'])
  const search = document.querySelector('input[type="search"][aria-label^="Search"]') as HTMLInputElement
  expect(search.placeholder).toBe('Search the Marketplace')
})

test('a search finds MCP servers and skills from any tab, under their category, with no Add button', () => {
  show({ extensions: [mcp(), withAdd([{ id: 'git-notes', name: 'git-notes', installed: true }])] })
  pickKind('Skills')
  expect(addButton()).not.toBeNull()
  const search = document.querySelector('input[type="search"][aria-label^="Search"]') as HTMLInputElement
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'git')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(options()).toEqual(['GitHub', 'git-notes'])
  expect([...document.querySelectorAll('[data-market-group]')].map((g) => g.querySelector('[id^="market-group-"]')!.textContent)).toEqual(['MCP servers1', 'Skills1'])
  expect(addButton()).toBeNull()
  // A server found by search opens its own pane, drawn by MCP servers, as from its tab.
  pick('GitHub')
  expect(pane('GitHub')).not.toBeNull()
  // The category labels in the search say what kind it is, so the pane doesn't (DESIGN.md → The detail pane).
  expect(pane('GitHub').textContent).not.toContain('from MCP servers')
})

test('MCP servers lists what MCP servers offers, and Installed keeps the added ones', () => {
  show({})
  pickKind('MCP servers')
  // What the user has comes first, under Installed; the rest under Available.
  expect(options()).toEqual(['Linear', 'GitHub'])
  expect([...document.querySelectorAll('[data-market-group]')].map((g) => g.querySelector('[id^="market-group-"]')!.textContent)).toEqual(['Installed1', 'Available1'])
  // The tab says what they are, so the rows don't.
  expect(document.querySelector('[role="option"][aria-label="GitHub"]')!.textContent).not.toContain('MCP server')
  expect(document.querySelector('[role="option"][aria-label="GitHub"]')!.textContent).toContain('Official')
  expect(document.querySelector('[role="option"][aria-label="Linear"]')!.textContent).toContain('Installed')
})

test("a tool's pane is drawn by its extension: asked for when picked, and its buttons go back to it", () => {
  const sent: ClientMessage[] = []
  show(
    {
      marketViews: { 'mcp:github': { view: { type: 'button', label: 'Add', action: { name: 'add' } } } },
    },
    sent,
  )
  pickKind('MCP servers')
  pick('GitHub')
  expect(sent).toContainEqual({ type: 'extension.market.view', extensionId: 'mcp', item: 'github' })
  const article = pane('GitHub')
  // Said once: "by GitHub", with no kind label (the tab names it) and no "Not installed" (its Add box says so).
  expect(article.textContent).toContain('by GitHub')
  expect(article.textContent).not.toContain('Not installed')
  expect(article.textContent).not.toContain('from MCP servers')
  expect(article.querySelector('[data-market-state]')!.textContent).toBe('')
  act(() => ([...article.querySelectorAll('button')].find((b) => b.textContent === 'Add') as HTMLElement).click())
  expect(sent).toContainEqual({ type: 'extension.market.action', extensionId: 'mcp', item: 'github', action: { name: 'add' } })
})

test('Uninstall on an installed skill asks first, then tells its extension', async () => {
  const sent: ClientMessage[] = []
  show({}, sent)
  pickKind('Skills')
  pick('release-notes')
  act(() => ([...pane('release-notes').querySelectorAll('button')].find((b) => b.textContent === 'Uninstall') as HTMLElement).click())
  const dialog = document.querySelector('[role="alertdialog"]') as HTMLElement
  expect(dialog.textContent).toContain('Agents stop seeing it')
  await act(async () => ([...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Uninstall') as HTMLElement).click())
  expect(sent).toContainEqual({ type: 'extension.market.uninstall', extensionId: 'skills', item: 'release-notes' })
})

test('with MCP servers off, its tab says so and turns it on', () => {
  const sent: ClientMessage[] = []
  show({ extensions: [mcp(false), skills()] }, sent)
  pickKind('MCP servers')
  expect(options()).toEqual([])
  const list = document.querySelector('[role="listbox"]')!
  expect(list.textContent).toContain('MCP servers is off, so there are no MCP servers to show. Turn it on to add MCP servers.')
  act(() => ([...list.querySelectorAll('button')].find((b) => b.textContent === 'Turn on MCP servers') as HTMLElement).click())
  expect(sent).toContainEqual({ type: 'extension.setEnabled', extensionId: 'mcp', enabled: true })
})

test("an empty Skills tab says where else to add skills, and a tab nothing fills says that", () => {
  show({ extensions: [mcp(false), info({ ...skills(), market: { kind: 'skill', items: [], empty: 'No skills in the Marketplace yet.' } })] })
  pickKind('Skills')
  expect(document.querySelector('[role="listbox"]')!.textContent).toContain('No skills in the Marketplace yet.')
  show({ extensions: [] })
  pickKind('MCP servers')
  expect(document.querySelector('[role="listbox"]')!.textContent).toContain('No extension adds MCP servers here.')
})

test('opening asks each extension with a tab for fresh rows, and closing says it no longer shows them', () => {
  const sent = show({})
  expect(sent).toEqual(
    expect.arrayContaining([
      { type: 'extension.settingsView.get', extensionId: 'mcp', place: 'market' },
      { type: 'extension.settingsView.get', extensionId: 'skills', place: 'market' },
    ]),
  )
  expect(sent.filter((m) => m.type === 'extension.settingsView.close')).toEqual([])
  // Closed: an extension in a process of its own may be stopped for idling again.
  act(() => root.unmount())
  root = createRoot(container)
  expect(sent.filter((m) => m.type === 'extension.settingsView.close')).toEqual([
    { type: 'extension.settingsView.close', extensionId: 'mcp', place: 'market' },
    { type: 'extension.settingsView.close', extensionId: 'skills', place: 'market' },
  ])
})

test('the state keeps each pane by extension and row', () => {
  const state = reduce(initialState, { type: 'extension.marketView', extensionId: 'mcp', item: 'github', view: { type: 'empty', text: 'x' } })
  expect(state.marketViews['mcp:github']).toEqual({ view: { type: 'empty', text: 'x' }, error: undefined })
})

const withAdd = (items: NonNullable<ExtensionInfo['market']>['items']) =>
  info({ ...skills(), market: { kind: 'skill', uninstall: true, items, add: { label: 'Add skill', item: '+add', hint: 'Write or import one' } } })
const addButton = () => document.querySelector('[data-market-add]') as HTMLButtonElement | null

test('the Skills tab has Add skill at the top, which opens the pane its extension draws; Extensions has none', () => {
  const sent = show({ extensions: [withAdd([{ id: 'tidy', name: 'tidy', installed: true }, { id: 'pdf', name: 'PDF', author: 'Anthropic' }])] })
  expect(addButton()).toBeNull()
  pickKind('Skills')
  // An action, not a card among the skills: a dashed + tile with its hint under the label.
  expect(addButton()!.textContent).toBe('+Add skillWrite or import one')
  expect(options()).toEqual(['tidy', 'PDF'])
  act(() => addButton()!.click())
  expect(addButton()!.getAttribute('aria-pressed')).toBe('true')
  expect(pane('Add skill')).not.toBeNull()
  expect(document.querySelectorAll('[role="option"][aria-selected="true"]')).toHaveLength(0)
  expect(sent).toContainEqual({ type: 'extension.market.view', extensionId: 'skills', item: '+add' })
  // Picking a row leaves the Add pane.
  pick('PDF')
  expect(pane('Add skill')).toBeNull()
  expect(addButton()!.getAttribute('aria-pressed')).toBe('false')
})

test('a skill saved from the Add pane is picked once its extension lists it', () => {
  const state = { ...initialState, catalog: { entries: [] }, extensions: [withAdd([{ id: 'pdf', name: 'PDF' }])] }
  const sent: ClientMessage[] = []
  const draw = (extensions: ExtensionInfo[]) =>
    render(
      <MarketplaceDialog
        open
        startKind="skill"
        close={() => {}}
        market={{ ...state, marketFailures: {}, extensions, marketViews: { 'skills:+add': { view: { type: 'button', label: 'Save skill', action: { name: 'write' } } } } }}
        connected
        send={(m) => sent.push(m)}
      />,
    )
  draw(state.extensions)
  act(() => addButton()!.click())
  const save = [...pane('Add skill').querySelectorAll('button')].find((b) => b.textContent === 'Save skill')!
  act(() => save.click())
  expect(sent).toContainEqual({ type: 'extension.market.action', extensionId: 'skills', item: '+add', action: { name: 'write' } })
  draw([withAdd([{ id: 'tidy', name: 'tidy', installed: true }, { id: 'pdf', name: 'PDF' }])])
  expect(pane('Add skill')).toBeNull()
  expect(pane('tidy')).not.toBeNull()
  expect(document.querySelector('[role="option"][aria-label="tidy"]')!.getAttribute('aria-selected')).toBe('true')
})

test('with nothing installed but some to add, no empty Installed group: the Add tile above says how; a search hides it too', () => {
  show({ extensions: [withAdd([{ id: 'pdf', name: 'PDF' }])] })
  pickKind('Skills')
  // Hide what's empty (DESIGN.md): no "Installed 0" over a line repeating the Add skill tile right above it.
  expect(document.querySelector('[data-market-group="installed"]')).toBeNull()
  expect(document.querySelector('[data-market-add]')).not.toBeNull()
  expect(document.querySelector('[data-market-group="available"]')!.textContent).toContain('PDF')
  const search = document.querySelector('input[type="search"][aria-label^="Search"]') as HTMLInputElement
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'pdf')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(document.querySelector('[data-market-group="installed"]')).toBeNull()
  expect(options()).toEqual(['PDF'])
})

test('every type’s page has the same top: its name, its links in one look, then a full-size Install', async () => {
  const skillView: ExtensionView = {
    type: 'stack',
    children: [
      { type: 'text', text: 'Makes PDFs.' },
      { type: 'link', text: 'View on GitHub ↗', url: 'https://github.com/anthropics/skills' },
      { type: 'row', children: [{ type: 'button', label: 'Install', variant: 'primary', action: { name: 'install' } }] },
      { type: 'text', text: 'Its SKILL.md.' },
    ],
  }
  const listed: MarketEntry = { id: 'counter', kind: 'extension', name: 'Counter', author: 'Someone', description: 'Counts.', repo: 'someone/counter', latest: { tag: 'v1', version: '1.0.0', uses: [] } }
  const pdf = info({ ...skills(), market: { kind: 'skill', uninstall: true, items: [{ id: 'pdf', name: 'PDF', author: 'Anthropic', install: { action: 'install' } }] } })
  const sent = show({ catalog: { entries: [listed] }, extensions: [pdf], marketViews: { 'skills:pdf': { view: skillView } } })
  const top = (name: string) => {
    const [head, actions] = [...pane(name).children]
    const link = head!.querySelector('a')!
    return { name: head!.querySelector('h3')!.textContent, link: [link.textContent, link.className], install: [actions!.querySelector('button')!.textContent, actions!.querySelector('button')!.className] }
  }
  pick('Counter')
  const extension = top('Counter')
  pickKind('Skills')
  pick('PDF')
  expect(top('PDF')).toEqual({ ...extension, name: 'PDF' })
  // Moved, not repeated; the rest of what the extension drew follows in its order.
  expect(pane('PDF').querySelectorAll('a')).toHaveLength(1)
  expect(pane('PDF').textContent).toMatch(/Install.*Makes PDFs\..*Its SKILL\.md\./)
  // The question still comes first.
  act(() => ([...pane('PDF').querySelectorAll('button')].find((b) => b.textContent === 'Install') as HTMLElement).click())
  expect(document.querySelector('[role="alertdialog"]')!.textContent).toContain('Install PDF?')
  expect(sent.some((m) => m.type === 'extension.market.action')).toBe(false)
})

test("a server's form has a full-size Add while it's the way to add it, and small buttons once it's installed", async () => {
  const form: ExtensionView = { type: 'form', key: 'add', fields: [{ name: 'token', label: 'Key' }], submit: { label: 'Add', action: 'add' }, cancel: { label: 'Cancel', action: { name: 'cancelAdd' } } }
  show({ marketViews: { 'mcp:github': { view: { type: 'stack', children: [form] } }, 'mcp:linear': { view: { type: 'stack', children: [form] } } } })
  pickKind('MCP servers')
  pick('GitHub')
  const sizes = (name: string) => [...pane(name).querySelectorAll('form button')].map((b) => [b.textContent, b.className.includes('h-control')])
  expect(sizes('GitHub')).toEqual([['Add', true], ['Cancel', true]])
  pick('Linear')
  expect(sizes('Linear')).toEqual([['Add', false], ['Cancel', false]])
})

test('partsOf leaves an install button inside a form, a Kothar link and a view with nothing to move where they are', () => {
  const form: ExtensionView = { type: 'form', key: 'add', fields: [], submit: { label: 'Add', action: 'add' } }
  const kothar: ExtensionView = { type: 'link', text: 'Settings', url: 'kothar:settings/mcp' }
  const view: ExtensionView = { type: 'stack', children: [form, kothar] }
  expect(partsOf(view, 'add')).toEqual({ links: [], button: undefined, view })
  expect(partsOf({ type: 'button', label: 'Add', action: { name: 'add' } }, 'add').button).toBeUndefined()
  expect(partsOf(undefined, 'add')).toEqual({ links: [], view: undefined })
})

test('the category names sit in the middle of their tabs', () => {
  show({})
  for (const tab of document.querySelectorAll('[aria-label="Category"] button')) expect(tab.className).toMatch(/\bplace-items-center\b/)
})
