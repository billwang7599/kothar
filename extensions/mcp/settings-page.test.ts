import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExtensionContext, ExtensionHost, ExtensionView } from '@kothar/extension-api'
import { afterEach, expect, it } from 'vitest'
import { BUNDLED } from './catalog.ts'
import { openClients } from './clients.ts'
import { ADD_OWN, marketSection } from './market.ts'
import { pageAction, renderPage, type PageState } from './settings-view.ts'
import { openStore, type ServerConfig } from './store.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const server = (change: Partial<ServerConfig> = {}): ServerConfig => ({
  id: 'broken',
  name: 'Broken',
  enabled: true,
  transport: 'stdio',
  command: process.execPath,
  args: ['-e', 'console.error("bad token"); process.exit(1)'],
  approval: 'ask',
  spaces: 'all',
  addedAt: '2026-11-01T00:00:00.000Z',
  ...change,
})

function page() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-mcp-settings-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(dir)
  const clients = openClients({ store, home: tmpdir(), now: () => Date.now(), record: () => {}, idleMs: () => 60_000 })
  cleanups.push(() => clients.stopAll())
  const host = {
    now: () => Date.now(),
    refresh: () => {},
    chats: () => [
      { id: 's1', name: 'Game', archived: false, keepsContext: true },
      { id: 's2', name: 'Site', archived: false, keepsContext: true },
    ],
  } as unknown as ExtensionHost
  const state: PageState = {}
  const deps = { store, clients, catalog: () => BUNDLED, host }
  const view = () => renderPage(state, deps)
  const act = (name: string, value?: unknown) => pageAction({ name, ...(value !== undefined && { value: value as never }) }, state, deps)
  // The Tools tab, where servers are added: a row's pane, and its actions.
  const tools = marketSection(() => deps)
  const context = { host, values: {} } as ExtensionContext
  const tab = {
    view: (item: string) => tools.render(item, context) as Promise<ExtensionView>,
    act: (item: string, name: string, value?: unknown) => tools.onAction!({ name, ...(value !== undefined && { value: value as never }) }, item, context),
  }
  return { store, state, view, act, tab }
}

// Every view in the tree, depth first, with the card it's in.
function flat(view: ExtensionView, card?: string, out: { view: ExtensionView; card?: string }[] = []) {
  out.push({ view, card })
  const inner = view.type === 'card' ? view.title : card
  for (const child of 'children' in view && Array.isArray(view.children) ? (view.children as ExtensionView[]) : []) flat(child, inner, out)
  return out
}
const textsIn = (view: ExtensionView, card: string) =>
  flat(view).filter((v) => v.card === card && v.view.type === 'text').map((v) => (v.view as { text: string }).text)

it('shows a Test connection result in its server’s card, not at the top of the page', async () => {
  const p = page()
  p.store.put(server())
  await p.act('open', 'broken')
  await p.act('test', 'broken')
  const top = (p.view() as { children: ExtensionView[] }).children[0]!
  expect(JSON.stringify(top)).not.toContain('bad token')
  expect(textsIn(p.view(), 'Broken').filter((t) => t.includes('bad token'))).toHaveLength(1)
})

it('has no Add of its own: adding servers is the Tools tab’s, and Your servers stays', () => {
  const p = page()
  const shown = JSON.stringify(p.view())
  expect(shown).toContain('"text":"Your servers"')
  for (const gone of ['Add a server', 'Search the catalog', '"label":"Catalog"', '"label":"Check"', 'Import from other apps']) expect(shown).not.toContain(gone)
  expect(shown).toContain('Add one in the Tools tab (Open Tools, above)')
})

it('in the Tools tab, shows an Add error under its form, and says beside Add that a new server stays off', async () => {
  const p = page()
  await p.tab.act('brave-search', 'add', { token: '' })
  const card = flat(await p.tab.view('brave-search')).find((v) => v.view.type === 'card' && v.view.title.startsWith('Add '))!.view
  const form = flat(card).find((v) => v.view.type === 'form')!.view as { error?: string; submit: { label: string } }
  expect(form.submit.label).toBe('Add')
  expect(form.error).toBeTruthy()
  expect(JSON.stringify(card)).toContain('It stays off until you turn it on.')
  await p.tab.act(ADD_OWN, 'pastePreview', { text: 'npx -y some-mcp' })
  const shown = JSON.stringify(await p.tab.view(ADD_OWN))
  expect(shown).toContain('"label":"Add","variant":"primary"')
  expect(shown.match(/It stays off until you turn it on\./g)?.length).toBe(1)
})

it('has two pickers on each server, Ask before calls and Spaces (on in every space, or off unless a space turns it on), and keeps only Remove in ⋯', async () => {
  const p = page()
  p.store.put(server())
  await p.act('open', 'broken')
  const card = flat(p.view()).find((v) => v.view.type === 'card' && v.view.title === 'Broken')!.view
  const pickers = flat(card).filter((v) => v.view.type === 'segmented').map((v) => v.view as { label: string; action: string; value: string })
  expect(pickers.map((s) => [s.label, s.value])).toEqual([
    ['Ask before Broken\'s calls', 'ask'],
    ['Whether spaces get Broken', 'all'],
  ])
  const menu = flat(card).find((v) => v.view.type === 'menu')!.view as { items: { label?: string }[] }
  expect(menu.items.map((i) => i.label)).toEqual(['Remove'])
  await p.act('approval:broken', 'reads')
  expect(p.store.server('broken')!.approval).toBe('reads')
  await p.act('spaces:broken', 'some')
  // Off unless a space turns it on: the spaces using it keep it, and Settings lists no spaces (each switches its own).
  expect(p.store.server('broken')!.spaces).toEqual(['s1', 's2'])
  expect(JSON.stringify(p.view())).not.toContain('"label":"Site"')
  // A space that turned it on is named in the option's hint.
  p.store.put({ ...p.store.server('broken')!, spaces: ['s2'] })
  expect(JSON.stringify(p.view())).toContain('"text":"On now in Site"')
  await p.act('spaces:broken', 'all')
  expect(p.store.server('broken')!.spaces).toBe('all')
})
