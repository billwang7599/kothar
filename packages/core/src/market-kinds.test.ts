import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { Extension, ExtensionMarketListing } from '@kothar/extension-api'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { checkCatalog, checkTheme } from './catalog-check.ts'
import { openCore, type Core } from './core.ts'
import type { Fetch } from './market-source.ts'
import { openMarketplace } from './marketplace.ts'
import type { CatalogEntry, CoreMessage } from './shared.ts'
import { CATALOG_URL, fakeGitHub } from './test-github.ts'

let dirs: string[] = []
let cores: Core[] = []
afterEach(async () => {
  await Promise.all(cores.map((core) => core.close(true)))
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs = []
  cores = []
})

const tempGarage = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-market-kinds-')))
  dirs.push(dir)
  return dir
}

const base = { name: 'Thing', author: 'Someone', description: 'Does a thing', repo: 'someone/things' }
const tool: CatalogEntry = { ...base, id: 'linear-plus', kind: 'tool', server: { transport: 'http', url: 'https://mcp.example.test/mcp' } }
const skill: CatalogEntry = { ...base, id: 'release-notes', kind: 'skill', path: 'skills/release-notes' }

it('the catalog lists tools and skills beside themes and extensions, with only their own extra field', () => {
  const theme: CatalogEntry = { ...base, id: 'nord', kind: 'theme' }
  expect(checkCatalog({ version: 2, entries: [theme, tool, skill] })).toEqual([theme, tool, skill])
  const bad: unknown[] = [
    { ...skill, path: '../etc' },
    { ...skill, path: '/abs' },
    { ...skill, server: {} },
    { ...tool, path: 'skills/x' },
    { ...tool, server: 'npx thing' },
    { ...theme, path: 'themes' },
  ]
  for (const entry of bad) expect(() => checkCatalog({ version: 2, entries: [entry] }), JSON.stringify(entry)).toThrow()
})

it('lists tools and skills without asking GitHub for a release, and keeps them for the extensions', async () => {
  const github = fakeGitHub([tool, skill], {})
  const market = openMarketplace({ garage: tempGarage(), url: CATALOG_URL, fetch: github.fetch })
  expect(await market.listing()).toEqual([tool, skill])
  expect(github.calls).toEqual([CATALOG_URL])
  expect(market.listedFor('tool')).toEqual([tool])
  expect(market.listedFor('skill')).toEqual([skill])
  await expect(market.install('tool' as never, tool.id)).rejects.toThrow('Not something Kothar installs')
})

it("never lists an extension that comes with Kothar, even while the catalog still has it, nor asks for its release", async () => {
  const home: CatalogEntry = { ...base, id: 'home', kind: 'extension', repo: 'someone/home' }
  const homeTheme: CatalogEntry = { ...base, id: 'home', kind: 'theme' }
  const github = fakeGitHub([home, homeTheme, tool], {})
  const market = openMarketplace({ garage: tempGarage(), url: CATALOG_URL, fetch: github.fetch, builtIn: new Set(['home']) })
  const listed = await market.listing()
  expect(listed.map((entry) => [entry.kind, entry.id])).toEqual([
    ['theme', 'home'],
    ['tool', 'linear-plus'],
  ])
  expect(github.calls.some((url) => url.includes('someone/home'))).toBe(false)
})

it('the core leaves its own extensions out of the catalog it sends', async () => {
  const builtIn: Extension = { id: 'home', name: 'Home', description: 'Built in', enabledByDefault: true }
  const home: CatalogEntry = { ...base, id: 'home', kind: 'extension', repo: 'someone/home' }
  const t = start(fakeGitHub([home, tool], {}).fetch, [builtIn])
  t.handle({ type: 'marketplace.list' })
  await settle()
  const reply = t.replies.findLast((m) => m.type === 'marketplace.catalog')
  expect(reply?.type === 'marketplace.catalog' && reply.entries?.map((entry) => entry.id)).toEqual(['linear-plus'])
})

it('themes and extensions installed before keep loading and listing as they were', () => {
  const garage = tempGarage()
  const nord = checkTheme(JSON.parse(readFileSync(new URL('test-themes/nord.json', import.meta.url), 'utf8')))
  mkdirSync(join(garage, 'themes', 'nord'), { recursive: true })
  writeFileSync(join(garage, 'themes', 'nord', 'theme.json'), JSON.stringify(nord))
  const record = { source: 'marketplace', repo: 'a/b', tag: 'v1.0.0', version: nord.version, installedAt: '2026-01-01T00:00:00Z', sha256: {} }
  writeFileSync(join(garage, 'themes', 'nord', 'installed.json'), JSON.stringify(record))
  writeFileSync(join(garage, 'themes', 'gruvbox.json'), readFileSync(new URL('test-themes/gruvbox.json', import.meta.url)))
  const market = openMarketplace({ garage })
  expect(market.installed().map((item) => [item.kind, item.id, item.source])).toEqual([
    ['theme', 'gruvbox', 'legacy'],
    ['theme', 'nord', 'marketplace'],
  ])
})

// A tab of the Marketplace filled by a test extension: its items say what's installed, its pane installs.
function toolsExtension() {
  const have = new Set<string>()
  const seen: ExtensionMarketListing[][] = []
  const extension: Extension = {
    id: 'tools-test',
    name: 'Tools test',
    description: 'Fills Tools',
    enabledByDefault: true,
    marketplace: {
      kind: 'tool',
      empty: 'Nothing here yet.',
      items(listed) {
        seen.push(listed)
        return [
          { id: 'alpha', name: 'Alpha', installed: have.has('alpha') },
          ...listed.map((l) => ({ id: l.id, name: l.name, installed: have.has(l.id) })),
        ]
      },
      render: async (item) => ({ type: 'button', label: have.has(item) ? `${item} added` : `Add ${item}`, action: { name: 'add' } }),
      onAction(action, item) {
        if (action.name === 'add') have.add(item)
        if (action.name === 'boom') throw new Error('broke')
      },
      uninstall(item) {
        have.delete(item)
      },
    },
  }
  return { extension, have, seen }
}

function start(fetch: Fetch, extensions: Extension[]) {
  const garage = tempGarage()
  const adapter = createFakeAdapter([], 0)
  const core = openCore({ garage, adapters: [adapter], defaultEngine: adapter.id, machine: sandboxingMachine, extensions, marketplaceUrl: CATALOG_URL, fetch })
  cores.push(core)
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const replies: CoreMessage[] = []
  const handle = (m: Parameters<Core['handle']>[0]) => core.handle(m, (r) => replies.push(r))
  return { core, messages, replies, handle }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 10))
const marketOf = (messages: CoreMessage[], id: string) => {
  const last = messages.findLast((m) => m.type === 'extension.updated' && m.extension.id === id)
  return last?.type === 'extension.updated' ? last.extension.market : undefined
}

it("an extension's tab lists its rows, draws a row's pane, runs its actions and uninstalls, through the public API", async () => {
  const { extension, have, seen } = toolsExtension()
  const t = start(fakeGitHub([tool], {}).fetch, [extension])
  const info = t.core.extensions().find((e) => e.id === 'tools-test')!
  expect(info.market).toEqual({ kind: 'tool', empty: 'Nothing here yet.', uninstall: true, items: [{ id: 'alpha', name: 'Alpha', installed: false }] })

  t.handle({ type: 'marketplace.list' })
  await settle()
  expect(seen.at(-1)).toEqual([tool])
  expect(marketOf(t.messages, 'tools-test')?.items?.map((i) => i.id)).toEqual(['alpha', 'linear-plus'])

  t.handle({ type: 'extension.market.view', extensionId: 'tools-test', item: 'alpha' })
  await settle()
  expect(t.replies.at(-1)).toEqual({ type: 'extension.marketView', extensionId: 'tools-test', item: 'alpha', view: { type: 'button', label: 'Add alpha', action: { name: 'add' } } })

  t.handle({ type: 'extension.market.action', extensionId: 'tools-test', item: 'alpha', action: { name: 'add' } })
  await settle()
  expect(have.has('alpha')).toBe(true)
  expect(t.replies.at(-1)).toMatchObject({ type: 'extension.marketView', item: 'alpha', view: { label: 'alpha added' } })
  expect(marketOf(t.messages, 'tools-test')?.items?.[0]).toEqual({ id: 'alpha', name: 'Alpha', installed: true })

  t.handle({ type: 'extension.market.action', extensionId: 'tools-test', item: 'alpha', action: { name: 'boom' } })
  await settle()
  expect(t.messages.some((m) => m.type === 'error' || (m.type === 'extension.updated' && m.extension.loadError))).toBe(true)

  t.handle({ type: 'extension.market.uninstall', extensionId: 'tools-test', item: 'alpha' })
  await settle()
  expect(have.has('alpha')).toBe(false)
  expect(marketOf(t.messages, 'tools-test')?.items?.[0]?.installed).toBe(false)
})

it('while the extension is off its tab keeps only its kind, and its pane answers why', async () => {
  const { extension } = toolsExtension()
  const t = start(fakeGitHub([], {}).fetch, [extension])
  t.handle({ type: 'extension.setEnabled', extensionId: 'tools-test', enabled: false })
  await settle()
  const info = t.core.extensions().find((e) => e.id === 'tools-test')!
  expect(info.market).toEqual({ kind: 'tool', empty: 'Nothing here yet.', uninstall: true })
  t.handle({ type: 'extension.market.action', extensionId: 'tools-test', item: 'alpha', action: { name: 'add' } })
  await settle()
  expect(t.replies.at(-1)).toMatchObject({ type: 'error', message: expect.stringContaining('no Marketplace tab running') })
})

it("a tab's Add button reaches the UI while the extension runs, unless its item is a row's id, and its pane draws by that item", async () => {
  const { extension } = toolsExtension()
  extension.marketplace!.add = { label: 'Add tool', item: '+add', hint: 'Write one' }
  const t = start(fakeGitHub([], {}).fetch, [extension])
  const info = () => t.core.extensions().find((e) => e.id === 'tools-test')!
  expect(info().market?.add).toEqual({ label: 'Add tool', item: '+add', hint: 'Write one' })
  t.handle({ type: 'extension.market.view', extensionId: 'tools-test', item: '+add' })
  await settle()
  expect(t.replies.at(-1)).toMatchObject({ type: 'extension.marketView', item: '+add', view: { label: 'Add +add' } })

  extension.marketplace!.add = { label: 'Clashes', item: 'alpha' }
  expect(info().market?.add).toBeUndefined()
  extension.marketplace!.add = { label: 'Add tool', item: '+add' }
  t.handle({ type: 'extension.setEnabled', extensionId: 'tools-test', enabled: false })
  await settle()
  expect(info().market?.add).toBeUndefined()
})

it("a tab's offer line reaches the UI beside its Add, only while there's something to say and an Add to open", () => {
  const { extension } = toolsExtension()
  let offer: { text: string; action?: string } | undefined = { text: '2 servers to import from Cursor', action: 'Import' }
  extension.marketplace!.add = { label: 'Add tool', item: '+add' }
  extension.marketplace!.offer = () => offer
  const t = start(fakeGitHub([], {}).fetch, [extension])
  const info = () => t.core.extensions().find((e) => e.id === 'tools-test')!
  expect(info().market?.offer).toEqual({ text: '2 servers to import from Cursor', action: 'Import' })
  offer = { text: '  ' }
  expect(info().market?.offer).toBeUndefined()
  offer = undefined
  expect(info().market?.offer).toBeUndefined()
  // Its link opens Add's pane, so without an Add there's no offer.
  offer = { text: '1 server to import from Cursor', action: 'Import' }
  extension.marketplace!.add = undefined
  expect(info().market?.offer).toBeUndefined()
})

it("with the Marketplace's switch off, a tab still lists and adds its own rows, just none of the catalog's", async () => {
  const { extension, have, seen } = toolsExtension()
  const t = start(fakeGitHub([tool], {}).fetch, [extension])
  t.handle({ type: 'marketplace.list' })
  await settle()
  expect(marketOf(t.messages, 'tools-test')?.items?.map((i) => i.id)).toEqual(['alpha', 'linear-plus'])

  // Off: the tab lists again at once, with no catalog entries.
  t.handle({ type: 'marketplace.setEnabled', enabled: false })
  expect(seen.at(-1)).toEqual([])
  expect(marketOf(t.messages, 'tools-test')?.items?.map((i) => i.id)).toEqual(['alpha'])
  // Its panes and actions still work: the user adds one of their own.
  t.handle({ type: 'extension.market.view', extensionId: 'tools-test', item: 'alpha' })
  t.handle({ type: 'extension.market.action', extensionId: 'tools-test', item: 'alpha', action: { name: 'add' } })
  await settle()
  expect(have.has('alpha')).toBe(true)
  expect(marketOf(t.messages, 'tools-test')?.items).toEqual([{ id: 'alpha', name: 'Alpha', installed: true }])
  t.handle({ type: 'extension.market.uninstall', extensionId: 'tools-test', item: 'alpha' })
  await settle()
  expect(have.has('alpha')).toBe(false)

  // On again: the catalog's entries are back.
  t.handle({ type: 'marketplace.setEnabled', enabled: true })
  expect(marketOf(t.messages, 'tools-test')?.items?.map((i) => i.id)).toEqual(['alpha', 'linear-plus'])
})
