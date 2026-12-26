import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExtensionContext, ExtensionHost, ExtensionMarketListing, ExtensionView } from '@kothar/extension-api'
import { checkServerFile, listingServerOf } from '@kothar/core/server-file'
import { afterEach, expect, it } from 'vitest'
import { BUNDLED, checkedEntry, serverKey } from './catalog.ts'
import { openClients } from './clients.ts'
import { INCLUDED, marketSection, withListed } from './market.ts'
import { looksSecret } from './masking.ts'
import { parsePaste, serverFromDraft } from './paste.ts'
import { pageAction } from './settings-actions.ts'
import { renderPage, type PageState } from './settings-view.ts'
import { fileText, shareFile } from './share.ts'
import { openStore, type ServerConfig } from './store.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const HOME = '/Users/ada'
const TOKEN = 'ghp_a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8'
const mine = (change: Partial<ServerConfig> = {}): ServerConfig =>
  ({
    id: 'my_files',
    name: 'My files',
    enabled: true,
    transport: 'stdio',
    command: 'npx',
    args: ['-y', 'files-mcp', '--api-key', 'sk-live-abcdef0123456789', `${HOME}/projects`, '--verbose'],
    env: { UNITS: 'metric', DEBUG_TOKEN: 'abc', LOG_DIR: `${HOME}/logs`, OTHER: 'a9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4' },
    secretEnv: ['FILES_API_KEY'],
    approval: 'ask',
    spaces: 'all',
    addedAt: '2026-12-01T00:00:00.000Z',
    publisher: 'You',
    ...change,
  }) as ServerConfig

const given = { description: 'Reads and writes files.', author: 'ada', secrets: { env: { FILES_API_KEY: 'files-secret-value-123456' } }, home: HOME }

it('makes a valid server.json from a local server, with every key and path on this Mac left out', () => {
  const shared = shareFile(mine(), given)
  expect(checkServerFile(shared.file)).toEqual(shared.file)
  expect(shared.file).toEqual({
    id: 'my-files',
    name: 'My files',
    version: '1.0.0',
    author: 'ada',
    description: 'Reads and writes files.',
    server: { command: 'npx', args: ['-y', 'files-mcp', '--verbose'], env: { UNITS: 'metric' }, folders: true },
    signIn: { kind: 'apiKey', label: 'API key', env: 'FILES_API_KEY' },
  })
  expect(shared.key).toBe('FILES_API_KEY')
  expect(shared.left).toEqual(['LOG_DIR', '1 argument holding a key', '1 folder on your Mac', 'DEBUG_TOKEN', 'OTHER'])
  const text = fileText(shared)
  for (const secret of ['sk-live', 'files-secret', 'a9f8e7', HOME, 'abc"']) expect(text).not.toContain(secret)
})

it('leaves out a file on this Mac, temporary folders too, and a command written as a full path', () => {
  // The QA run's server: node /tmp/qa051-echo-mcp.mjs, which nobody else has.
  const temp = shareFile(mine({ command: 'node', args: ['/tmp/qa051-echo-mcp.mjs'], env: {}, secretEnv: [] }), given)
  expect(temp.file.server).toEqual({ command: 'node' })
  expect(temp.left).toEqual(['qa051-echo-mcp.mjs, a file on your Mac that others won’t have'])
  // A script under home, a macOS temp folder, a temp path inside a flag, a full path to node, and a temp env value.
  const shared = shareFile(
    mine({
      command: `${HOME}/.nvm/versions/node/v22.0.0/bin/node`,
      args: [`${HOME}/code/echo/server.mjs`, '/private/var/folders/xy/T/cache', '--log=/tmp/echo.log', '--verbose'],
      env: { CACHE: '/tmp/echo-cache', UNITS: 'metric' },
      secretEnv: [],
    }),
    given,
  )
  expect(checkServerFile(shared.file)).toEqual(shared.file)
  expect(shared.file.server).toEqual({ command: 'node', args: ['--verbose'], env: { UNITS: 'metric' }, folders: true })
  expect(shared.left).toEqual([
    'CACHE',
    'an argument with a path on your Mac',
    '1 folder on your Mac',
    'server.mjs, a file on your Mac that others won’t have',
    'the full path to node',
  ])
  const text = fileText(shared)
  for (const local of [HOME, '/tmp', '/var/folders', '.nvm']) expect(text).not.toContain(local)
})

it('makes one from a remote server: its key header becomes the sign-in, and a key in its address is dropped', () => {
  const remote = mine({
    id: 'tracker',
    name: 'Tracker',
    transport: 'http',
    url: `https://mcp.tracker.test/mcp?api_key=${TOKEN}&team=core`,
    headers: { 'X-Team': 'core' },
    secretHeaders: ['Authorization'],
    auth: 'token',
    command: undefined,
    args: undefined,
    env: undefined,
    secretEnv: undefined,
  })
  const shared = shareFile(remote, { ...given, secrets: { headers: { Authorization: `Bearer ${TOKEN}` } } })
  expect(checkServerFile(shared.file)).toEqual(shared.file)
  expect(shared.file.server).toEqual({ url: 'https://mcp.tracker.test/mcp?team=core' })
  expect(shared.file.signIn).toEqual({ kind: 'apiKey', label: 'Access token', header: 'Authorization', prefix: 'Bearer ' })
  expect(shared.left).toEqual(['1 key in its address', 'the X-Team header'])
  expect(fileText(shared)).not.toContain(TOKEN)

  const oauth = shareFile({ ...remote, url: 'https://mcp.tracker.test/sse', transport: 'sse', auth: 'oauth', secretHeaders: [], headers: {} }, given)
  expect(oauth.file.server).toEqual({ url: 'https://mcp.tracker.test/sse', transport: 'sse' })
  expect(oauth.file.signIn).toEqual({ kind: 'oauth' })
  expect(checkServerFile(oauth.file)).toEqual(oauth.file)
})

it('keeps the id and name within what the Marketplace takes', () => {
  const shared = shareFile(mine({ id: 'x_', name: 'A very long server name that goes on and on and on' }), given)
  expect(shared.file.id).toBe('x')
  expect(shared.file.name).toBe('A very long server name that goes on and')
  expect(() => checkServerFile(shared.file)).not.toThrow()
})

it('tells keys from ordinary words', () => {
  for (const value of [TOKEN, 'sk-abc', 'Bearer xoxb-123', 'a9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4']) expect(looksSecret(value), value).toBe(true)
  for (const value of ['metric', '@modelcontextprotocol/server-filesystem', '/usr/local/bin/thing-2024-build-0001', 'https://x.test/abc123def456ghi789jkl', 'server-memory-2-preview-build-123']) {
    expect(looksSecret(value), value).toBe(false)
  }
})

it('a shared file pasted into Add your own server comes back as the same server, its key asked for', () => {
  const shared = shareFile(mine(), given)
  const [draft] = parsePaste(fileText(shared))
  expect(draft).toMatchObject({ name: 'My files', transport: 'stdio', command: 'npx', args: ['-y', 'files-mcp', '--verbose'], env: { UNITS: 'metric', FILES_API_KEY: '' } })
  const { server, unset } = serverFromDraft(draft!, [], new Date())
  expect(server).toMatchObject({ secretEnv: ['FILES_API_KEY'], env: { UNITS: 'metric' } })
  expect(unset).toEqual(['FILES_API_KEY'])
})

it('a shared file listed in the Marketplace reads as an entry the MCP servers tab can add', () => {
  const file = checkServerFile(shareFile(mine(), given).file)
  const entry = checkedEntry({ ...listingServerOf(file), id: file.id, name: file.name, description: file.description, publisher: file.author })
  expect(entry).toMatchObject({ transport: 'stdio', command: 'npx', folders: true, auth: { kinds: ['token'], token: { env: 'FILES_API_KEY' } } })
})

const listing = (id: string, server: Record<string, unknown>, author = 'Someone'): ExtensionMarketListing => ({ id, name: id, author, description: `${id} server`, repo: `someone/${id}`, server })

it('the same server whatever its flags or version', () => {
  const memory = BUNDLED.find((entry) => entry.id === 'memory')!
  expect(serverKey({ transport: 'stdio', command: '/usr/local/bin/npx', args: ['@modelcontextprotocol/server-memory@1.2.0'] })).toBe(serverKey(memory))
  expect(serverKey({ transport: 'http', url: 'https://MCP.linear.app/mcp/' })).toBe(serverKey(BUNDLED.find((entry) => entry.id === 'linear')!))
  expect(serverKey({ transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-everything'] })).not.toBe(serverKey(memory))
})

it('a Marketplace server that duplicates a ready-made one shows once, as included', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-mcp-share-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(dir)
  const clients = openClients({ store, home: tmpdir(), now: () => Date.now(), record: () => {}, idleMs: () => 60_000 })
  cleanups.push(() => clients.stopAll())
  const host = { now: () => new Date(), refresh: () => {}, chats: () => [] } as unknown as ExtensionHost
  const context = { host, values: {} } as ExtensionContext
  const section = marketSection((listed) => ({ store, clients, host, catalog: () => withListed(BUNDLED, listed) }))
  const listed = [
    listing('memory-graph', { transport: 'stdio', command: 'npx', args: ['@modelcontextprotocol/server-memory@latest'], auth: { kinds: ['none'] } }, 'Ada'),
    listing('linear-too', { transport: 'http', url: 'https://mcp.linear.app/mcp/', auth: { kinds: ['oauth'] } }),
    listing('weather-now', { transport: 'stdio', command: 'npx', args: ['-y', 'weather-now-mcp'], auth: { kinds: ['none'] } }, 'Ada'),
  ]
  const items = section.items(listed, context)
  expect(items.filter((item) => ['memory-graph', 'linear-too'].includes(item.id))).toEqual([])
  expect(items.find((item) => item.id === 'memory')?.badge).toEqual({ text: INCLUDED, tone: 'muted' })
  expect(items.find((item) => item.id === 'linear')?.badge).toEqual({ text: INCLUDED, tone: 'muted' })
  expect(items.find((item) => item.id === 'weather-now')).toMatchObject({ author: 'Ada', badge: { text: 'Community', tone: 'muted' } })
  expect(items.find((item) => item.id === 'github')?.badge).toBeUndefined()
  expect(JSON.stringify(await section.render('memory', context))).toContain('Comes with Kothar. Ada shared the same server in the Marketplace.')
})

// Every view in the tree, depth first.
const flat = (view: ExtensionView, out: ExtensionView[] = []): ExtensionView[] => {
  out.push(view)
  if ('children' in view && Array.isArray(view.children)) for (const child of view.children as ExtensionView[]) flat(child, out)
  return out
}

it("Share is in a server's ⋯ menu only for one you added, and makes the file in its card", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-mcp-share-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(dir)
  const clients = openClients({ store, home: tmpdir(), now: () => Date.now(), record: () => {}, idleMs: () => 60_000 })
  cleanups.push(() => clients.stopAll())
  const host = { now: () => Date.now(), refresh: () => {}, chats: () => [] } as unknown as ExtensionHost
  const state: PageState = {}
  const deps = { store, clients, catalog: () => BUNDLED, host, home: HOME }
  const act = (name: string, value?: unknown) => pageAction({ name, ...(value !== undefined && { value: value as never }) }, state, deps)
  store.put(mine({ enabled: false }))
  store.setSecrets('my_files', given.secrets)
  store.put({ ...mine({ id: 'memory', name: 'Memory', enabled: false }), catalogId: 'memory', args: ['-y', '@modelcontextprotocol/server-memory'] })
  const menu = (id: string) => {
    state.open = id
    const found = flat(renderPage(state, deps)).find((view) => view.type === 'menu')
    return found?.type === 'menu' ? found.items.map((item) => ('label' in item ? item.label : '')) : []
  }
  expect(menu('my_files')).toEqual(['Share…', 'Remove'])
  expect(menu('memory')).toEqual(['Remove'])

  await act('share', 'my_files')
  let views = flat(renderPage(state, deps))
  const form = views.find((view) => view.type === 'form' && view.key === 'share-my_files')
  expect(form?.type === 'form' && form.fields.map((field) => field.label)).toEqual(['What it does', 'Shared by'])
  expect(views.some((view) => view.type === 'download')).toBe(false)

  // Both fields are needed; what was typed stays.
  await act('share:my_files', { description: 'Reads files.', author: '' })
  views = flat(renderPage(state, deps))
  const again = views.find((view) => view.type === 'form' && view.key === 'share-my_files')
  expect(again?.type === 'form' && again.fields.map((field) => [field.value, field.error])).toEqual([
    ['Reads files.', undefined],
    ['', 'Say who’s sharing it'],
  ])

  await act('share:my_files', { description: 'Reads files.', author: 'ada' })
  views = flat(renderPage(state, deps))
  const download = views.find((view) => view.type === 'download')
  expect(download).toMatchObject({ label: 'Save server.json', filename: 'server.json', mimeType: 'application/json' })
  const text = download?.type === 'download' ? download.text : ''
  expect(checkServerFile(JSON.parse(text))).toMatchObject({ id: 'my-files', author: 'ada', description: 'Reads files.' })
  expect(text).not.toContain('files-secret-value')
  expect(views.some((view) => view.type === 'copy' && view.text === text)).toBe(true)
  expect(JSON.stringify(views)).toContain('Your API key isn’t in it: whoever adds it signs in with their own.')
  expect(views.some((view) => view.type === 'link' && view.url === 'https://kothar.sh/docs/build/servers/')).toBe(true)

  // Done closes it; Share… again starts from what was typed, and another server keeps who's sharing.
  await act('shareCancel', 'my_files')
  expect(state.sharing).toBeUndefined()
  await act('share', 'my_files')
  const reopened = flat(renderPage(state, deps)).find((view) => view.type === 'form' && view.key === 'share-my_files')
  expect(reopened?.type === 'form' && reopened.fields.map((field) => field.value)).toEqual(['Reads files.', 'ada'])
  await act('share', 'memory')
  expect(state.sharing).toEqual({ id: 'memory', author: 'ada' })
})
