import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExtensionContext, ExtensionHost, ExtensionMarketListing, ExtensionView } from '@kothar/extension-api'
import { afterEach, expect, it } from 'vitest'
import { BUNDLED, checkedEntry, type CatalogEntry } from './catalog.ts'
import { openClients } from './clients.ts'
import { marketSection, withListed } from './market.ts'
import { openStore } from './store.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const local = checkedEntry({
  id: 'notes',
  name: 'Notes',
  description: 'Reads notes',
  publisher: 'Someone',
  transport: 'stdio',
  command: 'npx',
  args: ['-y', 'notes-mcp'],
})!

function tools(catalog: CatalogEntry[] = [local, ...BUNDLED]) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-mcp-market-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(dir)
  const clients = openClients({ store, home: tmpdir(), now: () => Date.now(), record: () => {}, idleMs: () => 60_000 })
  cleanups.push(() => clients.stopAll())
  const host = { now: () => new Date(), refresh: () => {}, chats: () => [] } as unknown as ExtensionHost
  const context = { host, values: {} } as ExtensionContext
  const section = marketSection((listed) => ({ store, clients, host, catalog: () => withListed(catalog, listed) }))
  return { store, section, context }
}

const labels = (view: ExtensionView): string[] => {
  const out: string[] = []
  const walk = (node: ExtensionView) => {
    if (node.type === 'button' || node.type === 'link') out.push(node.type === 'button' ? node.label : node.text)
    if (node.type === 'card') out.push(node.title)
    if (node.type === 'form') out.push(node.submit.label)
    if ('children' in node && Array.isArray(node.children)) (node.children as ExtensionView[]).forEach(walk)
  }
  walk(view)
  return out
}

it('lists the catalog as Tools, adds one with the same card as Settings, and uninstalls it', async () => {
  const { store, section, context } = tools()
  const items = section.items([], context)
  // Add your own server is the tab's add action, not a row: it isn't a server.
  expect(section.add).toMatchObject({ label: 'Add your own server', item: 'add-own' })
  expect(items.some((item) => item.id === 'add-own')).toBe(false)
  // Only what's unusual is labelled: a community server says so, quietly; an official one says nothing. Each not yet
  // added names the action that adds it, and in one line what it uses, for the Marketplace's install confirmation.
  expect(items[0]).toEqual({
    id: 'notes',
    name: 'Notes',
    description: 'Reads notes',
    author: 'Someone',
    badge: { text: 'Community', tone: 'muted' },
    install: { action: 'add', uses: [{ label: 'Agent tools', hint: 'Gives agents its tools in your chats' }, { label: 'Runs npx', hint: 'On this computer, with your permissions' }] },
  })
  const github = items.find((item) => item.id === 'github')!
  expect(github.badge).toBeUndefined()
  expect(github.install?.action).toBe('add')

  // Nothing to fill in: Add is a plain button of the page's own, not a form's in a box (the Marketplace puts it on top).
  const page = await section.render('notes', context)
  expect(page.type === 'stack' && page.children[0]).toEqual({ type: 'button', label: 'Add', variant: 'primary', action: { name: 'add' } })
  expect(all(page).some((view) => view.type === 'form' || view.type === 'card')).toBe(false)
  await section.onAction!({ name: 'add', value: {} }, 'notes', context)
  expect(store.servers()).toMatchObject([{ id: 'notes', catalogId: 'notes', enabled: false, command: 'npx' }])
  expect(section.items([], context)[0]).toMatchObject({ id: 'notes', installed: true })
  expect(section.items([], context)[0]!.install).toBeUndefined()
  // Once added, its pane is the server's own card: its On in every space switch, Test connection, its menu.
  expect(labels(await section.render('notes', context))).toEqual(expect.arrayContaining(['Notes', 'Notes on in every space', 'Test connection']))

  await section.uninstall!('notes', context)
  expect(store.servers()).toEqual([])
})

it('asks for a key before adding a server that needs one, as Settings does', async () => {
  const { store, section, context } = tools()
  const github = BUNDLED.find((entry) => entry.id === 'github')!
  await section.onAction!({ name: 'add', value: { token: '' } }, github.id, context)
  expect(store.servers()).toEqual([])
  const view = await section.render(github.id, context)
  const form = JSON.stringify(view)
  expect(form).toContain('needs its Personal access token')
})

it('keeps the form for a server that needs a key, a sign-in or folders', async () => {
  const { section, context } = tools()
  for (const id of ['github', 'notion', 'context7', 'filesystem']) {
    const views = all(await section.render(id, context))
    expect(views.filter((view) => view.type === 'form'), id).toHaveLength(1)
    expect(views.some((view) => view.type === 'button' && view.label === 'Add'), id).toBe(false)
  }
})

it("offers the Marketplace catalog's own tool entries, and lists servers added by hand", () => {
  const { store, section, context } = tools([local])
  const listed: ExtensionMarketListing[] = [
    { id: 'tracker', name: 'Tracker', author: 'Tracker Inc', description: 'Issues', repo: 'tracker/mcp', server: { transport: 'http', url: 'https://mcp.tracker.test/mcp' } },
    { id: 'broken', name: 'Broken', author: 'X', description: 'No server', repo: 'x/y' },
  ]
  store.put({ id: 'mine', name: 'Mine', enabled: true, transport: 'stdio', command: 'my-server', approval: 'ask', spaces: 'all', addedAt: '2026-11-01T00:00:00.000Z' })
  expect(section.items(listed, context).map((item) => [item.id, item.author, item.installed ?? false])).toEqual([
    ['notes', 'Someone', false],
    ['tracker', 'Tracker Inc', false],
    ['server:mine', 'You', true],
  ])
})

it('adds a server of your own from the first row, and shows its card under the box', async () => {
  const { store, section, context } = tools()
  expect(labels(await section.render('add-own', context))).toContain('Check')
  await section.onAction!({ name: 'pastePreview', value: { text: 'npx -y @acme/tickets-mcp' } }, 'add-own', context)
  expect(JSON.stringify(await section.render('add-own', context))).toContain('"label":"tickets","detail":"runs npx"')
  await section.onAction!({ name: 'pasteAdd' }, 'add-own', context)
  expect(store.servers()).toMatchObject([{ id: 'tickets', command: 'npx', args: ['-y', '@acme/tickets-mcp'], enabled: false }])
  expect(labels(await section.render('add-own', context))).toEqual(expect.arrayContaining(['Check', 'tickets', 'tickets on in every space']))
  expect(section.items([], context).some((item) => item.id === 'server:tickets' && item.installed)).toBe(true)
})

// Every view in the tree, depth first.
const all = (view: ExtensionView, out: ExtensionView[] = []): ExtensionView[] => {
  out.push(view)
  if ('children' in view && Array.isArray(view.children)) for (const child of view.children as ExtensionView[]) all(child, out)
  return out
}

it("gives the Add box one primary button, Add; how to sign in is a choice, and the server's docs come first", async () => {
  const { section, context } = tools()
  const views = all(await section.render('airtable', context))
  // Sign in and the token are a segmented choice, never buttons beside Add.
  expect(views.filter((view) => view.type === 'button' && view.variant === 'primary')).toEqual([])
  expect(views.some((view) => view.type === 'button' && (view.label === 'Sign in' || view.label === 'Personal access token'))).toBe(false)
  const choice = views.find((view) => view.type === 'segmented')
  expect(choice).toMatchObject({ action: 'auth', value: 'oauth', options: [{ value: 'oauth', label: 'Sign in' }, { value: 'token', label: 'Access token', hint: 'Personal access token' }] })
  const forms = views.filter((view) => view.type === 'form')
  expect(forms.map((form) => form.type === 'form' && form.submit.label)).toEqual(['Add'])
  // The header says who makes it, so the box doesn't again; an official server carries no badge.
  expect(views.some((view) => view.type === 'badge')).toBe(false)
  // Its docs sit first, under the header, where an extension's View on GitHub is.
  const pane = await section.render('airtable', context)
  expect(pane.type === 'stack' && pane.children[0]).toEqual({ type: 'link', text: 'Docs ↗', url: 'https://airtable.com/developers/agents/mcp/getting-started' })

  // Picking the token swaps the box to its field, under the same one Add.
  await section.onAction!({ name: 'auth', value: 'token' }, 'airtable', context)
  const token = all(await section.render('airtable', context))
  expect(token.find((view) => view.type === 'segmented')).toMatchObject({ value: 'token' })
  expect(JSON.stringify(token)).toContain('"label":"Personal access token"')
  expect(token.filter((view) => view.type === 'form').map((form) => form.type === 'form' && form.submit.label)).toEqual(['Add'])
})

it('names an API key as one in the choice, shows no hint that repeats it, and marks a community server', async () => {
  const { section, context } = tools()
  const neon = all(await section.render('neon', context)).find((view) => view.type === 'segmented')
  expect(neon).toMatchObject({ options: [{ label: 'Sign in' }, { label: 'API key' }] })
  expect(neon?.type === 'segmented' && neon.options[1]!.hint).toBeUndefined()
  const context7 = all(await section.render('context7', context)).find((view) => view.type === 'segmented')
  expect(context7).toMatchObject({ options: [{ label: 'No key' }, { label: 'API key' }] })
  expect(all(await section.render('notes', context)).filter((view) => view.type === 'badge')).toMatchObject([{ text: 'Community', tone: 'warning' }])
})
