import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExtensionContext, ExtensionHost, ExtensionView } from '@kothar/extension-api'
import { afterEach, expect, it } from 'vitest'
import { BUNDLED } from './catalog.ts'
import { openClients } from './clients.ts'
import { ADD_OWN, marketSection } from './market.ts'
import { pageAction } from './settings-actions.ts'
import { renderPage, type PageState } from './settings-view.ts'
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

it('has no Add of its own: adding servers is the Tools tab’s, and the list has no heading of its own', () => {
  const p = page()
  const shown = JSON.stringify(p.view())
  // The row above it ("Your MCP servers", Add servers…) names the list; a second heading inside the card said it twice.
  expect(shown).not.toContain('"text":"Your servers"')
  expect((p.view() as { children: ExtensionView[] }).children[0]).toMatchObject({ type: 'list' })
  for (const gone of ['Add a server', 'Search the catalog', '"label":"Catalog"', '"label":"Check"', 'Import from other apps']) expect(shown).not.toContain(gone)
  // Empty, it just says so: the Add servers… button above is the way in, and naming other places went in a circle.
  expect(shown).toContain('"empty":"No MCP servers yet"')
  expect(shown).not.toContain('MCP servers tab')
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

it('has one picker on each server, Ask before calls, then its spaces each with a switch, and keeps only Remove in ⋯', async () => {
  const p = page()
  p.store.put(server())
  await p.act('open', 'broken')
  const card = flat(p.view()).find((v) => v.view.type === 'card' && v.view.title === 'Broken')!.view
  const pickers = flat(card).filter((v) => v.view.type === 'segmented').map((v) => v.view as { label: string; value: string })
  expect(pickers.map((s) => [s.label, s.value])).toEqual([['Ask before Broken\'s calls', 'ask']])
  const spaces = flat(card).find((v) => v.view.type === 'list' && (v.view as { label?: string }).label === 'Spaces')!.view as { items: { label: string; button: { switch?: boolean } }[] }
  expect(spaces.items.map((i) => [i.label, i.button.switch])).toEqual([['Game', true], ['Site', true]])
  // No Turn on or off in the card: the row's switch does that. No publisher or status chips either.
  const shown = JSON.stringify(card)
  for (const gone of ['"label":"Turn on"', '"label":"Turn off"', '"type":"badge"', 'Starts when needed']) expect(shown).not.toContain(gone)
  const menu = flat(card).find((v) => v.view.type === 'menu')!.view as { items: { label?: string }[] }
  // A server added by hand can be shared; Remove stays last.
  expect(menu.items.map((i) => i.label)).toEqual(['Share…', 'Remove'])
  await p.act('approval:broken', 'reads')
  expect(p.store.server('broken')!.approval).toBe('reads')
})

it('says "Needs keys" under a server whose keys aren’t saved yet, and stops once they are', async () => {
  const p = page()
  p.store.put(server({ id: 'keyed', name: 'Keyed', enabled: false, secretEnv: ['KEYED_TOKEN'], auth: 'token' }))
  const row = () => flat(p.view()).filter((v) => v.view.type === 'list').flatMap((v) => (v.view as { items: { key: string; description?: string; dot?: string }[] }).items).find((i) => i.key === 'keyed')!
  expect(row()).toMatchObject({ description: 'Needs keys', dot: 'warning' })
  await p.act('secrets:keyed', { KEYED_TOKEN: 'tok-1234567' })
  expect(row()).toMatchObject({ description: 'Off', dot: 'faint' })
})

it('counts one tool as "1 tool", in the row under its name and on its tools card', async () => {
  const p = page()
  p.store.put(server({ id: 'one', name: 'One' }))
  p.store.setTools('one', [{ name: 'echo', inputSchema: { type: 'object' } }], new Date().toISOString())
  expect(JSON.stringify(p.view())).toContain('1 tool"')
  await p.act('open', 'one')
  const shown = JSON.stringify(p.view())
  expect(shown).toContain('"title":"1 tool"')
  expect(shown).not.toMatch(/\b1 tools\b/)
})

it("keeps the page's hints to one line: the how behind its ⓘ, idle minutes on a slider, the catalog under Advanced", async () => {
  const { view } = page()
  const line = flat(view()).map(({ view }) => view).find((one) => one.type === 'text' && one.small)
  expect(line).toMatchObject({ text: 'Agents on every engine get their tools. Your keys never reach an engine.', hint: expect.stringContaining('Kothar connects to these servers itself') })
  const { createMcpExtension, IDLE_STEPS } = await import('./index.ts')
  const settings = createMcpExtension().settings!
  const idle = settings.find((setting) => setting.key === 'idleMinutes')!
  expect(idle).toMatchObject({ type: 'number', default: 10, slider: { steps: IDLE_STEPS } })
  expect(IDLE_STEPS).toContain(10)
  expect(settings.find((setting) => setting.key === 'catalogUrl')).toMatchObject({ advanced: true })
  // A subtitle is one line (about 90 characters): the rest is the ⓘ's.
  for (const setting of settings) expect(setting.description!.length, setting.key).toBeLessThanOrEqual(90)
})

it('says the servers file was damaged, above the list, until dismissed', async () => {
  const p = page()
  p.store.put(server())
  writeFileSync(join(p.store.dir, 'servers.json'), '{"servers":[{"id":')
  const notices = () => flat(p.view()).filter((v) => v.view.type === 'notice')
  // Found by reading the list, so it shows the first time the page is drawn.
  expect(notices()).toHaveLength(1)
  expect(JSON.stringify(notices())).toContain('servers.json.damaged-')
  await p.act('dismissDamaged')
  expect(notices()).toEqual([])
  // Another start of Kothar doesn't bring it back.
  expect(openStore(p.store.dir).damaged.all()).toEqual([])
})
