// @vitest-environment jsdom
// The Marketplace's calm pass: one filter row (categories, search, sort), Show and View in the ⋯, and a detail pane
// that names the repo with one link and says the trust warning in one muted line.
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { InstalledItem, MarketEntry } from '@kothar/core/shared'
import { ConfirmDialog } from './controls.tsx'
import { MarketplaceDialog, TRUST_LINE, type Market } from './marketplace.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: !query.includes('max-width'), addEventListener: () => {} }))
  vi.stubGlobal('fetch', () => Promise.reject(new Error('no network in tests')))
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
          <Tooltip.Provider delayDuration={0}>
            {node}
            <ConfirmDialog />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const counter: MarketEntry = {
  id: 'counter',
  kind: 'extension',
  name: 'Counter',
  author: 'Someone',
  description: 'Counts words.',
  repo: 'someone/counter',
  latest: { tag: 'v1.1.0', version: '1.1.0', uses: ['run', 'network', 'sendMessages', 'accounts', 'panels'] },
}
const pomodoro: MarketEntry = { id: 'pomodoro', kind: 'extension', name: 'Pomodoro', author: 'Ana', description: 'A timer.', repo: 'ana/pomodoro', latest: { tag: 'v1.0.0', version: '1.0.0', uses: [] } }
const installed: InstalledItem = { kind: 'extension', id: 'counter', name: 'Counter', version: '1.0.0', source: 'marketplace', repo: 'someone/counter', tag: 'v1.0.0' }

function show(market: Partial<Market> = {}, catalogOn = true) {
  const full: Market = { catalog: { entries: [counter, pomodoro] }, marketFailures: {}, ...market }
  render(<MarketplaceDialog open startKind="extension" close={() => {}} market={full} connected send={() => {}} catalogOn={catalogOn} />)
}

const dialog = () => document.querySelector('[role="dialog"]')!
const listed = () => [...document.querySelectorAll('[role="listbox"] [role="option"]')].map((o) => o.getAttribute('aria-label'))
const openMore = () => act(() => document.querySelector<HTMLButtonElement>('button[aria-label="More Marketplace actions"]')!.click())
// A menu row's name, without its tick and the screen readers' "(selected)".
const nameOf = (row: Element) => row.textContent!.replace('✓', '').replace('(selected) ', '')
const menuRows = () => [...document.querySelectorAll('[data-menu] [role="option"]')].map(nameOf)
const menuRow = (label: string) => [...document.querySelectorAll<HTMLElement>('[data-menu] [role="option"]')].find((o) => nameOf(o) === label)!
const ticked = () => [...document.querySelectorAll('[data-menu] [role="option"]')].filter((o) => o.textContent!.includes('(selected)')).map(nameOf)
const pick = (name: string) => {
  act(() => document.querySelector<HTMLElement>(`[role="option"][aria-label="${name}"]`)!.click())
  return document.querySelector(`article[aria-label="${name}"]`) as HTMLElement
}

test('one filter row: the categories first, then the search and the sort; no view switch or Show select', () => {
  show()
  const rows = dialog().querySelectorAll('[data-market-toolbar]')
  expect(rows).toHaveLength(1)
  const row = rows[0]!
  const tabs = row.querySelector('[role="group"][aria-label="Category"]')!
  const search = row.querySelector('input[type="search"][aria-label^="Search"]')!
  expect(tabs).not.toBeNull()
  expect(search).not.toBeNull()
  expect(row.querySelector('[data-sort]')).not.toBeNull()
  // The tabs come before the search, where the eye lands first.
  expect(tabs.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(dialog().querySelector('[role="group"][aria-label="View"]')).toBeNull()
  expect(dialog().querySelector('button[aria-label="Show"]')).toBeNull()
  // Nothing narrowed and nothing to update: no chip either.
  expect(row.querySelector('[data-market-show-chip]')).toBeNull()
  // Still no All tab.
  expect([...tabs.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Extensions', 'MCP servers', 'Themes', 'Skills'])
})

test("Show and View sit in the ⋯ as checked rows; a narrowed list says so beside the search, and a click shows everything", () => {
  show({ installed: [installed] })
  openMore()
  // The ⋯ is the shared flat Actions list: each row names its axis, and the current choice of each is ticked.
  expect(menuRows()).toEqual(['Show everything', 'Show installed', 'Show updates (1)', 'List view', 'Grid view', 'Compact view', 'Install from folder…'])
  expect(ticked()).toEqual(['Show everything', 'List view'])
  act(() => menuRow('Show installed').click())
  expect(listed()).toEqual(['Counter'])
  const chip = document.querySelector('[data-market-toolbar] [data-market-show-chip="installed"]') as HTMLElement
  expect(chip.textContent).toBe('Installed')
  act(() => chip.click())
  expect(listed()).toEqual(['Counter', 'Pomodoro'])
  // With everything shown again, the one update waiting is a quiet link that lists just it.
  const updates = document.querySelector('[data-market-show-chip="updates-available"]') as HTMLElement
  expect(updates.textContent).toBe('1 update')
  act(() => updates.click())
  expect(listed()).toEqual(['Counter'])
})

test('with the Marketplace off, the ⋯ still picks the view but offers no Install from folder', () => {
  show({ catalog: undefined }, false)
  openMore()
  expect(menuRows()).toEqual(['Show everything', 'Show installed', 'Show updates', 'List view', 'Grid view', 'Compact view'])
  expect(document.querySelector('[data-market-off]')!.textContent).toContain('The Marketplace is off')
})

test('the detail names the repo with one "View on GitHub" link, not its address, and no kind label', () => {
  show()
  const article = pick('Counter')
  expect(article.querySelector('h3')!.textContent).toBe('Counter')
  expect(article.textContent).not.toContain('github.com')
  const link = article.querySelector('a[data-market-repo]') as HTMLAnchorElement
  expect(link.textContent).toBe('View on GitHub ↗')
  expect(link.href).toBe('https://github.com/someone/counter')
  expect(link.target).toBe('_blank')
  expect(link.rel).toContain('noreferrer')
})

test('the trust warning is one muted line with the rest behind ⓘ; only uses that act as you are amber', () => {
  show()
  const article = pick('Counter')
  const warning = article.querySelector('[data-market-warning]') as HTMLElement
  expect(warning.textContent).toBe(TRUST_LINE)
  expect(warning.className).toContain('text-muted')
  expect(warning.querySelector('[data-row-more]')).not.toBeNull()
  expect(article.querySelector('p.text-amber')).toBeNull()
  const uses = [...article.querySelectorAll('ul[aria-label="What Counter asks for"] [data-tag]')]
  const amber = uses.filter((tag) => tag.className.includes('text-amber')).map((tag) => tag.textContent)
  expect(amber).toEqual(['Sends as you', 'Engine accounts'])
  expect(uses.find((tag) => tag.textContent === 'Programs')!.className).toContain('text-muted')
})

test('the search box says Marketplace one way, in its placeholder and its label alike (N-12)', () => {
  show()
  const search = dialog().querySelector<HTMLInputElement>('input[type="search"]')!
  expect(search.placeholder).toBe('Search the Marketplace')
  expect(search.getAttribute('aria-label')).toBe(search.placeholder)
})

test("an item's tags are one Tab stop, ← → move between them, and each still shows its meaning when focused (N-11)", () => {
  show()
  const article = pick('Counter')
  const tags = [...article.querySelectorAll<HTMLElement>('ul[aria-label="What Counter asks for"] [data-tag]')]
  expect(tags.length).toBeGreaterThan(2)
  // One Tab stop: the first tag; the rest are reached by arrows.
  expect(tags.filter((t) => t.tabIndex === 0)).toEqual([tags[0]])
  expect(tags.slice(1).every((t) => t.tabIndex === -1)).toBe(true)
  act(() => tags[0]!.focus())
  const key = (k: string) => act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })))
  key('ArrowRight')
  expect(document.activeElement).toBe(tags[1])
  key('End')
  expect(document.activeElement).toBe(tags[tags.length - 1])
  key('ArrowLeft')
  expect(document.activeElement).toBe(tags[tags.length - 2])
  key('Home')
  expect(document.activeElement).toBe(tags[0])
})
