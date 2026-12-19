// @vitest-environment jsdom
// One item model and one card for every Marketplace type, and one confirmation before anything is installed: an
// extension, a theme, an MCP server and a skill all ask with their name, type, publisher and what they use, and Cancel
// installs nothing. Also the cards' layout: sized by content, one left edge for the text, a first-sentence description
// that never ends on "…" after punctuation, a letter tile when there's no icon, and MCP servers' add action and import
// offer above the list rather than as a card.
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, ExtensionInfo, MarketEntry } from '@kothar/core/shared'
import { ConfirmDialog } from './controls.tsx'
import { cardText, hueOf, installConfirm, ITEM_TYPES, monogramOf } from './market-item.tsx'
import { changelogOf, MarketplaceDialog, releaseNotes, type Market } from './marketplace.tsx'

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

const preview = { bg: '#111', panel: '#222', text: '#eee', accent: '#8af' }
const entries: MarketEntry[] = [
  {
    id: 'pomodoro',
    kind: 'extension',
    name: 'Pomodoro',
    author: 'Ana',
    description: 'A timer for focused work. It rings when the time is up, and keeps a count of the day.',
    repo: 'ana/pomodoro',
    latest: { tag: 'v1.0.0', version: '1.0.0', uses: ['panels', 'commands'] },
  },
  {
    id: 'nord',
    kind: 'theme',
    name: 'Nord',
    author: 'Arctic',
    description: 'Cool blues.',
    repo: 'arctic/nord',
    latest: { tag: 'v1.0.0', version: '1.0.0', preview: { dark: preview, light: preview } },
  },
]
const info = (change: Partial<ExtensionInfo>): ExtensionInfo => ({ id: 'x', name: 'X', description: '', enabled: true, settings: [], values: {}, ...change })
const mcp = (offer?: { text: string; action?: string }) =>
  info({
    id: 'mcp',
    name: 'MCP servers',
    market: {
      kind: 'tool',
      uninstall: true,
      add: { label: 'Add your own server', item: 'add-own', hint: 'Paste an address or a command' },
      ...(offer && { offer }),
      items: [
        { id: 'github', name: 'GitHub', author: 'GitHub', description: 'Issues and pull requests', install: { action: 'add', uses: 'Gives agents its tools in your chats, reached at api.github.com' } },
        { id: 'weather', name: 'Weather', author: 'Ada', description: 'Forecasts', badge: { text: 'Community', tone: 'muted' }, install: { action: 'add' } },
      ],
    },
  })
const skills = () =>
  info({
    id: 'skills',
    name: 'Skills',
    market: {
      kind: 'skill',
      uninstall: true,
      items: [{ id: 'pdf', name: 'PDF', author: 'Anthropic', description: 'Work with PDF files', install: { action: 'install', uses: 'Instructions and files your agents can read' } }],
    },
  })
// Each section row's pane: a button that sends its install action, and one that doesn't install anything.
const panes: Market['marketViews'] = {
  'mcp:github': { view: { type: 'stack', children: [{ type: 'button', label: 'Add GitHub', action: { name: 'add' } }, { type: 'button', label: 'Docs', action: { name: 'docs' } }] } },
  'mcp:weather': { view: { type: 'button', label: 'Add Weather', action: { name: 'add' } } },
  'skills:pdf': { view: { type: 'button', label: 'Install', action: { name: 'install' } } },
}

function show(market: Partial<Market> = {}, sent: ClientMessage[] = []) {
  render(
    <MarketplaceDialog
      open
      close={() => {}}
      market={{ catalog: { entries }, themes: [], installed: [], marketFailures: {}, extensions: [mcp(), skills()], marketViews: panes, communityExtensions: true, ...market }}
      connected
      send={(m) => sent.push(m)}
    />,
  )
  return sent
}
const pickKind = (label: string) =>
  act(() => ([...document.querySelectorAll('[role="group"][aria-label="Category"] button')].find((b) => b.textContent === label) as HTMLElement).click())
const option = (name: string) => document.querySelector(`[role="option"][aria-label="${name}"]`) as HTMLElement
const pick = (name: string) => act(() => option(name).click())
const pane = (name: string) => document.querySelector(`article[aria-label="${name}"]`) as HTMLElement
const button = (scope: ParentNode, label: string) => [...scope.querySelectorAll('button')].find((b) => b.textContent === label) as HTMLButtonElement
const dialog = () => document.querySelector('[role="alertdialog"]') as HTMLElement | null
const answer = async (label: 'Install' | 'Cancel') => act(async () => button(dialog()!, label).click())
const installs = (sent: ClientMessage[]) =>
  sent.filter((m) => m.type === 'market.install' || (m.type === 'extension.market.action' && ['add', 'install'].includes(m.action.name)))

test('every type is drawn by the one card, which says its type only in data, in each view', () => {
  for (const view of ['grid', 'list', 'compact']) {
    localStorage.setItem('kothar.marketplaceView', view)
    show()
    const seen: Record<string, string> = {}
    for (const [tab, name, type] of [
      ['Extensions', 'Pomodoro', 'extension'],
      ['MCP servers', 'GitHub', 'tool'],
      ['Themes', 'Nord', 'theme'],
      ['Skills', 'PDF', 'skill'],
    ] as const) {
      pickKind(tab)
      const card = option(name)
      expect(card.getAttribute('data-market-item'), `${view} ${name}`).toBe(type)
      // The same component: the same element and classes, whatever the type.
      seen[type] = `${card.tagName} ${card.className}`
    }
    expect(new Set(Object.values(seen)).size, view).toBe(1)
  }
  // A type's own parts are all in one table.
  expect(Object.keys(ITEM_TYPES).sort()).toEqual(['extension', 'skill', 'theme', 'tool'])
})

test('an extension asks first with its name, type, publisher and uses; Cancel installs nothing', async () => {
  const sent = show()
  await act(async () => button(pane('Pomodoro'), 'Install').click())
  expect(dialog()!.textContent).toContain('Install Pomodoro?')
  expect(dialog()!.textContent).toContain('Extension · by Ana')
  expect(dialog()!.textContent).toContain('Uses: Adds panels · Adds commands')
  // Install has focus, so Enter installs; Esc and Cancel don't.
  expect(document.activeElement?.textContent).toBe('Install')
  await answer('Cancel')
  expect(installs(sent)).toEqual([])
  await act(async () => button(pane('Pomodoro'), 'Install').click())
  await answer('Install')
  expect(installs(sent)).toEqual([{ type: 'market.install', kind: 'extension', id: 'pomodoro', turnOn: true }])
})

test('a theme asks first too; Cancel installs nothing', async () => {
  const sent = show()
  pickKind('Themes')
  await act(async () => button(pane('Nord'), 'Install and use').click())
  expect(dialog()!.textContent).toContain('Install Nord?')
  expect(dialog()!.textContent).toContain('Theme · by Arctic')
  expect(dialog()!.textContent).toContain('Uses: Colours and fonts only; a theme runs no code')
  await answer('Cancel')
  expect(installs(sent)).toEqual([])
  expect(localStorage.getItem('kothar.theme')).toBeNull()
  await act(async () => button(pane('Nord'), 'Install and use').click())
  await answer('Install')
  expect(installs(sent)).toEqual([{ type: 'market.install', kind: 'theme', id: 'nord' }])
})

test("an MCP server's add action asks first, in the same words; Cancel sends nothing, and other actions never ask", async () => {
  const sent = show()
  pickKind('MCP servers')
  pick('GitHub')
  await act(async () => button(pane('GitHub'), 'Add GitHub').click())
  expect(dialog()!.textContent).toContain('Install GitHub?')
  expect(dialog()!.textContent).toContain('MCP server · by GitHub')
  expect(dialog()!.textContent).toContain('Uses: Gives agents its tools in your chats, reached at api.github.com')
  await answer('Cancel')
  expect(installs(sent)).toEqual([])
  await act(async () => button(pane('GitHub'), 'Docs').click())
  expect(dialog()).toBeNull()
  expect(sent.at(-1)).toMatchObject({ type: 'extension.market.action', item: 'github', action: { name: 'docs' } })
  await act(async () => button(pane('GitHub'), 'Add GitHub').click())
  await answer('Install')
  expect(installs(sent)).toEqual([{ type: 'extension.market.action', extensionId: 'mcp', item: 'github', action: { name: 'add' } }])
  // Without a line of its own, a server says what every MCP server uses.
  pick('Weather')
  await act(async () => button(pane('Weather'), 'Add Weather').click())
  expect(dialog()!.textContent).toContain('Uses: Gives agents its tools in your chats')
  await answer('Cancel')
})

test("a skill's install action asks first; Cancel sends nothing", async () => {
  const sent = show()
  pickKind('Skills')
  await act(async () => button(pane('PDF'), 'Install').click())
  expect(dialog()!.textContent).toContain('Install PDF?')
  expect(dialog()!.textContent).toContain('Skill · by Anthropic')
  await answer('Cancel')
  expect(installs(sent)).toEqual([])
  await act(async () => button(pane('PDF'), 'Install').click())
  await answer('Install')
  expect(installs(sent)).toEqual([{ type: 'extension.market.action', extensionId: 'skills', item: 'pdf', action: { name: 'install' } }])
})

test('the install confirmation is one shape for every type', () => {
  for (const type of Object.keys(ITEM_TYPES) as (keyof typeof ITEM_TYPES)[]) {
    const ask = installConfirm({ type, name: 'Thing', author: 'Someone' })
    expect(ask.text).toBe('Install Thing?')
    expect(ask.ok).toBe('Install')
    expect(ask.body!.split('\n')).toEqual([`${ITEM_TYPES[type].one} · by Someone`, expect.stringMatching(/^Uses: \S/)])
  }
})

test('grid cards size to their content, keep the text on one left edge, and show a first sentence', () => {
  localStorage.setItem('kothar.marketplaceView', 'grid')
  show()
  const card = option('Pomodoro')
  // No fixed height: the row's tallest card sets the row.
  expect(card.className).not.toMatch(/\bh-\d+/)
  expect(card.className).toContain('p-14')
  const text = card.querySelector('[data-market-text]')!
  expect(text.textContent).toBe('A timer for focused work.')
  expect(text.className).toContain('col-start-2')
  expect(text.className).toContain('line-clamp-2')
  // The grid keeps a gap from the bar above, and its focus shows on the picked card, not round the whole list.
  const list = document.querySelector('[role="listbox"]')!
  expect(list.className).toContain('p-12')
  expect(list.className).toContain('outline-none')
  expect(card.className).toContain('group-focus-visible/list:aria-selected:outline-accent')
})

test('a description is cut to its first sentence, never ending on a comma, colon or a dot before "…"', () => {
  expect(cardText('Bookmark any message to jump back to it later. Bookmarks are only for you.')).toBe('Bookmark any message to jump back to it later.')
  expect(cardText('What agents make for you to look at, use or keep: pages, apps.')).toBe('What agents make for you to look at, use or keep: pages, apps.')
  expect(cardText('Paste an address, a config snippet, or')).toBe('Paste an address, a config snippet, or')
  expect(cardText('Pages and apps:')).toBe('Pages and apps')
  expect(cardText('Reads e.g. notes')).toBe('Reads e.g. notes')
  // A long first sentence is cut between words, its trailing comma dropped before the "…".
  const long = 'What agents make for you to look at, use or keep: pages, small apps, React components, diagrams and documents.'
  expect(cardText(long)).toBe('What agents make for you to look at, use or keep: pages, small apps…')
  expect(cardText('At a usage limit, a turn carries on on the engine’s next saved account, then on the next engine you picked.')).toBe(
    'At a usage limit, a turn carries on on the engine’s next saved…',
  )
  for (const text of [long, 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen.']) {
    expect(cardText(text)).not.toMatch(/[,;:.]…$/)
    expect(cardText(text).length).toBeLessThanOrEqual(69)
  }
})

test('a card without its own icon gets a letter tile, tinted the same each time from its name', () => {
  localStorage.setItem('kothar.marketplaceView', 'grid')
  show()
  pickKind('MCP servers')
  const tile = option('GitHub').querySelector('[data-market-icon]')!
  expect(tile.getAttribute('data-market-icon')).toBe('letter')
  expect(tile.textContent).toBe('G')
  expect(hueOf('GitHub')).toBe(hueOf('GitHub'))
  expect(hueOf('GitHub')).not.toBe(hueOf('Weather'))
  expect(monogramOf('42 things')).toBe('4')
  expect(monogramOf('…')).toBeUndefined()
})

test("MCP servers' Add your own server is an action above the list, with the import offer as its own line", () => {
  show({ extensions: [mcp({ text: '3 servers to import from Claude Desktop and Claude Code', action: 'Import' }), skills()] })
  pickKind('MCP servers')
  const add = document.querySelector('[data-market-add]')!
  expect(add.closest('[role="listbox"]')).toBeNull()
  expect(add.className).toContain('border-dashed')
  expect(document.querySelector('[role="option"][aria-label="Add your own server"]')).toBeNull()
  const offer = document.querySelector('[data-market-offer]')!
  expect(offer.textContent).toBe('3 servers to import from Claude Desktop and Claude Code · Import')
  act(() => button(offer, 'Import').click())
  expect(document.querySelector('article[data-market-add-pane]')).not.toBeNull()
  // Only what's unusual is labelled: the community server, not the official one.
  expect(option('GitHub').textContent).not.toContain('Official')
  expect(option('Weather').textContent).toContain('Community')
})

test("an extension's uses are a tidy list, one per line", () => {
  show()
  const list = pane('Pomodoro').querySelector('ul[aria-label="Uses"]')!
  expect(list.className).toContain('flex-col')
  expect([...list.children].map((li) => li.textContent)).toEqual(['Adds panels', 'Adds commands'])
})

test("a release's Full Changelog, its address on the same line or the next, becomes a short link", () => {
  const url = 'https://github.com/billwang7599/kothar-bookmarks/commits/v1.0.0'
  expect(changelogOf(`**Full Changelog**: ${url}`)).toBe(url)
  expect(changelogOf(`Full Changelog:\n${url}`)).toBe(url)
  expect(releaseNotes(`Full Changelog:\n${url}`)).toBeUndefined()
  expect(releaseNotes(`- Faster\n\n**Full Changelog**: ${url}`)).toBe('- Faster')
  expect(changelogOf('- Faster')).toBeUndefined()
})
