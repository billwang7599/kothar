// Every place the extension shows or records a server's arguments, headers, environment or address: a key it can tell
// for one never gets through. Made-up keys, put together here so no scanner takes one for a real key.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ActivityInput, ExtensionHost } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { BUNDLED, checkedEntry } from './catalog.ts'
import { openClients } from './clients.ts'
import { detectAuth } from './detect.ts'
import { openOAuth } from './oauth.ts'
import { looksSecret, maskedParts } from './masking.ts'
import { fromJson, pairs, parsePaste } from './paste.ts'
import { pageAction } from './settings-actions.ts'
import { addViews, renderPage, type PageDeps, type PageState } from './settings-view.ts'
import { fileText, shareFile } from './share.ts'
import { openStore, type ServerConfig } from './store.ts'

const FAKE = 'a1B2c3D4e5F6g7H8i9J0k1L2'
const NPM = `npm_${FAKE}`
const PASSWORD = 'hunter2hunter2'
const FAKE_SERVER = fileURLToPath(new URL('./fixtures/fake-server.mjs', import.meta.url))

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const server = (change: Partial<ServerConfig> = {}): ServerConfig => ({
  id: 'mine',
  name: 'Mine',
  enabled: true,
  transport: 'stdio',
  command: process.execPath,
  args: [FAKE_SERVER],
  approval: 'ask',
  spaces: 'all',
  addedAt: '2026-12-25T00:00:00.000Z',
  ...change,
})
const remote = (url: string, change: Partial<ServerConfig> = {}) => server({ transport: 'http', url, command: undefined, args: undefined, ...change })

function open() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-mcp-shown-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(dir)
  const events: ActivityInput[] = []
  const clients = openClients({ store, home: tmpdir(), now: () => Date.now(), record: (event) => void events.push(event), idleMs: () => 60_000 })
  cleanups.push(() => clients.stopAll())
  return { store, clients, events, recorded: () => JSON.stringify(events) }
}

it('pasting and sharing know the same key shapes', () => {
  const starts = ['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_', 'github_pat_', 'sk-', 'sk_', 'sk_live_', 'pk_', 'pk_live_', 'rk_', 'rk_live_', 'xoxa-', 'xoxb-', 'xoxp-', 'xoxr-', 'xoxs-', 'glpat-', 'AKIA', 'AIza', 'ya29.', 'npm_', 'hf_', 'lin_api_']
  // Alone and short of the length that makes any run of letters and digits look like a key, so only the start tells.
  expect(starts.filter((start) => !looksSecret(`${start}abc`))).toEqual([])
  expect(starts.filter((start) => maskedParts([`${start}${FAKE}`]) !== '•••')).toEqual([])
})

describe('the Activity', () => {
  it('masks a known key in a call’s input and result, and gives the agent the real one', async () => {
    const { store, clients, events, recorded } = open()
    store.put(server())
    const result = await clients.call(server(), 'echo', { text: `use ${NPM}` }, 'chat')
    expect(result.content).toEqual([{ type: 'text', text: `use ${NPM}` }])
    expect(events.find((event) => event.kind === 'tool')).toMatchObject({ result: 'use •••' })
    expect(recorded()).not.toContain(NPM)
  })

  it('masks a server’s own key when its error repeats it', async () => {
    const { clients, recorded } = open()
    const code = 'console.error("refused " + process.argv.at(-1)); process.exit(1)'
    const failing = server({ args: ['-e', code, '--', '--api-key', PASSWORD] })
    await expect(clients.test(failing)).rejects.toThrow('refused [secret]')
    expect(clients.status('mine').error).toContain('refused [secret]')
    const call = clients.call(failing, 'echo', {}, 'chat')
    await expect(call).rejects.toThrow('refused [secret]')
    expect(recorded()).not.toContain(PASSWORD)
  })

  it('leaves a server’s error readable: a flag it names has no key after it', async () => {
    const { clients } = open()
    const failing = server({ args: ['-e', 'console.error("error: --api-key is required, see https://x.dev/docs?page=2"); process.exit(1)'] })
    await expect(clients.test(failing)).rejects.toThrow('error: --api-key is required, see https://x.dev/docs?page=2')
  })

  it('masks the password in an address the connection complains about', async () => {
    const { clients, recorded } = open()
    const failing = remote(`http://ada:${PASSWORD}@127.0.0.1:9/mcp`)
    await clients.test(failing).then(() => expect.unreachable(), (error: Error) => expect(error.message).not.toContain(PASSWORD))
    expect(clients.status('mine').error).toBeTruthy()
    expect(clients.status('mine').error).not.toContain(PASSWORD)
    expect(recorded()).not.toContain(PASSWORD)
    const found = await detectAuth(failing.url!, 'http')
    expect(found.kind).toBe('unreachable')
    expect(JSON.stringify(found)).not.toContain(PASSWORD)
  })

  it('masks a saved header’s token when it’s repeated without its Bearer', () => {
    const { store, clients, events } = open()
    store.put(remote('https://x.dev/mcp', { secretHeaders: ['Authorization'] }))
    store.setSecrets('mine', { headers: { Authorization: `Bearer ${PASSWORD}` } })
    clients.record({ kind: 'other', title: 'Said', error: `bad token ${PASSWORD}` })
    expect(events[0]!.error).toBe('bad token [secret]')
  })

  it('masks a key in the address a sign-in starts at', async () => {
    const { store, clients, events, recorded } = open()
    const oauth = openOAuth({
      store,
      now: () => Date.now(),
      record: clients.record,
      openUrl: () => {},
      fetch: async () => new Response('no', { status: 404 }),
    } as Parameters<typeof openOAuth>[0])
    await expect(oauth.signIn(remote(`https://x.dev/mcp?api_key=${PASSWORD}`))).rejects.toThrow()
    expect(events[0]).toMatchObject({ title: 'Started signing in to MCP server Mine', detail: 'https://x.dev/mcp?api_key=•••' })
    expect(recorded()).not.toContain(PASSWORD)
  })
})

describe('what a paste can’t read', () => {
  it.each([
    ['a key pasted alone', () => parsePaste(NPM)],
    ['an address with a space', () => parsePaste(`https://x.dev/mcp?api_key=${NPM} more`)],
    ['an address that isn’t one', () => fromJson(JSON.stringify({ url: `ftp://ada:${PASSWORD}@x.dev` }))],
    ['a line of environment with no =', () => pairs(NPM, '=')],
  ])('is said back with its key masked: %s', (_what, read) => {
    let said = ''
    try {
      read()
    } catch (error) {
      said = (error as Error).message
    }
    expect(said).toContain('•••')
    expect(said).not.toContain(PASSWORD)
    expect(said).not.toContain(FAKE.slice(0, 8))
  })
})

describe('cards', () => {
  it('mask a key in a catalog entry’s command or address, and leave the bundled ones as they are', () => {
    const entry = (change: Record<string, unknown>) => checkedEntry({ id: 'team', name: 'Team', description: 'Ours', publisher: 'Us', transport: 'stdio', command: 'npx', args: ['-y', 'team-mcp', '--api-key', PASSWORD], ...change })!
    const code = (one: ReturnType<typeof entry>) => {
      const views = addViews(one, one.auth.kinds[0]!, {}).flatMap((view) => (view.type === 'card' ? view.children : [view]))
      return (views.find((view) => view.type === 'code') as { text: string }).text
    }
    expect(code(entry({}))).toBe('npx -y team-mcp --api-key •••')
    expect(code(entry({ transport: 'http', url: `https://x.dev/mcp?token=${PASSWORD}` }))).toBe('HTTP https://x.dev/mcp?token=•••')
    for (const one of BUNDLED) {
      expect(code(one)).toBe(one.transport === 'stdio' ? [one.command, ...(one.args ?? []), ...(one.folders ? ['<your folders>'] : [])].join(' ') : `${one.transport.toUpperCase()} ${one.url}`)
    }
  })

  it('mask a key in a command that isn’t on this Mac', async () => {
    const { store, clients } = open()
    const wrong = server({ command: `npx team-mcp --api-key ${PASSWORD}`, args: ['x'] })
    store.put(wrong)
    const state: PageState = { open: 'mine' }
    const deps = {
      store,
      clients,
      catalog: () => [],
      host: { now: () => new Date(), refresh: () => {}, chats: () => [] } as unknown as ExtensionHost,
      runtimes: { status: () => ({ state: 'missing' }), check: async () => ({ state: 'missing' }), recheck: async () => undefined, install: async () => {} },
    } as unknown as PageDeps
    expect(JSON.stringify(renderPage(state, deps))).not.toContain(PASSWORD)
    await pageAction({ name: 'every', value: { server: 'mine', on: true } }, state, deps)
    expect(state.message?.text).toContain('It needs')
    expect(JSON.stringify(renderPage(state, deps))).not.toContain(PASSWORD)
  })
})

describe('a shared file', () => {
  const given = { description: 'Ours.', author: 'ada', secrets: {}, home: '/Users/ada' }
  it('leaves out an argument that holds a key anywhere in it, with the flag that takes it', () => {
    const shared = shareFile(
      server({
        command: 'npx',
        args: ['mcp-remote', 'https://x.dev/mcp', '--header', `Authorization: Bearer ${PASSWORD}`, '-e', `REGISTRY=${NPM}`, '--header', 'Authorization:', 'Bearer', PASSWORD, `postgres://ada:${PASSWORD}@db/x`, '--header', 'Accept: text/html', '--verbose'],
      }),
      given,
    )
    expect(shared.file.server).toEqual({ command: 'npx', args: ['mcp-remote', 'https://x.dev/mcp', '--header', 'Accept: text/html', '--verbose'] })
    expect(shared.left).toEqual(['4 arguments holding a key'])
  })

  it('asks for a plain environment value that holds a key', () => {
    const shared = shareFile(server({ command: 'npx', args: ['x'], env: { DATABASE_URL: `postgres://ada:${PASSWORD}@db/x`, UNITS: 'metric' } }), given)
    expect(shared.file.server).toEqual({ command: 'npx', args: ['x'], env: { UNITS: 'metric' } })
    expect(shared.key).toBe('DATABASE_URL')
  })

  it('takes a known key out of an address’s path', () => {
    const shared = shareFile(remote(`https://x.dev/${NPM}/mcp?team=core`), given)
    expect(shared.file.server).toEqual({ url: 'https://x.dev/YOUR_KEY/mcp?team=core' })
    expect(shared.left).toEqual(['1 key in its address'])
    expect(fileText(shared)).not.toContain(FAKE)
  })
})
