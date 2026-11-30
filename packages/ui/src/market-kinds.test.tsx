// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, ExtensionInfo, MarketEntry } from '@kothar/core/shared'
import { ConfirmDialog } from './controls.tsx'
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
const kindButtons = () => [...document.querySelectorAll('[role="group"][aria-label="Kind"] button')]
const pickKind = (label: string) => act(() => (kindButtons().find((b) => b.textContent === label) as HTMLElement).click())
const options = () => [...document.querySelectorAll('[role="option"]')].map((o) => o.getAttribute('aria-label'))
const pick = (name: string) => act(() => (document.querySelector(`[role="option"][aria-label="${name}"]`) as HTMLElement).click())
const pane = (name: string) => document.querySelector(`article[aria-label="${name}"]`) as HTMLElement

test('the kinds are All, Extensions, Tools, Themes and Skills, and All lists every kind', () => {
  show({})
  expect(kindButtons().map((b) => b.textContent)).toEqual(['All', 'Extensions', 'Tools', 'Themes', 'Skills'])
  expect(options()).toEqual(['Pomodoro', 'GitHub', 'Linear', 'release-notes'])
  const search = document.querySelector('input[aria-label="Search the marketplace"]') as HTMLInputElement
  expect(search.placeholder).toBe('Search everything')
})

test('Tools lists what MCP servers offers, labelled Tool, and Installed keeps the added ones', () => {
  show({})
  pickKind('Tools')
  expect(options()).toEqual(['GitHub', 'Linear'])
  expect(document.querySelector('[role="option"][aria-label="GitHub"]')!.textContent).toContain('Tool')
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
  pickKind('Tools')
  pick('GitHub')
  expect(sent).toContainEqual({ type: 'extension.market.view', extensionId: 'mcp', item: 'github' })
  const article = pane('GitHub')
  expect(article.textContent).toContain('Not installed')
  expect(article.textContent).toContain('from MCP servers')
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

test('with MCP servers off, Tools says so and turns it on', () => {
  const sent: ClientMessage[] = []
  show({ extensions: [mcp(false), skills()] }, sent)
  pickKind('Tools')
  expect(options()).toEqual([])
  const list = document.querySelector('[role="listbox"]')!
  expect(list.textContent).toContain('MCP servers is off, so there are no tools to show. Turn it on to add tools.')
  act(() => ([...list.querySelectorAll('button')].find((b) => b.textContent === 'Turn on MCP servers') as HTMLElement).click())
  expect(sent).toContainEqual({ type: 'extension.setEnabled', extensionId: 'mcp', enabled: true })
})

test("an empty Skills tab says where else to add skills, and a tab nothing fills says that", () => {
  show({ extensions: [mcp(false), info({ ...skills(), market: { kind: 'skill', items: [], empty: 'No skills in the Marketplace yet.' } })] })
  pickKind('Skills')
  expect(document.querySelector('[role="listbox"]')!.textContent).toContain('No skills in the Marketplace yet.')
  show({ extensions: [] })
  pickKind('Tools')
  expect(document.querySelector('[role="listbox"]')!.textContent).toContain('No extension adds tools here.')
})

test('opening asks each extension with a tab for fresh rows', () => {
  const sent = show({})
  expect(sent).toEqual(
    expect.arrayContaining([
      { type: 'extension.settingsView.get', extensionId: 'mcp' },
      { type: 'extension.settingsView.get', extensionId: 'skills' },
    ]),
  )
})

test('the state keeps each pane by extension and row', () => {
  const state = reduce(initialState, { type: 'extension.marketView', extensionId: 'mcp', item: 'github', view: { type: 'empty', text: 'x' } })
  expect(state.marketViews['mcp:github']).toEqual({ view: { type: 'empty', text: 'x' }, error: undefined })
})
