// @vitest-environment jsdom
/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { checkTheme } from '@kothar/core/catalog-check'
import {
  previewOf,
  type ClientMessage,
  type InstalledItem,
  type MarketEntry,
  type ThemeFile,
} from '@kothar/core/shared'
import { ConfirmDialog, setToastSink, type ToastRequest } from './controls.tsx'
import { dropLookUps } from './market-lookup.ts'
import { installAnswered } from './market-sent.ts'
import { MarketplaceDialog, shownRows, type Market } from './marketplace.tsx'
import { reduce, initialState } from './state.ts'
import { SettingsDialog } from './settings.tsx'
import { chooseAppearance, setInstalledThemes, startAppearance } from './themes.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// jsdom gives import.meta.url a non-file scheme, so the path comes from the folder name.
const dir = join(import.meta.dirname, '../../core/src/test-themes')
const themeFile = (id: string): ThemeFile => checkTheme(JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8')))
const REPO = 'billwang7599/kothar-themes'
const entryOf = (theme: ThemeFile): MarketEntry => ({
  id: theme.id,
  kind: 'theme',
  name: theme.name,
  author: theme.author,
  description: theme.description,
  repo: REPO,
  latest: { tag: 'v1.0.0', version: theme.version, preview: previewOf(theme) },
})
const nord = themeFile('nord')
const entries = ['nord', 'gruvbox', 'catppuccin'].map((id) => entryOf(themeFile(id)))
const nordEntry = entries[0]!
const installedNord = (change: Partial<InstalledItem> = {}): InstalledItem => ({
  kind: 'theme',
  id: 'nord',
  name: 'Nord',
  version: nord.version,
  source: 'marketplace',
  repo: REPO,
  tag: 'v1.0.0',
  ...change,
})

let root: Root
let container: HTMLElement

beforeEach(() => {
  // An update one test sent and never answered isn't the next one's (market-sent.ts).
  dropLookUps()
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: !query.includes('max-width'), addEventListener: () => {} }))
  localStorage.clear()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  startAppearance()
  setInstalledThemes([])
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

// Opens the Marketplace on a category: Themes unless asked for Extensions, as most entries here are themes.
function show(market: Market, sent: ClientMessage[] = [], connected = true, kind: 'Themes' | 'Extensions' = 'Themes') {
  const startKind = kind === 'Themes' ? 'theme' : 'extension'
  render(<MarketplaceDialog open close={() => {}} market={market} connected={connected} send={(m) => sent.push(m)} startKind={startKind} />)
  return sent
}

const option = (name: string) => document.querySelector(`[role="option"][aria-label="${name}"]`) as HTMLElement | null
// Types into a box as a user would, so React's onChange sees it.
function setNativeValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}
const options = () => [...document.querySelectorAll('[role="option"]')].map((o) => o.getAttribute('aria-label'))
// Picks the entry in the list and returns its detail pane.
const row = (name: string) => {
  const o = option(name)
  if (!o) return null
  act(() => o.click())
  return document.querySelector(`article[aria-label="${name}"]`) as HTMLElement | null
}
const button = (within: Element | null, label: string) =>
  [...(within?.querySelectorAll('button') ?? [])].find((b) => b.textContent === label)
const type = (input: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const search = () => document.querySelector('input[type="search"][aria-label^="Search"]') as HTMLInputElement

test('opens as its own window, asks the core for the catalog and shows skeleton rows while it loads', () => {
  const sent = show({ marketFailures: {} })
  expect(sent).toEqual([{ type: 'marketplace.list' }])
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.querySelector('[data-popup-title]')?.textContent).toBe('Marketplace')
  expect(dialog.querySelectorAll('[data-skeleton]').length).toBeGreaterThan(0)
  expect(dialog.querySelector('[role="listbox"]')!.getAttribute('aria-busy')).toBe('true')
  expect(dialog.textContent).toContain('Loading the marketplace…')
})

test("doesn't ask while disconnected", () => {
  expect(show({ marketFailures: {} }, [], false)).toEqual([])
})

test('asks again when reopened after a failure, but not when it already has the catalog', () => {
  const sent = show({ catalog: { entries }, marketFailures: {} })
  expect(sent).toEqual([])
  render(<MarketplaceDialog open={false} close={() => {}} market={{ catalog: { error: 'x' }, marketFailures: {} }} connected send={(m) => sent.push(m)} />)
  render(<MarketplaceDialog open close={() => {}} market={{ catalog: { error: 'x' }, marketFailures: {} }} connected send={(m) => sent.push(m)} />)
  expect(sent).toEqual([{ type: 'marketplace.list' }])
})

const limitedEntry = (retryAt: number): MarketEntry => ({ ...nordEntry, latest: undefined, problem: 'Limit', retryAt })
const lists = (sent: ClientMessage[]) => sent.filter((m) => m.type === 'marketplace.list').length
const reopen = (market: Market, sent: ClientMessage[]) =>
  [false, true].forEach((open) => render(<MarketplaceDialog open={open} close={() => {}} market={market} connected send={(m) => sent.push(m)} startKind="theme" />))

test("reopened after GitHub's reset time, it asks once more for entries that didn't load, and never in a loop", () => {
  vi.useFakeTimers({ now: 1_800_000_000_000 })
  try {
    const waiting: Market = { catalog: { entries: [limitedEntry(Date.now() + 5 * 60_000), entries[1]!] }, marketFailures: {} }
    const sent = show(waiting)
    // Not over yet, so opening doesn't use up more of it; Refresh always may ask.
    expect(lists(sent)).toBe(0)
    act(() => (document.querySelector('[aria-label="Refresh"]') as HTMLElement).click())
    expect(lists(sent)).toBe(1)
    act(() => void vi.advanceTimersByTime(6 * 60_000))
    // Time passing asks nothing by itself.
    expect(lists(sent)).toBe(1)
    reopen(waiting, sent)
    expect(lists(sent)).toBe(2)
    // The answer fails again: shown, not asked for again until the next opening.
    const failed: Market = { catalog: { entries: [limitedEntry(0), entries[1]!] }, marketFailures: {} }
    show(failed, sent)
    act(() => void vi.advanceTimersByTime(60 * 60_000))
    expect(lists(sent)).toBe(2)
    reopen(failed, sent)
    expect(lists(sent)).toBe(3)
  } finally {
    vi.useRealTimers()
  }
})

test("doesn't ask again on opening for a problem of the release's own", () => {
  const { retryAt: _, ...none } = limitedEntry(0)
  expect(show({ catalog: { entries: [none] }, marketFailures: {} })).toEqual([])
})

test("never shows a time already past for GitHub's limit, also while it stays open, and what loaded stays installable", () => {
  vi.useFakeTimers({ now: 1_800_000_000_000 })
  try {
    const retryAt = Date.now() + 5 * 60_000
    const sent = show({ catalog: { entries: [limitedEntry(retryAt), entries[1]!] }, themes: [], installed: [], marketFailures: {} })
    const at = new Date(retryAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    const why = () => row('Nord')!.querySelector('[data-market-unavailable]')!.textContent
    expect(why()).toBe(`Should be available again at ${at}: GitHub's hourly limit on Marketplace look-ups is used up.`)
    act(() => void vi.advanceTimersByTime(5 * 60_000 + 100))
    expect(why()).toBe("GitHub's hourly limit on Marketplace look-ups was used up. Press Refresh to check again.")
    expect(sent).toEqual([])
    expect(button(row('Gruvbox'), 'Install and use')!.disabled).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})

test('says how old the list is while older versions stand in, and asks again on the next opening', () => {
  const old = (e: MarketEntry, hours: number): MarketEntry => ({ ...e, asOf: Date.now() - hours * 3_600_000 - 1000, retryAt: 0 })
  const market: Market = { catalog: { entries: [old(nordEntry, 3), old(entries[1]!, 1)] }, themes: [], installed: [], marketFailures: {} }
  const sent = show(market)
  // Opened on it: asked again, and the note waits for that answer.
  expect(lists(sent)).toBe(1)
  expect(document.querySelector('[data-market-saved]')).toBeNull()
  show({ ...market, catalog: { entries: market.catalog!.entries } }, sent)
  expect(document.querySelector('[data-market-saved]')!.textContent).toBe("Can't check for new versions right now. This list was saved 3h ago.")
  expect(button(row('Nord'), 'Install and use')!.disabled).toBe(false)
  show({ ...market, catalog: { entries } }, sent)
  expect(document.querySelector('[data-market-saved]')).toBeNull()
  expect(lists(sent)).toBe(1)
})

test('lists each theme with its author and description, and shows the picked one in detail with its colours', () => {
  show({ catalog: { entries }, themes: [], marketFailures: {} })
  expect(options()).toEqual(['Catppuccin', 'Gruvbox', 'Nord'])
  for (const entry of entries) {
    expect(option(entry.name)!.textContent).toContain(`by ${entry.author}`)
    const r = row(entry.name)!
    expect(r.textContent).toContain(entry.description)
    expect(button(r, 'Install and use')).toBeTruthy()
    expect(option(entry.name)!.getAttribute('aria-selected')).toBe('true')
  }
  const swatch = row('Nord')!.querySelector('[data-scheme="dark"]') as HTMLElement
  expect(swatch.style.background).toBe(hexToRgb(nordEntry.latest!.preview!.dark.bg))
  const light = row('Nord')!.querySelector('[data-scheme="light"]') as HTMLElement
  const parts = [...light.querySelectorAll('span')].map((s) => s.style.background)
  expect(parts).toEqual(
    expect.arrayContaining([nordEntry.latest!.preview!.light.panel, nordEntry.latest!.preview!.light.text, nordEntry.latest!.preview!.light.accent].map(hexToRgb)),
  )
})

test('picks the first entry at first, and the arrow keys move through the list', () => {
  show({ catalog: { entries }, themes: [], marketFailures: {} })
  expect(document.querySelector('article')!.getAttribute('aria-label')).toBe('Catppuccin')
  act(() => search().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  expect(document.querySelector('article')!.getAttribute('aria-label')).toBe('Gruvbox')
  act(() => search().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })))
  act(() => search().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })))
  expect(document.querySelector('article')!.getAttribute('aria-label')).toBe('Catppuccin')
})

test('the list is a Tab stop, and it and the search say which item is picked, as ↑↓ move it', () => {
  show({ catalog: { entries }, themes: [], marketFailures: {} })
  const list = document.querySelector('[role="listbox"][aria-label="Marketplace"]') as HTMLElement
  expect(list.tabIndex).toBe(0)
  expect(search().getAttribute('aria-controls')).toBe(list.id)
  const picked = () => document.getElementById(list.getAttribute('aria-activedescendant')!)?.getAttribute('aria-label')
  expect(picked()).toBe('Catppuccin')
  expect(search().getAttribute('aria-activedescendant')).toBe(list.getAttribute('aria-activedescendant'))
  act(() => search().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  expect(picked()).toBe('Gruvbox')
  expect(document.getElementById(search().getAttribute('aria-activedescendant')!)?.getAttribute('aria-selected')).toBe('true')
})

test('searches names, authors, descriptions and repos, and says when nothing matches', () => {
  show({ catalog: { entries }, themes: [], marketFailures: {} })
  type(search(), 'gruv')
  expect(options()).toEqual(['Gruvbox'])
  type(search(), nordEntry.author.toUpperCase())
  expect(options()).toContain('Nord')
  type(search(), 'no such thing')
  expect(options()).toEqual([])
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain('Nothing matches “no such thing”.')
})

test('filters by kind and by what is installed or has an update', () => {
  const extension: MarketEntry = {
    id: 'counter',
    kind: 'extension',
    name: 'Counter',
    author: 'Someone',
    description: 'Counts words.',
    repo: 'someone/counter',
    latest: { tag: 'v1.0.0', version: '1.0.0', uses: ['panels'] },
  }
  const old = installedNord({ version: '0.9.0' })
  const market: Market = { catalog: { entries: [...entries, extension] }, themes: [nord], installed: [old], marketFailures: {} }
  show(market, [], true, 'Extensions')
  expect(options()).toEqual(['Counter'])
  act(() => button(document.querySelector('[role="group"][aria-label="Category"]'), 'Themes')!.click())
  expect(options()).toEqual(['Catppuccin', 'Gruvbox', 'Nord'])
  expect(option('Nord')!.textContent).toContain('Update')
  // The Show menu's choices, checked through what they list.
  expect(shownRows(market, 'theme', 'installed', '').map((r) => r.id)).toEqual(['nord'])
  expect(shownRows(market, 'theme', 'updates', '').map((r) => r.id)).toEqual(['nord'])
  expect(shownRows(market, 'extension', 'installed', '')).toEqual([])
  const current = { ...market, installed: [installedNord()] }
  expect(shownRows(current, 'theme', 'updates', '')).toEqual([])
  // The filter row has no Show select; with an update waiting, one quiet link lists just those.
  expect(document.querySelector('[role="dialog"] button[aria-label="Show"]')).toBeNull()
  expect(document.querySelector('[data-market-show-chip="updates-available"]')!.textContent).toBe('1 update')
})

test("links each entry to its author's repo", () => {
  show({ catalog: { entries }, themes: [], marketFailures: {} })
  const link = row('Nord')!.querySelector('a')!
  expect(link.textContent).toBe('View on GitHub ↗')
  expect(link.getAttribute('href')).toBe(`https://github.com/${REPO}`)
  expect(link.getAttribute('target')).toBe('_blank')
})

test('installs a theme with Install and use, shows its progress, then puts it in use and offers Uninstall', async () => {
  const sent = show({ catalog: { entries }, themes: [], installed: [], marketFailures: {} })
  const install = button(row('Nord'), 'Install and use')!
  await act(async () => install.click())
  // A theme asks first too, as everything installed does.
  const asked = document.querySelector('[role="alertdialog"]')!
  expect(asked.textContent).toContain('Install Nord?')
  expect(asked.textContent).toContain('Theme')
  await act(async () => button(asked, 'Install')!.click())
  expect(sent.at(-1)).toEqual({ type: 'market.install', kind: 'theme', id: 'nord' })
  const installing = button(row('Nord'), 'Installing…')!
  expect(installing.disabled).toBe(true)
  expect(row('Nord')!.querySelector('[role="progressbar"]')!.getAttribute('aria-label')).toBe('Installing Nord')
  expect(option('Nord')!.textContent).toContain('Installing…')

  act(() => installAnswered({ type: 'market.installed', items: [installedNord()] }))
  show({ catalog: { entries }, themes: [nord], installed: [installedNord()], marketFailures: {} }, sent)
  expect(row('Nord')!.textContent).toContain(`Installed ${nord.version}`)
  expect(row('Nord')!.querySelector('[role="progressbar"]')).toBeNull()
  expect(button(row('Nord'), 'Install and use')).toBeUndefined()
  act(() => setInstalledThemes([nord]))
  expect(localStorage.getItem('kothar.theme')).toBe('nord')
  expect(document.documentElement.style.getPropertyValue('--bg')).toBe(nord.dark.bg)
  expect(button(row('Nord'), 'In use')!.disabled).toBe(true)

  await act(async () => button(row('Nord'), 'Uninstall')!.click())
  const dialog = document.querySelector('[role="alertdialog"]')!
  expect(dialog.textContent).toContain('Uninstall Nord?')
  expect(dialog.textContent).toContain('the window goes back to Default')
  expect(sent.at(-1)).toEqual({ type: 'market.install', kind: 'theme', id: 'nord' })
  await act(async () => button(dialog, 'Uninstall')!.click())
  expect(sent.at(-1)).toEqual({ type: 'market.uninstall', kind: 'theme', id: 'nord' })
})

test('a theme put in use (Install and use, or Use) says so with Undo, which goes back to the theme showing before', async () => {
  const toasts: ToastRequest[] = []
  setToastSink((toast) => toasts.push(toast))
  const gruvbox = themeFile('gruvbox')
  // Gruvbox is installed and showing; Nord is tried on with Install and use.
  act(() => setInstalledThemes([gruvbox]))
  act(() => chooseAppearance({ theme: 'gruvbox' }))
  const sent = show({ catalog: { entries }, themes: [gruvbox], installed: [], marketFailures: {} })
  const nordPane = row('Nord')
  await act(async () => button(nordPane, 'Install and use')!.click())
  await act(async () => button(document.querySelector('[role="alertdialog"]'), 'Install')!.click())
  expect(sent.at(-1)).toEqual({ type: 'market.install', kind: 'theme', id: 'nord' })
  act(() => setInstalledThemes([gruvbox, nord]))
  show({ catalog: { entries }, themes: [gruvbox, nord], installed: [installedNord()], marketFailures: {} }, sent)
  expect(localStorage.getItem('kothar.theme')).toBe('nord')
  expect(toasts.at(-1)?.message).toBe('Nord is in use')
  expect(toasts.at(-1)?.action?.label).toBe('Undo')
  // Undo: back to Gruvbox, and Nord stays installed (nothing is sent).
  const before = sent.length
  act(() => toasts.at(-1)!.action!.run())
  expect(localStorage.getItem('kothar.theme')).toBe('gruvbox')
  expect(sent).toHaveLength(before)
  // Use on an installed theme offers the same Undo.
  await act(async () => button(row('Nord'), 'Use')!.click())
  expect(localStorage.getItem('kothar.theme')).toBe('nord')
  expect(toasts.at(-1)?.message).toBe('Nord is in use')
  act(() => toasts.at(-1)!.action!.run())
  expect(localStorage.getItem('kothar.theme')).toBe('gruvbox')
  setToastSink(undefined)
})

test('shows why an install failed, inline, leaves the theme in use alone, and lets it be tried again', async () => {
  const sent = show({ catalog: { entries }, themes: [], installed: [], marketFailures: {} })
  const install = button(row('Nord'), 'Install and use')!
  const confirmed = async (click: () => void) => {
    await act(async () => click())
    await act(async () => button(document.querySelector('[role="alertdialog"]')!, 'Install')!.click())
  }
  await confirmed(() => install.click())
  const failed = (count: number) => {
    const error = "Couldn't reach GitHub: fetch failed"
    act(() => installAnswered({ type: 'market.installFailed', kind: 'theme', id: 'nord', error }))
    return { 'theme:nord': { error, count } }
  }
  show({ catalog: { entries }, themes: [], installed: [], marketFailures: failed(1) }, sent)
  // Node's own words stay out: the sentence says what to do (DESIGN.md → Never an exception message).
  expect(row('Nord')!.textContent).toContain("Couldn't reach the Marketplace. Check your connection and try again.")
  expect(row('Nord')!.textContent).not.toContain('fetch failed')
  expect(localStorage.getItem('kothar.theme')).not.toBe('nord')
  await confirmed(() => button(row('Nord'), 'Install and use')!.click())
  expect(button(row('Nord'), 'Installing…')).toBeTruthy()
  // The same error again still ends the install.
  show({ catalog: { entries }, themes: [], installed: [], marketFailures: failed(2) }, sent)
  expect(button(row('Nord'), 'Install and use')!.disabled).toBe(false)
  // A theme installed later, after the failure, isn't put in use by the earlier click.
  show({ catalog: { entries }, themes: [nord], installed: [installedNord()], marketFailures: failed(2) }, sent)
  expect(localStorage.getItem('kothar.theme')).not.toBe('nord')
})

test("offers an update when the author's latest release has another version, with its release notes", async () => {
  const old = installedNord({ version: '0.9.0' })
  const notes = { ...nordEntry, latest: { ...nordEntry.latest!, notes: 'Warmer greens.\nFixed contrast.' } }
  const sent = show({ catalog: { entries: [notes] }, themes: [{ ...nord, version: '0.9.0' }], installed: [old], marketFailures: {} })
  expect(row('Nord')!.textContent).toContain('Installed 0.9.0')
  expect(row('Nord')!.textContent).toContain(`Installed 0.9.0· ${nord.version} available`)
  expect(row('Nord')!.textContent).not.toContain('Latest')
  expect(row('Nord')!.textContent).toContain(`Release notes, ${nord.version}`)
  expect(row('Nord')!.textContent).toContain('Warmer greens.')
  await act(async () => button(row('Nord'), `Update to ${nord.version}`)!.click())
  const ask = document.querySelector('[role="alertdialog"]')!
  expect(ask.textContent).toContain(`Update Nord to ${nord.version}?0.9.0 → ${nord.version}`)
  await act(async () => button(ask as HTMLElement, 'Update')!.click())
  expect(sent.at(-1)).toEqual({ type: 'market.install', kind: 'theme', id: 'nord' })
  expect(button(row('Nord'), 'Updating…')).toBeTruthy()
})

test('links the changes beside Update, from the installed tag to the new one, with the notes on hover', () => {
  const newer = { ...nordEntry, latest: { ...nordEntry.latest!, tag: 'v1.1.0', notes: 'Warmer greens.' } }
  const old = installedNord({ version: '0.9.0' })
  show({ catalog: { entries: [newer] }, themes: [{ ...nord, version: '0.9.0' }], installed: [old], marketFailures: {} })
  const link = [...row('Nord')!.querySelectorAll('a')].find((a) => a.textContent === 'See changes')!
  expect(link.getAttribute('href')).toBe(`https://github.com/${REPO}/compare/v1.0.0...v1.1.0`)
  expect(link.getAttribute('target')).toBe('_blank')
  expect(link.dataset.hint).toBe('')
  expect(button(row('Nord'), `Update to ${nord.version}`)).toBeTruthy()
})

test('shows no changes link without a stored tag, or without an update', () => {
  const newer = { ...nordEntry, latest: { ...nordEntry.latest!, tag: 'v1.1.0' } }
  const seeChanges = () => [...row('Nord')!.querySelectorAll('a')].some((a) => a.textContent === 'See changes')
  const legacy: InstalledItem = { kind: 'theme', id: 'nord', name: 'Nord', version: '0.9.0', source: 'legacy' }
  show({ catalog: { entries: [newer] }, themes: [nord], installed: [legacy], marketFailures: {} })
  expect(button(row('Nord'), `Update to ${nord.version}`)).toBeTruthy()
  expect(seeChanges()).toBe(false)
  show({ catalog: { entries: [newer] }, themes: [nord], installed: [installedNord({ tag: undefined, version: '0.9.0' })], marketFailures: {} })
  expect(seeChanges()).toBe(false)
  show({ catalog: { entries: [newer] }, themes: [nord], installed: [installedNord()], marketFailures: {} })
  expect(seeChanges()).toBe(false)
})

test("says why an entry's release couldn't be read, with its Install kept in place but disabled", () => {
  const broken = { ...nordEntry, latest: undefined, problem: `${REPO} has no published release` }
  show({ catalog: { entries: [broken] }, themes: [], installed: [], marketFailures: {} })
  expect(row('Nord')!.querySelector('[data-market-unavailable]')!.textContent).toBe(`${REPO} has no published release`)
  expect(button(row('Nord'), 'Install and use')!.disabled).toBe(true)
})

test('marks a theme installed from a folder as Local, and never offers to update it', () => {
  const local = installedNord({ source: 'local', path: '/Users/me/my-theme', repo: undefined, tag: undefined, version: '0.1.0' })
  show({ catalog: { entries }, themes: [nord], installed: [local], marketFailures: {} })
  expect(row('Nord')!.textContent).toContain('Local')
  expect(option('Nord')!.textContent).toContain('Local')
  expect(button(row('Nord'), `Update to ${nord.version}`)).toBeUndefined()
  expect(button(row('Nord'), 'Uninstall')).toBeTruthy()
})

test('says the marketplace is unreachable, offers Retry, and still lists installed themes', () => {
  const error = "The marketplace answered 503"
  const market: Market = { catalog: { error }, themes: [nord], installed: [installedNord()], marketFailures: {} }
  // Opened after a failure, it asks again at once; the answer is the same failure.
  const sent = show(market)
  expect(sent).toEqual([{ type: 'marketplace.list' }])
  show({ ...market, catalog: { error } }, sent)
  const alert = document.querySelector('[role="dialog"] [role="alert"]')!
  expect(alert.textContent).toContain(error)
  act(() => button(alert, 'Try again')!.click())
  expect(sent.filter((m) => m.type === 'marketplace.list')).toHaveLength(2)
  // Loading again: the error gives way to skeleton rows below what's installed.
  expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull()
  expect(document.querySelectorAll('[data-skeleton]').length).toBeGreaterThan(0)
  expect(button(row('Nord'), 'Uninstall')).toBeTruthy()
  expect(row('Nord')!.textContent).not.toContain('No longer in the marketplace')
  // A fresh answer ends the loading.
  show({ ...market, catalog: { entries } }, sent)
  expect(document.querySelectorAll('[data-skeleton]')).toHaveLength(0)
})

test("offline with nothing installed, the failure is the one line: no \"No themes to show.\" under it repeating it", () => {
  const error = "Couldn't reach the marketplace: fetch failed"
  const sent = show({ catalog: { error }, themes: [], installed: [], marketFailures: {} })
  show({ catalog: { error }, themes: [], installed: [], marketFailures: {} }, sent)
  const list = document.querySelector('[role="listbox"][aria-label="Marketplace"]')!.parentElement!
  expect(list.querySelector('[role="alert"]')!.textContent).toContain("Couldn't reach the Marketplace.")
  expect(list.textContent).not.toMatch(/No themes to show|No themes in the marketplace/)
})

test('says when an installed theme left the marketplace', () => {
  show({ catalog: { entries: [] }, themes: [nord], installed: [installedNord()], marketFailures: {} })
  expect(row('Nord')!.textContent).toContain('No longer in the marketplace')
})

test('says when the marketplace is empty', () => {
  show({ catalog: { entries: [] }, themes: [], installed: [], marketFailures: {} }, [], true, 'Themes')
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain('No themes in the marketplace yet.')
})

test('the state keeps the catalog, what is installed and failures, and an install clears its failure', () => {
  let state = reduce(initialState, { type: 'marketplace.catalog', entries })
  expect(state.catalog).toEqual({ entries, error: undefined })
  state = reduce(state, { type: 'market.installFailed', kind: 'theme', id: 'nord', error: 'x' })
  state = reduce(state, { type: 'market.installFailed', kind: 'theme', id: 'nord', error: 'x' })
  expect(state.marketFailures['theme:nord']).toEqual({ error: 'x', count: 2 })
  state = reduce(state, { type: 'themes.updated', themes: [nord] })
  expect(state.themes).toEqual([nord])
  state = reduce(state, { type: 'market.installed', items: [installedNord()] })
  expect(state.installed).toEqual([installedNord()])
  expect(state.marketFailures).toEqual({})
})

function settingsAt(page: 'appearance' | 'community-extensions', openMarketplace: () => void) {
  render(
    <SettingsDialog
      open
      page={page}
      openPage={() => {}}
      close={() => {}}
      engines={[]}
      accounts={[]}
      extensions={[]}
      modelLists={{ chat: [], planning: [], searching: [], workers: [] }}
      workFolder={{ defaultPath: '/garage/work', canSandbox: true }}
      chooseWorkFolder={() => {}}
      market={{ catalog: { entries }, themes: [], marketFailures: {} }}
      openMarketplace={openMarketplace}
      connected
      send={() => {}}
    />,
  )
}

test('Settings’ Marketplace page (first under Installed) and Appearance open the Marketplace with Browse', () => {
  let opened = 0
  settingsAt('appearance', () => opened++)
  const tabs = [...document.querySelectorAll('[role="dialog"] [role="tab"]')].map((tab) => tab.textContent)
  expect(tabs.at(-1)).toBe('Marketplace')
  act(() => button(document.querySelector('[role="dialog"]'), 'Browse…')!.click())
  settingsAt('community-extensions', () => opened++)
  act(() => button(document.querySelector('[role="dialog"]'), 'Browse…')!.click())
  expect(opened).toBe(2)
})

function hexToRgb(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  return `rgb(${r}, ${g}, ${b})`
}

test("the list and the detail keep their scrollbars inset from the window's edges", () => {
  show({ marketFailures: {} })
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.querySelector('[role="listbox"]')!.classList).toContain('scroll-inset')
  expect(dialog.querySelectorAll('.scroll-inset').length).toBe(2)
})

test('the Marketplace has no All: it opens on the first category, then on the one picked last', () => {
  const market: Market = { catalog: { entries }, themes: [], installed: [], marketFailures: {} }
  const tabs = () => document.querySelector('[role="group"][aria-label="Category"]')
  const pressed = () => tabs()!.querySelector('[aria-pressed="true"]')!.textContent
  const view = (open: boolean, startKind?: 'skill') => (
    <MarketplaceDialog open={open} close={() => {}} market={market} connected send={() => {}} startKind={startKind} />
  )
  render(view(true))
  expect([...tabs()!.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Extensions', 'MCP servers', 'Themes', 'Skills'])
  expect(pressed()).toBe('Extensions')
  act(() => button(tabs(), 'Themes')!.click())
  expect(pressed()).toBe('Themes')
  render(view(false))
  render(view(true))
  expect(pressed()).toBe('Themes')
  // Asked for a category (the / picker's Browse skills…), it opens there, and the one picked last stays remembered.
  render(view(false))
  render(view(true, 'skill'))
  expect(pressed()).toBe('Skills')
  render(view(false))
  render(view(true))
  expect(pressed()).toBe('Themes')
})

test('a search looks through every category, grouped under their names, with each tab counting its matches', () => {
  const extension: MarketEntry = {
    kind: 'extension',
    id: 'nordic-notes',
    name: 'Nordic notes',
    author: 'Someone',
    description: 'Notes, the Nordic way',
    repo: 'someone/nordic',
    latest: { tag: 'v1.0.0', version: '1.0.0', uses: ['panels'] },
  }
  const market: Market = { catalog: { entries: [...entries, extension] }, themes: [], installed: [], marketFailures: {} }
  show(market, [], true, 'Extensions')
  const tabs = () => document.querySelector('[role="group"][aria-label="Category"]')!
  const search = document.querySelector('[role="dialog"] input[type="search"]') as HTMLInputElement
  expect(search.placeholder).toBe('Search the Marketplace')
  act(() => setNativeValue(search, 'nord'))
  expect(options()).toEqual(['Nordic notes', 'Nord'])
  expect([...document.querySelectorAll('[data-market-group]')].map((g) => g.getAttribute('data-market-group'))).toEqual(['extension', 'theme'])
  expect([...document.querySelectorAll('[data-market-group] > div:first-child')].map((h) => h.textContent)).toEqual(['Extensions1', 'Themes1'])
  // No tab is picked while searching; each says how many it matched.
  expect(tabs().querySelector('[aria-pressed="true"]')).toBeNull()
  expect([...tabs().querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Extensions1', 'MCP servers0', 'Themes1', 'Skills0'])
  // Picking a tab ends the search there.
  act(() => [...tabs().querySelectorAll('button')].find((b) => b.textContent?.startsWith('Themes'))!.click())
  expect(search.value).toBe('')
  expect(options()).toEqual(['Catppuccin', 'Gruvbox', 'Nord'])
  act(() => setNativeValue(search, 'nothing like it'))
  expect(document.querySelector('[role="listbox"]')!.textContent).toContain('Nothing matches “nothing like it”.')
})

test('the list shows as List, Grid or Compact, and the choice is remembered', () => {
  const market: Market = { catalog: { entries }, themes: [nord], installed: [installedNord()], marketFailures: {} }
  // The view is picked in the ⋯ (the shared Actions list), each a checked row.
  const pickView = (view: string) => {
    act(() => document.querySelector<HTMLButtonElement>('button[aria-label="More Marketplace actions"]')!.click())
    act(() => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent!.endsWith(`${view} view`))!.click())
  }
  const list = () => document.querySelector('[role="listbox"]') as HTMLElement
  show(market)
  expect(list().dataset.view).toBe('list')
  pickView('Grid')
  expect(list().dataset.view).toBe('grid')
  expect(localStorage.getItem('kothar.marketplaceView')).toBe('grid')
  // Each card is still an option with its name, author, description and install state.
  const card = option('Nord')!
  expect(card.textContent).toContain('by ')
  expect(card.textContent).toContain('Installed')
  expect(options()).toEqual(['Catppuccin', 'Gruvbox', 'Nord'])
  pickView('Compact')
  expect(option('Nord')!.textContent).not.toContain(nordEntry.description!)
  expect(options()).toHaveLength(3)

  // Opened again, it comes back in the view last chosen.
  act(() => root.unmount())
  root = createRoot(container)
  show(market)
  expect(list().dataset.view).toBe('compact')
})

test('in the grid, Left and Right on the list move one card, and Down past the end stays put', () => {
  localStorage.setItem('kothar.marketplaceView', 'grid')
  show({ catalog: { entries }, themes: [], installed: [], marketFailures: {} })
  const list = document.querySelector('[role="listbox"]') as HTMLElement
  const selected = () => document.querySelector('[role="option"][aria-selected="true"]')!.getAttribute('aria-label')
  const key = (k: string) => act(() => list.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })))
  expect(selected()).toBe('Catppuccin')
  key('ArrowRight')
  expect(selected()).toBe('Gruvbox')
  key('ArrowLeft')
  expect(selected()).toBe('Catppuccin')
  // jsdom lays nothing out, so all three cards count as one row: Down has no row to go to.
  key('ArrowDown')
  expect(selected()).toBe('Catppuccin')
})

test('an unknown saved view falls back to List', () => {
  localStorage.setItem('kothar.marketplaceView', 'mosaic')
  show({ catalog: { entries }, themes: [], marketFailures: {} })
  expect((document.querySelector('[role="listbox"]') as HTMLElement).dataset.view).toBe('list')
})

test('a failed install or update says why in plain words: offline, too slow, or GitHub\'s own sentence as it is', () => {
  const failed = (error: string) => ({ catalog: { entries }, themes: [], installed: [], marketFailures: { 'theme:nord': { error, count: 1 } } })
  const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  const sent = show(failed("Couldn't reach GitHub: fetch failed"))
  expect(row('Nord')!.textContent).toContain("You're offline. Try again once you're back online.")
  expect(row('Nord')!.textContent).not.toContain('fetch failed')
  onLine.mockReturnValue(true)
  show(failed("Couldn't reach manifest.json in someone/nord: it took too long"), sent)
  expect(row('Nord')!.textContent).toContain('The Marketplace took too long. Try again.')
  const limit = "GitHub's hourly limit on Marketplace look-ups is used up. Try again later."
  show(failed(limit), sent)
  expect(row('Nord')!.textContent).toContain(limit)
  onLine.mockRestore()
})
