import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ExtensionContext, ExtensionHost } from '@kothar/extension-api'
import { until } from '@kothar/core/test-wait'
import { afterEach, describe, expect, it } from 'vitest'
import { BUNDLED, checkedEntry, freeId, mergedCatalog, parseCatalog, searched, serverFromEntry } from './catalog.ts'
import { openClients } from './clients.ts'
import { marketSection } from './market.ts'
import { pageAction } from './settings-actions.ts'
import { MANY_TOOLS, renderPage, type PageDeps, type PageState } from './settings-view.ts'
import { openStore } from './store.ts'

const FAKE = fileURLToPath(new URL('./fixtures/fake-server.mjs', import.meta.url))
const now = new Date('2026-11-12T00:00:00.000Z')
const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

describe('catalog', () => {
  it('bundles only entries Kothar can add, each checked', () => {
    const raw = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url), 'utf8')).servers
    expect(BUNDLED.length).toBe(raw.length)
    expect(BUNDLED.map((e) => e.id)).toEqual([
      'github', 'linear', 'notion', 'sentry', 'atlassian', 'figma', 'figma-desktop', 'stripe', 'supabase', 'vercel',
      'cloudflare-docs', 'context7', 'exa', 'zapier', 'dropbox', 'airtable', 'todoist', 'monday', 'intercom', 'huggingface',
      'neon', 'playwright', 'filesystem', 'fetch', 'memory', 'brave-search',
    ])
    for (const entry of BUNDLED) expect(entry.docs ?? '').toMatch(/^https:\/\//)
    // No two entries share a name or a remote address, and every remote one is reached over https (or on this Mac).
    expect(new Set(BUNDLED.map((e) => e.name)).size).toBe(BUNDLED.length)
    const remote = BUNDLED.filter((e) => e.transport !== 'stdio')
    expect(new Set(remote.map((e) => e.url)).size).toBe(remote.length)
    for (const entry of remote) expect(entry.url).toMatch(/^(https:\/\/|http:\/\/127\.0\.0\.1:)/)
  })

  it('drops broken entries and lets a remote one replace a bundled one', () => {
    expect(checkedEntry({ id: 'x', name: 'X', transport: 'http', url: 'https://x.dev', auth: { kinds: ['token'] } })).toBeUndefined()
    expect(checkedEntry({ id: 'x', name: 'X', transport: 'stdio', command: 'x', auth: { kinds: ['token'], token: { label: 'K', header: 'H' } } })).toBeUndefined()
    expect(parseCatalog('nope')).toEqual([])
    const remote = parseCatalog(JSON.stringify({ servers: [{ id: 'github', name: 'GitHub (mirror)', transport: 'http', url: 'https://gh.example/mcp' }, { id: 'new', name: 'New', transport: 'stdio', command: 'new-mcp' }] }))
    const merged = mergedCatalog(remote)
    expect(merged.find((e) => e.id === 'github')!.name).toBe('GitHub (mirror)')
    expect(merged.some((e) => e.id === 'new')).toBe(true)
  })

  it('searches by name, publisher and description', () => {
    expect(searched(BUNDLED, 'jira').map((e) => e.id)).toEqual(['atlassian'])
    expect(searched(BUNDLED, 'figma').map((e) => e.id)).toEqual(['figma', 'figma-desktop'])
    // Google's own Workspace servers need an OAuth client of your own; Zapier reaches Drive and Gmail meanwhile.
    expect(searched(BUNDLED, 'google drive').map((e) => e.id)).toEqual(['zapier'])
    expect(searched(BUNDLED, '')).toHaveLength(BUNDLED.length)
  })

  it('makes a server off, with its token as a secret header or env var, and a free id', () => {
    const github = BUNDLED.find((e) => e.id === 'github')!
    const made = serverFromEntry(github, { auth: 'token', token: ' ghp_abc123456 ' }, [], now)
    expect(made.server).toMatchObject({ id: 'github', enabled: false, transport: 'http', secretHeaders: ['Authorization'], approval: 'ask', official: true })
    expect(made.secrets).toEqual({ headers: { Authorization: 'Bearer ghp_abc123456' } })
    expect(JSON.stringify(made.server)).not.toContain('ghp_abc')
    const brave = BUNDLED.find((e) => e.id === 'brave-search')!
    expect(serverFromEntry(brave, { auth: 'token', token: 'BSA1234' }, [], now).secrets).toEqual({ env: { BRAVE_API_KEY: 'BSA1234' } })
    expect(() => serverFromEntry(brave, { auth: 'token' }, [], now)).toThrow('needs its Brave Search API key')
    const fs = BUNDLED.find((e) => e.id === 'filesystem')!
    expect(() => serverFromEntry(fs, { auth: 'none' }, [], now)).toThrow('Pick at least one folder')
    expect(serverFromEntry(fs, { auth: 'none', folders: ['/a', '/b'] }, ['filesystem'], now).server).toMatchObject({ id: 'filesystem-2', args: ['-y', '@modelcontextprotocol/server-filesystem', '/a', '/b'] })
    expect(freeId('Some Thing!', [])).toBe('some-thing-')
  })
})

describe('Settings page', () => {
  function page(oauth?: PageDeps['oauth']) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-mcp-page-')))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const store = openStore(dir)
    const clients = openClients({ store, home: tmpdir(), now: () => Date.now(), record: () => {}, idleMs: () => 60_000 })
    cleanups.push(() => clients.stopAll())
    let refreshed = 0
    const host = {
      now: () => now,
      refresh: () => void refreshed++,
      chats: () => [
        { id: 's1', name: 'Game', archived: false, keepsContext: true },
        { id: 'h', name: 'Home', archived: false, extension: 'home', keepsContext: false },
      ],
    } as unknown as ExtensionHost
    const state: PageState = {}
    const deps = { store, clients, catalog: () => BUNDLED, host, ...(oauth && { oauth }) }
    const view = () => JSON.stringify(renderPage(state, deps))
    const act = (name: string, value?: unknown) => pageAction({ name, ...(value !== undefined && { value: value as never }) }, state, deps)
    // The Tools tab, where servers are added: a row's pane, and its actions.
    const tools = marketSection(() => deps)
    const context = { host, values: {} } as ExtensionContext
    const tab = {
      view: async (item: string) => JSON.stringify(await tools.render(item, context)),
      act: (item: string, name: string, value?: unknown) => tools.onAction!({ name, ...(value !== undefined && { value: value as never }) }, item, context),
    }
    return { store, clients, state, view, act, tab, refreshed: () => refreshed }
  }

  it('adds a catalog server off in the Tools tab, shows what it runs and asks before running it; Settings lists it', async () => {
    const p = page()
    // Settings has no Add of its own: an empty list just says so (its Add servers… button is above, on the page).
    expect(p.view()).toContain('"empty":"No MCP servers yet"')
    expect(p.view()).not.toContain('Add a server')
    expect(await p.tab.view('brave-search')).toContain('npx -y @brave/brave-search-mcp-server')
    await p.tab.act('brave-search', 'add', { token: '' })
    expect(await p.tab.view('brave-search')).toContain('needs its Brave Search API key')
    expect(p.store.servers()).toEqual([])
    await p.tab.act('brave-search', 'add', { token: 'BSA-key-987654' })
    expect(p.store.server('brave-search')).toMatchObject({ enabled: false })
    const page1 = await p.tab.view('brave-search')
    expect(p.view()).toContain('"label":"Brave Search"')
    // Its first turn-on asks first, in its card, whether it may run on this Mac.
    expect(page1).not.toContain('Run Brave Search on your Mac?')
    await p.act('every', { server: 'brave-search', on: true })
    expect(p.store.server('brave-search')).toMatchObject({ enabled: false })
    expect(p.view()).toContain('Run Brave Search on your Mac?')
    expect(p.view()).toContain('It’s from Brave.')
    await p.act('trustCancel', 'brave-search')
    expect(p.view()).not.toContain('Run Brave Search on your Mac?')
    expect(page1).not.toContain('BSA-key-987654')
    expect(page1).toContain('••••7654')
  })

  it('tests a custom server, turns it on, sets who may call it and where, and removes it', async () => {
    const p = page()
    await p.act('pastePreview', { text: `FAKE_TOKEN=tok-1234567 "${process.execPath}" "${FAKE}"` })
    await p.act('pasteAdd')
    const id = p.store.servers()[0]!.id
    await p.act('test', id)
    expect(p.state.message).toMatchObject({ tone: 'success', at: id, text: expect.stringContaining('5 tools') })
    await p.act('every', { server: id, on: true })
    await p.act('trust', id)
    expect(p.store.server(id)).toMatchObject({ enabled: true, spaces: 'all' })
    expect(p.view()).toContain('"description":"On in every space · 5 tools"')
    await p.act('approval', { id, value: 'reads' })
    // Off in every space: no space has it until one turns it on.
    await p.act('every', { server: id, on: false })
    expect(p.store.server(id)).toMatchObject({ approval: 'reads', enabled: true, spaces: [] })
    expect(p.view()).toContain('"description":"Off · 5 tools"')
    await p.act('every', { server: id, on: true })
    expect(p.store.server(id)!.spaces).toBe('all')
    await p.act(`secrets:${id}`, { FAKE_TOKEN: '' })
    expect(p.store.secrets(id).env).toEqual({ FAKE_TOKEN: 'tok-1234567' })
    await p.act(`secrets:${id}`, { FAKE_TOKEN: 'tok-new-7654321' })
    expect(p.store.secrets(id).env).toEqual({ FAKE_TOKEN: 'tok-new-7654321' })
    await p.act('remove', id)
    expect(p.store.servers()).toEqual([])
    expect(p.store.secrets(id)).toEqual({})
  })

  it('warns when the servers that are on offer many tools', async () => {
    const p = page()
    await p.act('pastePreview', { text: `FAKE_TOOLS=${MANY_TOOLS} "${process.execPath}" "${FAKE}"` })
    await p.act('pasteAdd')
    const id = p.store.servers()[0]!.id
    await p.act('every', { server: id, on: true })
    await p.act('trust', id)
    expect(p.view()).toContain('save tokens')
  })

  it('signs an OAuth server in from its card: a Sign in notice, waiting for the browser, then a quiet Signed in', async () => {
    let signedIn = false
    let pending: { url: string; done: Promise<void>; cancel: () => void } | undefined
    let finish = () => {}
    let opened = () => {}
    const opening = new Promise<void>((resolve) => (opened = resolve))
    const oauth: PageDeps['oauth'] = {
      signIn: async () => {
        await opening
        pending = { url: 'https://auth.example/authorize?x=1', done: new Promise<void>((resolve) => (finish = resolve)), cancel: () => {} }
        return pending
      },
      signingIn: () => pending,
      signedIn: () => signedIn,
      signOut: () => void (signedIn = false),
    }
    const p = page(oauth)
    const view = () => p.tab.view('notion')
    expect(await view()).toContain('You’ll sign in after adding it.')
    await p.tab.act('notion', 'add', {})
    const id = p.store.servers()[0]!.id
    // One amber notice with one primary Sign in; no second "not signed in" line.
    expect(await view()).toContain('{"type":"notice","tone":"warning","text":"Sign in to use it","buttons":[{"type":"button","label":"Sign in","variant":"primary"')
    expect(await view()).not.toContain('Not signed in')
    // Settings' list says so too, with its own Sign in.
    expect(p.view()).toContain('Needs sign-in')
    // While the server is asked for its sign-in page, the card and the row say the browser is opening.
    const acting = p.tab.act('notion', 'signin', id)
    await until(async () => (await view()).includes('Opening your browser…'))
    opened()
    await acting
    const waiting = await view()
    expect(waiting).toContain('"type":"notice","tone":"info","busy":true,"text":"Waiting for your browser…","since":')
    expect(waiting).toContain('{"type":"link","text":"Open again","url":"https://auth.example/authorize?x=1"}')
    expect(waiting).toContain('{"type":"button","label":"Cancel","variant":"ghost","action":{"name":"cancelSignin"')
    // The row keeps Cancel where Sign in was, so its switch doesn't flash back mid-sign-in.
    expect(p.view()).toContain('"description":"Waiting for your browser…","selected":false,"action":{"name":"open","value":"notion"},"button":{"label":"Cancel"')
    signedIn = true
    pending = undefined
    finish()
    await until(async () => (await view()).includes('"text":"Signed in"'))
    // Quiet: no tool list appended, and signing in again or out wait in the ⋯ menu.
    expect(await view()).not.toContain('Answered with')
    expect(await view()).toContain('{"label":"Sign in again","action":{"name":"signin"')
    expect(await view()).toContain('{"label":"Sign out","action":{"name":"signout"')
    await p.tab.act('notion', 'signout', id)
    expect(await view()).toContain('Signed out')
    expect(await view()).toContain('Sign in to use it')
  })

  it('says why a sign-in failed in plain words with Try again, and a cancelled one goes back quietly', async () => {
    let fail: (error: Error) => void = () => {}
    let pending: { url: string; done: Promise<void>; cancel: () => void } | undefined
    const oauth: PageDeps['oauth'] = {
      signIn: async () => {
        const done = new Promise<void>((_, reject) => (fail = reject))
        done.catch(() => {})
        pending = { url: 'https://auth.example/a', done, cancel: () => fail(new Error('Sign-in cancelled')) }
        return pending
      },
      signingIn: () => pending,
      signedIn: () => false,
      signOut: () => {},
    }
    const p = page(oauth)
    const view = () => p.tab.view('notion')
    await p.tab.act('notion', 'add', {})
    const id = p.store.servers()[0]!.id
    await p.tab.act('notion', 'signin', id)
    pending = undefined
    fail(new Error('Signing in took too long; try again'))
    await until(async () => (await view()).includes('"tone":"error"'))
    expect(await view()).toContain('{"type":"notice","tone":"error","text":"Signing in took too long.","buttons":[{"type":"button","label":"Try again","variant":"primary"')
    // A raw error never shows; the plain sentence does.
    await p.tab.act('notion', 'signin', id)
    pending = undefined
    fail(new Error('TypeError: fetch failed'))
    await until(async () => (await view()).includes('Couldn’t reach Notion.'))
    expect(await view()).not.toContain('TypeError')
    // Cancel: back to Sign in, with no error.
    await p.tab.act('notion', 'signin', id)
    await p.tab.act('notion', 'cancelSignin', id)
    pending = undefined
    await until(async () => (await view()).includes('Sign in to use it'))
    expect(await view()).not.toContain('"tone":"error"')
  })
})
