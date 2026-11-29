import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExtensionHost, ExtensionView } from '@kothar/extension-api'
import { afterEach, expect, it } from 'vitest'
import { BUNDLED } from './catalog.ts'
import { openClients } from './clients.ts'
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
  const state: PageState = { query: '' }
  const deps = { store, clients, catalog: () => BUNDLED, host }
  const view = () => renderPage(state, deps)
  const act = (name: string, value?: unknown) => pageAction({ name, ...(value !== undefined && { value: value as never }) }, state, deps)
  return { store, state, view, act }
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

it('shows an Add error under its form, and says beside Add that a new server stays off', async () => {
  const p = page()
  await p.act('pick', 'brave-search')
  await p.act('add', { token: '' })
  const card = flat(p.view()).find((v) => v.view.type === 'card' && v.view.title.startsWith('Add '))!.view
  const form = flat(card).find((v) => v.view.type === 'form')!.view as { error?: string; submit: { label: string } }
  expect(form.submit.label).toBe('Add')
  expect(form.error).toBeTruthy()
  expect(JSON.stringify(card)).toContain('It stays off until you turn it on.')
  await p.act('custom')
  const custom = JSON.stringify(flat(p.view()).find((v) => v.view.type === 'card' && v.view.title === 'Add a custom server')!.view)
  expect(custom).toContain('"label":"Add"')
  expect(custom).toContain('It stays off until you turn it on.')
})

it('has two pickers on each server, Ask before calls and Spaces, and keeps only Remove in ⋯', async () => {
  const p = page()
  p.store.put(server())
  await p.act('open', 'broken')
  const card = flat(p.view()).find((v) => v.view.type === 'card' && v.view.title === 'Broken')!.view
  const pickers = flat(card).filter((v) => v.view.type === 'segmented').map((v) => v.view as { label: string; action: string; value: string })
  expect(pickers.map((s) => [s.label, s.value])).toEqual([
    ['Ask before Broken\'s calls', 'ask'],
    ['Spaces that get Broken', 'all'],
  ])
  const menu = flat(card).find((v) => v.view.type === 'menu')!.view as { items: { label?: string }[] }
  expect(menu.items.map((i) => i.label)).toEqual(['Remove'])
  await p.act('approval:broken', 'reads')
  expect(p.store.server('broken')!.approval).toBe('reads')
  await p.act('spaces:broken', 'some')
  expect(p.store.server('broken')!.spaces).toEqual(['s1', 's2'])
  await p.act('scope', { id: 'broken', space: 's2' })
  expect(p.store.server('broken')!.spaces).toEqual(['s1'])
  expect(JSON.stringify(p.view())).toContain('"label":"Site","dot":"faint","detail":"Doesn’t"')
  await p.act('spaces:broken', 'all')
  expect(p.store.server('broken')!.spaces).toBe('all')
})
