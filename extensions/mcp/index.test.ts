import { getEventListeners } from 'node:events'
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ActivityEvent, ActivityInput, Extension, ExtensionContext, ExtensionHost, ExtensionView, SentTurn } from '@kothar/extension-api'
import { startCore } from '@kothar/core/main'
import type { Adapter, ClientMessage, CoreMessage, SessionOptions } from '@kothar/core/shared'
import { sandboxingMachine } from '@kothar/core/test-machine'
import { until } from '@kothar/core/test-wait'
import { afterEach, describe, expect, it } from 'vitest'
import { MAX_CRASHES, openClients } from './clients.ts'
import { createMcpExtension } from './index.ts'
import { MAX_TOOL_NAME, relayedName } from './names.ts'
import { pageAction } from './settings-actions.ts'
import { checkedServer, hint, masked, openStore, type ServerConfig } from './store.ts'

const FAKE = fileURLToPath(new URL('./fixtures/fake-server.mjs', import.meta.url))

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const tempDir = (prefix: string) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const fakeServer = (change: Partial<ServerConfig> = {}): ServerConfig => ({
  id: 'fake',
  name: 'Fake',
  enabled: true,
  transport: 'stdio',
  command: process.execPath,
  args: [FAKE],
  env: {},
  secretEnv: ['FAKE_TOKEN'],
  approval: 'ask',
  spaces: 'all',
  addedAt: '2026-11-12T00:00:00.000Z',
  ...change,
})

describe('names', () => {
  it('names a relayed tool <server>__<tool>, cleaned', () => {
    expect(relayedName('github', 'create_issue')).toBe('github__create_issue')
    expect(relayedName('my-server', 'do.thing now')).toBe('my-server__do_thing_now')
  })

  it('keeps long names within the limit, apart by a hash', () => {
    const a = relayedName('atlassian', 'x'.repeat(60) + 'a')
    const b = relayedName('atlassian', 'x'.repeat(60) + 'b')
    expect(a.length).toBe(MAX_TOOL_NAME)
    expect(a).not.toBe(b)
    expect(a.startsWith('atlassian__xxx')).toBe(true)
  })
})

describe('store', () => {
  it('keeps secrets out of servers.json, in a file only the user can read', () => {
    const store = openStore(tempDir('kothar-mcp-store-'))
    store.put(fakeServer())
    store.setSecrets('fake', { env: { FAKE_TOKEN: 'ghp_supersecret123' } })
    expect(readFileSync(join(store.dir, 'servers.json'), 'utf8')).not.toContain('ghp_supersecret123')
    expect(statSync(join(store.dir, 'secrets.json')).mode & 0o777).toBe(0o600)
    expect(store.secrets('fake')).toEqual({ env: { FAKE_TOKEN: 'ghp_supersecret123' } })
    store.remove('fake')
    expect(store.servers()).toEqual([])
    expect(store.secrets('fake')).toEqual({})
  })

  it('drops servers it can’t use, and repeats', () => {
    expect(checkedServer({ ...fakeServer(), id: 'Bad Id' })).toBeUndefined()
    expect(checkedServer({ ...fakeServer(), command: '' })).toBeUndefined()
    expect(checkedServer({ id: 'r', name: 'R', transport: 'http', url: 'ftp://x' })).toBeUndefined()
    expect(checkedServer({ id: 'r', name: 'R', transport: 'http', url: 'https://x.dev/mcp' })).toMatchObject({ approval: 'ask', spaces: 'all', enabled: false })
  })

  it('masks every secret in text, and hints at one by its end', () => {
    expect(masked('token=abcd1234 and abcd1234 again, short=ab', ['abcd1234', 'ab'])).toBe('token=[secret] and [secret] again, short=ab')
    expect(hint('ghp_supersecret123')).toBe('••••t123')
    expect(hint('short')).toBe('••••')
  })
})

// The user's only copy of their servers and keys: nothing Kothar does may write over one it couldn't read.
describe('a servers or keys file that can’t be read', () => {
  const KEY = 'ghp_supersecret123'
  const saved = () => {
    const store = openStore(tempDir('kothar-mcp-damaged-'))
    store.put(fakeServer())
    store.setSecrets('fake', { env: { FAKE_TOKEN: KEY } })
    const file = (name: string) => join(store.dir, name)
    // Cut short, as a disk that filled up or a power cut leaves it.
    const damage = (name: string) => {
      const cut = readFileSync(file(name), 'utf8').slice(0, -5)
      writeFileSync(file(name), cut)
      return cut
    }
    const aside = (name: string) => readdirSync(store.dir).filter((one) => one.startsWith(`${name}.damaged-`)).map(file)
    return { store, file, damage, aside }
  }

  it('moves a damaged keys file aside, still private, and says where without saying a key', () => {
    const { store, file, damage, aside } = saved()
    store.secretValues()
    chmodSync(file('secrets.json'), 0o644)
    const cut = damage('secrets.json')
    store.setSecrets('other', { env: { OTHER: 'new-key-1' } })
    const [kept] = aside('secrets.json')
    expect(readFileSync(kept!, 'utf8')).toBe(cut)
    expect(statSync(kept!).mode & 0o777).toBe(0o600)
    expect(statSync(file('secrets.json')).mode & 0o777).toBe(0o600)
    expect(store.secrets('other')).toEqual({ env: { OTHER: 'new-key-1' } })
    expect(store.servers().map((s) => s.id)).toEqual(['fake'])
    expect(store.damaged.all().map((note) => note.text)).toEqual([expect.stringContaining(kept!)])
    expect(readFileSync(file('damaged.json'), 'utf8')).not.toContain(KEY)
    // A server still running with the old key may say it.
    expect(store.secretValues()).toContain(KEY)
  })

  it('moves a damaged servers file aside with its keys, so a new server can’t be given an old one’s', () => {
    const { store, damage, aside } = saved()
    const cut = damage('servers.json')
    store.put(fakeServer({ command: 'another' }))
    expect(readFileSync(aside('servers.json')[0]!, 'utf8')).toBe(cut)
    expect(readFileSync(aside('secrets.json')[0]!, 'utf8')).toContain(KEY)
    expect(store.secrets('fake')).toEqual({})
    const [note] = store.damaged.all()
    expect(note!.text).toContain(aside('servers.json')[0]!)
    expect(note!.text).toContain(aside('secrets.json')[0]!)
  })

  it.each(['[]', '{"mcpServers":{}}', ''])('counts a servers file holding %j as damaged', (text) => {
    const { store, file, aside } = saved()
    writeFileSync(file('servers.json'), text)
    expect(store.servers()).toEqual([])
    expect(readFileSync(aside('servers.json')[0]!, 'utf8')).toBe(text)
  })

  it.skipIf(process.getuid?.() === 0)('leaves files it isn’t allowed to read as they are, uses what they last held, and refuses to change them', () => {
    const { store, file } = saved()
    const names = ['servers.json', 'secrets.json']
    const before = names.map((name) => readFileSync(file(name), 'utf8'))
    store.secretValues()
    store.servers()
    for (const name of names) chmodSync(file(name), 0o000)
    expect(store.unreadable()).toBe(true)
    expect(store.servers().map((s) => s.id)).toEqual(['fake'])
    expect(store.secretValues()).toContain(KEY)
    expect(() => store.put(fakeServer({ id: 'b' }))).toThrow(/can't read your MCP servers just now.*nothing was changed/)
    expect(() => store.setSecrets('b', { env: { B: 'bbbb' } })).toThrow(/nothing was changed/)
    expect(() => store.remove('fake')).toThrow(/nothing was changed/)
    for (const name of names) chmodSync(file(name), 0o600)
    expect(names.map((name) => readFileSync(file(name), 'utf8'))).toEqual(before)
    expect(store.unreadable()).toBe(false)
    expect(store.damaged.all()).toEqual([])
    expect(readdirSync(store.dir).sort()).toEqual(['secrets.json', 'servers.json'])
  })

  it.skipIf(process.getuid?.() === 0)('doesn’t take files in a folder it can’t look in for missing ones', () => {
    const { store } = saved()
    store.servers()
    chmodSync(store.dir, 0o000)
    try {
      expect(store.unreadable()).toBe(true)
      expect(store.servers().map((s) => s.id)).toEqual(['fake'])
      expect(() => store.put(fakeServer({ id: 'b' }))).toThrow(/nothing was changed/)
    } finally {
      chmodSync(store.dir, 0o700)
    }
    expect(store.unreadable()).toBe(false)
  })
})

describe('clients', () => {
  const open = (change: Partial<ServerConfig> = {}, idleMs = 60_000) => {
    const store = openStore(tempDir('kothar-mcp-clients-'))
    const server = fakeServer({ ...change, env: { FAKE_STARTS: join(store.dir, 'starts.log'), ...change.env } })
    store.put(server)
    store.setSecrets(server.id, { env: { FAKE_TOKEN: 'sk-live-0123456789' } })
    const events: ActivityInput[] = []
    const slept: number[] = []
    const clients = openClients({
      store,
      home: tmpdir(),
      now: () => Date.now(),
      record: (event) => events.push(event),
      idleMs: () => idleMs,
      sleep: async (ms) => void slept.push(ms),
    })
    cleanups.push(() => clients.stopAll())
    const starts = () => readFileSync(join(store.dir, 'starts.log'), 'utf8').trim().split('\n').length
    return { store, server, clients, events, slept, starts }
  }

  it('starts a server on first call, passes it its secrets, and records the call masked', async () => {
    const { clients, server, events, store } = open()
    const result = await clients.call(server, 'echo', { text: 'hi sk-live-0123456789' }, 'chat1')
    expect(result.content).toEqual([{ type: 'text', text: 'hi sk-live-0123456789 token=sk-live-0123456789' }])
    expect(clients.status('fake').state).toBe('connected')
    expect(store.tools('fake')?.tools.map((t) => t.name)).toEqual(['echo', 'picture', 'fail', 'crash', 'add_tool'])
    const call = events.find((e) => e.kind === 'tool')!
    expect(call).toMatchObject({ chatId: 'chat1', title: 'Called echo on MCP server Fake', result: 'hi [secret] token=[secret]' })
    expect(JSON.stringify(events)).not.toContain('sk-live-0123456789')
    expect(events.map((e) => e.title)).toContain('Started MCP server Fake')
  })

  it('records the server’s line with a secret inside a whole-command argument masked, and quoted as a shell needs it', async () => {
    const { clients, server, events } = open({ args: [FAKE, `npx s --header 'Authorization: Bearer SEKRET99' --token SEKRET99`] })
    await clients.call(server, 'echo', { text: 'hi' }, 'chat1')
    const started = events.find((e) => e.title === 'Started MCP server Fake')!
    expect(started.detail).toContain(`'npx s --header '\\''Authorization: Bearer •••'\\'' --token •••'`)
    expect(JSON.stringify(events)).not.toContain('SEKRET99')
    expect(server.args).toEqual([FAKE, `npx s --header 'Authorization: Bearer SEKRET99' --token SEKRET99`])
  })

  it('passes pictures and tool errors through', async () => {
    const { clients, server } = open()
    expect((await clients.call(server, 'picture', {}, 'c')).content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' })
    expect(await clients.call(server, 'fail', {}, 'c')).toMatchObject({ isError: true })
  })

  it('restarts a crashed server on the next call after a pause, and gives up after too many in a row', async () => {
    const { clients, server, events, slept, starts } = open()
    await clients.call(server, 'echo', { text: 'a' }, 'c')
    await expect(clients.call(server, 'crash', {}, 'c')).rejects.toThrow()
    await until(() => clients.status('fake').crashes === 1)
    expect(events.map((e) => e.title)).toContain('MCP server Fake stopped unexpectedly')
    await clients.call(server, 'echo', { text: 'b' }, 'c')
    expect(starts()).toBe(2)
    expect(slept.length).toBe(1)
    expect(events.find((e) => e.kind === 'retry')?.title).toBe('Restarted MCP server Fake (crash 1 in a row)')
    // A call that works clears the count; then crash after crash until it gives up.
    expect(clients.status('fake').crashes).toBe(0)
    for (let i = 1; i <= MAX_CRASHES; i++) {
      await expect(clients.call(server, 'crash', {}, 'c')).rejects.toThrow()
      await until(() => clients.status('fake').crashes === i)
    }
    expect(clients.status('fake').state).toBe('failed')
    await expect(clients.call(server, 'echo', { text: 'c' }, 'c')).rejects.toThrow('left it stopped')
    expect(slept).toEqual([expect.any(Number), expect.any(Number), expect.any(Number), expect.any(Number), expect.any(Number)])
    await clients.reset('fake')
    expect((await clients.call(server, 'echo', { text: 'd' }, 'c')).content[0]).toMatchObject({ text: expect.stringContaining('d') })
  })

  it('stops a server once it’s idle, and starts it again when called', async () => {
    const { clients, server, events, starts } = open({}, 30)
    await clients.call(server, 'echo', { text: 'a' }, 'c')
    await until(() => !clients.running('fake'))
    expect(events.map((e) => e.detail)).toContain('Because it was idle')
    await clients.call(server, 'echo', { text: 'b' }, 'c')
    expect(starts()).toBe(2)
  })

  it('lists the tools again when the server says they changed', async () => {
    const { clients, server, store } = open()
    await clients.call(server, 'add_tool', {}, 'c')
    await until(() => store.tools('fake')!.tools.some((t) => t.name === 'added'))
  })

  it('tests a connection without disturbing one in use, and says why one fails', async () => {
    const { clients, server, events } = open()
    expect((await clients.test(server)).tools).toHaveLength(5)
    expect(clients.running('fake')).toBe(false)
    const broken = fakeServer({ id: 'broken', name: 'Broken', args: ['-e', 'console.error("missing API key sk-live-0123456789"); process.exit(1)'] })
    await expect(clients.test(broken)).rejects.toThrow('missing API key [secret]')
    expect(clients.status('broken').state).toBe('failed')
    expect(JSON.stringify(events)).not.toContain('sk-live-0123456789')
  })
})

describe('a call stopped by the user', () => {
  const LATE = 'too late'
  const open = (change: Partial<Parameters<typeof openClients>[0]> = {}) => {
    const store = openStore(tempDir('kothar-mcp-stopped-'))
    const [log, starts] = [join(store.dir, 'wait.log'), join(store.dir, 'starts.log')]
    const server = fakeServer({ env: { FAKE_WAIT: log, FAKE_STARTS: starts } })
    store.put(server)
    const events: ActivityInput[] = []
    const clients = openClients({ store, home: tmpdir(), now: () => Date.now(), record: (event) => events.push(event), idleMs: () => 60_000, ...change })
    cleanups.push(() => clients.stopAll())
    const lines = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [])
    const calls = () => events.filter((event) => event.kind === 'tool')
    return { server, clients, events, calls, heard: () => lines(log), starts: () => lines(starts).length }
  }

  it('is cancelled at the server, which goes on running; its late answer is dropped, and it counts as stopped, not failed', async () => {
    const t = open()
    const stop = new AbortController()
    const call = t.clients.call(t.server, 'wait', {}, 'c', stop.signal)
    await until(() => t.heard().includes('called'))
    stop.abort()
    await expect(call).rejects.toThrow('aborted')
    await until(() => t.heard().includes('cancelled'))
    expect(t.calls()).toEqual([expect.objectContaining({ title: 'Stopped wait on MCP server Fake', detail: expect.stringContaining('the server was told to stop it too') })])
    expect(t.calls()[0]).not.toHaveProperty('error')
    // The next call is answered, by the same process, with its own answer.
    expect((await t.clients.call(t.server, 'echo', { text: 'next' }, 'c')).content).toEqual([{ type: 'text', text: 'next' }])
    expect(JSON.stringify(t.events)).not.toContain(LATE)
    expect(t.starts()).toBe(1)
    expect(t.clients.status('fake')).toMatchObject({ state: 'connected', crashes: 0 })
  })

  it('isn’t sent when it was still waiting for its server to start, which goes on starting', async () => {
    const gate = Promise.withResolvers<void>()
    const t = open({ beforeLocalStart: () => gate.promise })
    const stop = new AbortController()
    const call = t.clients.call(t.server, 'wait', {}, 'c', stop.signal)
    stop.abort()
    await expect(call).rejects.toThrow('aborted')
    expect(t.calls()).toEqual([expect.objectContaining({ title: 'Stopped wait on MCP server Fake', detail: 'Stopped before it was sent to the server' })])
    gate.resolve()
    expect((await t.clients.call(t.server, 'echo', { text: 'next' }, 'c')).content).toEqual([{ type: 'text', text: 'next' }])
    expect(t.heard()).toEqual([])
    expect(t.starts()).toBe(1)
  })

  it('starts nothing when it was stopped already, and leaves no listener after calls that worked', async () => {
    const t = open()
    await expect(t.clients.call(t.server, 'echo', { text: 'a' }, 'c', AbortSignal.abort())).rejects.toThrow('aborted')
    expect(t.starts()).toBe(0)
    const { signal } = new AbortController()
    for (let i = 0; i < 20; i++) await t.clients.call(t.server, 'echo', { text: 'a' }, 'c', signal)
    expect(getEventListeners(signal, 'abort')).toEqual([])
  })
})

describe('a server changed, stopped or deleted while it starts', () => {
  // One that doesn't answer while the file is there: caught starting for as long as the test needs.
  const starting = async () => {
    const store = openStore(tempDir('kothar-mcp-starting-'))
    const hold = join(store.dir, 'hold')
    const log = join(store.dir, 'starts.log')
    const server = fakeServer({ env: { FAKE_STARTS: log, FAKE_HOLD: hold } })
    store.put(server)
    store.setSecrets('fake', { env: { FAKE_TOKEN: 'old-key-000' } })
    writeFileSync(hold, '')
    const events: ActivityInput[] = []
    const clients = openClients({ store, home: tmpdir(), now: () => Date.now(), record: (event) => events.push(event), idleMs: () => 60_000 })
    cleanups.push(() => clients.stopAll())
    const act = (name: string, value: unknown) =>
      pageAction({ name, value: value as never }, {}, { store, clients, catalog: () => [], host: { now: () => new Date(), refresh() {}, chats: () => [] } as unknown as ExtensionHost })
    const pids = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => Number(line.split(' ')[1])) : [])
    const alive = () =>
      pids().filter((pid) => {
        try {
          return process.kill(pid, 0)
        } catch {
          return false
        }
      })
    const call = () => clients.call(server, 'echo', { text: 'a' }, 'c').then((result) => JSON.stringify(result.content), String)
    const first = call()
    await until(() => pids().length === 1)
    return { store, clients, events, act, pids, alive, call, first, answer: () => rmSync(hold) }
  }

  it('starts over with a key saved meanwhile, so the call waiting for it uses the new one', async () => {
    const t = await starting()
    t.answer()
    await t.act('secrets:fake', { FAKE_TOKEN: 'new-key-111' })
    expect(await t.first).toContain('new-key-111')
    expect(await t.call()).toContain('new-key-111')
    expect(t.pids()).toHaveLength(2)
    expect(t.alive()).toEqual([t.pids()[1]])
    expect(t.clients.status('fake')).toMatchObject({ state: 'connected', crashes: 0 })
  })

  it('leaves nothing running once it’s deleted, and lets the call go', async () => {
    const t = await starting()
    const deleted = t.act('remove', 'fake')
    // One more call as it's being deleted.
    const late = t.call()
    await deleted
    expect(await t.first).toContain('Fake was removed')
    expect(await late).toContain('Fake was removed')
    expect(t.pids()).toHaveLength(1)
    expect(t.alive()).toEqual([])
    expect(t.clients.active('fake')).toBe(false)
    expect(t.store.servers()).toEqual([])
    expect(t.events.map((e) => e.title)).not.toContain('Couldn\'t start MCP server Fake')
  })

  it('ends one deleted behind its back as soon as it has started', async () => {
    const t = await starting()
    t.answer()
    await t.clients.reset('fake')
    t.store.remove('fake')
    expect(await t.first).toContain('Fake was removed')
    await until(() => !t.alive().length)
    expect(t.clients.running('fake')).toBe(false)
  })

  it('ends a test of it too, and stops when the user presses Stop', async () => {
    const t = await starting()
    const tested = t.clients.test(t.store.server('fake')!).catch(String)
    await until(() => t.pids().length === 2)
    await t.clients.stop('fake')
    expect(await tested).toContain('Fake was stopped while it was starting')
    expect(await t.first).toContain('Fake was stopped while it was starting')
    expect(t.alive()).toEqual([])
    expect(t.clients.status('fake').state).toBe('stopped')
  })

  it('leaves nothing running when Kothar quits', async () => {
    const t = await starting()
    await t.clients.stopAll()
    await t.first
    expect(t.alive()).toEqual([])
  })
})

// Kothar with the extension and a fake engine that holds its turn open, so a test can call Kothar's MCP server as
// the engine would, with the session's token.
// windsDown: Stop doesn't end the turn at once, as an engine finishing what it's on.
async function kotharWith(servers: ServerConfig[], secrets: Record<string, Record<string, string>> = {}, { windsDown = false } = {}) {
  const garage = tempDir('kothar-mcp-core-')
  const sessions: { options: SessionOptions }[] = []
  const held: Adapter = {
    id: 'held',
    kotharMcp: true,
    detect: async () => ({ installed: true, signedIn: true }),
    start(_machine, options, emit) {
      sessions.push({ options })
      return {
        prompt: () => emit({ type: 'turn.started' }),
        interrupt: () => void (windsDown || emit({ type: 'turn.completed', error: 'Interrupted' })),
        respond() {},
        close() {},
      }
    },
  }
  const mcp = createMcpExtension({ shell: '' })
  // Its own context, as the core starts it, for drawing its Settings page.
  let started: ExtensionContext | undefined
  const start = mcp.onStart
  mcp.onStart = (context) => {
    started = context
    return start?.call(mcp, context)
  }
  const settingsPage = () => mcp.settingsView!.render(started!) as ExtensionView
  const activity: ActivityEvent[] = []
  const sent: SentTurn[] = []
  const watcher: Extension = {
    id: 'watcher',
    name: 'Watcher',
    description: '',
    enabledByDefault: true,
    onActivity: (event) => void activity.push(event),
    onTurnSent: (turn) => void sent.push(turn),
  }
  const env = { KOTHAR_ENGINE: 'held', KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_PORT: '0' }
  const kothar = await startCore({ env, adapters: [held], extensions: [mcp, watcher], machine: sandboxingMachine, startProfile: 'always-ask' })
  // A server's tools are listed in the background and saved to the main folder when they arrive, which can be after
  // Kothar closed: cleaning up waits for that, or the save makes the folder again.
  const listing: Promise<unknown>[] = []
  cleanups.push(async () => {
    await kothar.close(true)
    await Promise.allSettled(listing)
  })
  const messages: CoreMessage[] = []
  kothar.core.onMessage((m) => messages.push(m))
  const handle = (m: ClientMessage) => kothar.core.handle(m, (r) => messages.push(r))
  handle({ type: 'engine.setEnabled', engine: 'held', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  await until(() => mcp.state().store !== undefined)
  const { store, clients } = mcp.state()
  const list = clients!.test
  clients!.test = (server) => {
    const listed = list(server)
    listing.push(listed)
    return listed
  }
  for (const server of servers) store!.put(server)
  for (const [id, env] of Object.entries(secrets)) store!.setSecrets(id, { env })
  handle({ type: 'chat.create', name: 'Space' })
  const chatId = kothar.core.chats().findLast((c) => c.name === 'Space')!.id
  const chat = () => kothar.core.chats().find((c) => c.id === chatId)!

  let id = 0
  const rpc = async (method: string, params: unknown = {}) => {
    const { url, token } = sessions.at(-1)!.options.kotharMcp!
    const response = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
    })
    const body = await response.json()
    return body.result ?? { rpcError: body.error }
  }
  const turn = async (text = 'go') => {
    const count = sessions.length
    if (chat().status !== 'idle') {
      handle({ type: 'chat.interrupt', chatId })
      await until(() => chat().status === 'idle')
    }
    handle({ type: 'chat.send', chatId, text })
    await until(() => sessions.length > count)
  }
  const names = async () => ((await rpc('tools/list')).tools as { name: string }[]).map((t) => t.name).filter((n) => n.includes('__')).sort()
  const card = (name: string) => chat().entries.findLast((e) => e.type === 'permission.requested' && e.name === name)
  return { kothar, mcp, store: store!, chatId, chat, handle, rpc, turn, names, card, activity, sent, sessions, settingsPage }
}

describe('relayed through Kothar’s MCP server', () => {
  it('offers the servers’ tools to every engine through Kothar’s server alone, and runs one after the user allows it', async () => {
    const t = await kotharWith([fakeServer()], { fake: { FAKE_TOKEN: 'sk-live-0123456789' } })
    await t.mcp.state().clients!.test(fakeServer())
    await t.turn()
    // The engine is handed no MCP server of its own, and no secret.
    expect(t.sessions.at(-1)!.options.mcpServers).toBeUndefined()
    expect(JSON.stringify(t.sessions.at(-1)!.options)).not.toContain('sk-live')
    expect(await t.names()).toEqual(['fake__add_tool', 'fake__crash', 'fake__echo', 'fake__fail', 'fake__picture'])
    const call = t.rpc('tools/call', { name: 'fake__echo', arguments: { text: 'hello' } })
    await until(() => t.card('MCP fake/echo') !== undefined)
    const card = t.card('MCP fake/echo')!
    if (card.type !== 'permission.requested') throw new Error('no card')
    expect(card).toMatchObject({ kind: 'mcp', summary: 'Fake: echo', input: { text: 'hello' } })
    t.handle({ type: 'permission.respond', chatId: t.chatId, requestId: card.requestId, allow: true })
    expect((await call).content).toEqual([{ type: 'text', text: 'hello token=sk-live-0123456789' }])
    // Recorded: the permission with its rule, and the call, masked.
    expect(t.activity.find((e) => e.kind === 'permission')).toMatchObject({ decision: 'allowed', rule: 'You' })
    expect(t.activity.find((e) => e.kind === 'tool' && e.title === 'Called echo on MCP server Fake')).toMatchObject({ result: 'hello token=[secret]' })
    expect(JSON.stringify(t.activity)).not.toContain('sk-live-0123456789')
    // The Inspector's record of the turn lists the relayed tools as this extension's, with their descriptions.
    const tools = t.sent.at(-1)!.sections.filter((s) => s.source === 'tools' && s.label.includes('fake__'))
    expect(tools.map((s) => s.label)).toContain('MCP servers tool: fake__echo')
    expect(tools.find((s) => s.label.endsWith('fake__echo'))!.text).toContain('[Fake] Echo the text back')
    expect(JSON.stringify(t.sent)).not.toContain('sk-live-0123456789')
  })

  it('tells the user once, in the chat of their next message, that their keys were damaged and where they are', async () => {
    const t = await kotharWith([fakeServer()], { fake: { FAKE_TOKEN: 'sk-live-0123456789' } })
    const file = join(t.store.dir, 'secrets.json')
    writeFileSync(file, readFileSync(file, 'utf8').slice(0, -5))
    const said = () => t.chat().entries.filter((e) => JSON.stringify(e).includes('secrets.json.damaged-'))
    await t.turn()
    await until(() => said().length === 1)
    await t.turn('again')
    expect(said()).toHaveLength(1)
    expect(JSON.stringify(said())).not.toContain('sk-live')
    expect(existsSync(file)).toBe(false)
    expect(JSON.stringify(t.settingsPage())).toContain('secrets.json.damaged-')
  })

  it('tells the agent when the user says no', async () => {
    const t = await kotharWith([fakeServer()])
    await t.mcp.state().clients!.test(fakeServer())
    await t.turn()
    const call = t.rpc('tools/call', { name: 'fake__fail', arguments: {} })
    await until(() => t.card('MCP fake/fail') !== undefined)
    const card = t.card('MCP fake/fail')!
    if (card.type !== 'permission.requested') throw new Error('no card')
    t.handle({ type: 'permission.respond', chatId: t.chatId, requestId: card.requestId, allow: false })
    expect(await call).toMatchObject({ isError: true, content: [{ type: 'text', text: expect.stringContaining("didn't allow") }] })
  })

  const waitServer = (approval: ServerConfig['approval']) => {
    const log = join(tempDir('kothar-mcp-wait-'), 'wait.log')
    return { server: fakeServer({ approval, env: { FAKE_WAIT: log } }), heard: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []) }
  }

  it.each([['at once', false], ['while the engine still winds down', true]])('Stop cancels a call under way at its server, %s', async (_, windsDown) => {
    const { server, heard } = waitServer('all')
    const t = await kotharWith([server], {}, { windsDown })
    await t.mcp.state().clients!.test(server)
    await t.turn()
    const call = t.rpc('tools/call', { name: 'fake__wait', arguments: {} })
    await until(() => heard().includes('called'))
    t.handle({ type: 'chat.interrupt', chatId: t.chatId })
    await until(() => heard().includes('cancelled'))
    expect(t.chat().status).toBe(windsDown ? 'stopping' : 'idle')
    expect(await call).toMatchObject({ isError: true, content: [{ type: 'text', text: 'The turn was stopped' }] })
    const recorded = t.activity.filter((e) => e.title.includes('wait on MCP server Fake'))
    expect(recorded).toEqual([expect.objectContaining({ title: 'Stopped wait on MCP server Fake' })])
    expect(recorded[0]).not.toHaveProperty('error')
  })

  it('Stop takes the card of a call waiting for the user with it, and nothing is sent', async () => {
    const { server, heard } = waitServer('ask')
    const t = await kotharWith([server])
    await t.mcp.state().clients!.test(server)
    await t.turn()
    const call = t.rpc('tools/call', { name: 'fake__wait', arguments: {} })
    await until(() => t.card('MCP fake/wait') !== undefined)
    t.handle({ type: 'chat.interrupt', chatId: t.chatId })
    await until(() => t.chat().status === 'idle')
    expect(await call).toMatchObject({ isError: true })
    // The card is gone: answering it now is refused.
    const card = t.card('MCP fake/wait')!
    if (card.type !== 'permission.requested') throw new Error('no card')
    expect(() => t.handle({ type: 'permission.respond', chatId: t.chatId, requestId: card.requestId, allow: true })).toThrow("isn't waiting")
    expect(heard()).toEqual([])
  })

  it('sends nothing when the user allows it after pressing Stop, while the engine winds down', async () => {
    const { server, heard } = waitServer('ask')
    const t = await kotharWith([server], {}, { windsDown: true })
    await t.mcp.state().clients!.test(server)
    await t.turn()
    const call = t.rpc('tools/call', { name: 'fake__wait', arguments: {} })
    await until(() => t.card('MCP fake/wait') !== undefined)
    t.handle({ type: 'chat.interrupt', chatId: t.chatId })
    const card = t.card('MCP fake/wait')!
    if (card.type !== 'permission.requested') throw new Error('no card')
    t.handle({ type: 'permission.respond', chatId: t.chatId, requestId: card.requestId, allow: true })
    expect(await call).toMatchObject({ isError: true })
    expect(t.activity.find((e) => e.title === 'Stopped wait on MCP server Fake')).toMatchObject({ detail: 'Stopped before it was sent to the server' })
    // A new one gets no card at all.
    const cards = () => t.chat().entries.filter((e) => e.type === 'permission.requested').length
    const before = cards()
    expect(await t.rpc('tools/call', { name: 'fake__wait', arguments: {} })).toMatchObject({ isError: true })
    expect(cards()).toBe(before)
    expect(heard()).toEqual([])
  })

  it('lets the server’s setting allow its read-only tools, or all of them, recorded with that rule', async () => {
    const t = await kotharWith([fakeServer({ approval: 'reads' })])
    await t.mcp.state().clients!.test(fakeServer())
    await t.turn()
    expect((await t.rpc('tools/call', { name: 'fake__echo', arguments: { text: 'x' } })).content[0].text).toBe('x')
    expect(t.activity.find((e) => e.kind === 'permission')).toMatchObject({ decision: 'allowed', rule: 'Extension: MCP servers' })
    const write = t.rpc('tools/call', { name: 'fake__fail', arguments: {} })
    await until(() => t.card('MCP fake/fail') !== undefined)
    t.store.put(fakeServer({ approval: 'all' }))
    const card = t.card('MCP fake/fail')!
    if (card.type !== 'permission.requested') throw new Error('no card')
    t.handle({ type: 'permission.respond', chatId: t.chatId, requestId: card.requestId, allow: true })
    await write
    expect(await t.rpc('tools/call', { name: 'fake__add_tool', arguments: {} })).toMatchObject({ content: [{ text: 'added' }] })
  })

  it('offers a chat only the servers on for its space and not switched off for it, from its next message', async () => {
    const t = await kotharWith([fakeServer(), fakeServer({ id: 'other', name: 'Other', spaces: ['not-this-space'] })])
    await t.mcp.state().clients!.test(fakeServer())
    await t.mcp.state().clients!.test(fakeServer({ id: 'other', name: 'Other' }))
    await t.turn()
    expect((await t.names()).some((n) => n.startsWith('other__'))).toBe(false)
    expect((await t.names()).some((n) => n.startsWith('fake__'))).toBe(true)
    t.store.put(fakeServer({ id: 'other', name: 'Other', spaces: [t.chatId] }))
    t.kothar.core.handle({ type: 'chat.interrupt', chatId: t.chatId }, () => {})
    await t.turn()
    expect((await t.names()).some((n) => n.startsWith('other__'))).toBe(true)
    // Off for this chat: Kothar's server lists tools afresh on every request, so it's gone at once, even for a
    // session that listed it before; a call to it is refused.
    t.mcp.setChatOff(t.chatId, ['fake'])
    expect((await t.names()).some((n) => n.startsWith('fake__'))).toBe(false)
    const refused = await t.rpc('tools/call', { name: 'fake__echo', arguments: { text: 'x' } })
    expect(refused.isError === true || refused.rpcError !== undefined).toBe(true)
    await t.turn()
    expect((await t.names()).some((n) => n.startsWith('fake__'))).toBe(false)
  })

  it('takes a deleted space out of the servers’ lists of spaces they’re on in, with its off file', async () => {
    const t = await kotharWith([fakeServer({ spaces: ['keep'] })])
    t.store.put(fakeServer({ spaces: ['keep', t.chatId] }))
    t.mcp.setChatOff(t.chatId, ['other'])
    t.kothar.core.handle({ type: 'chat.create', name: 'Another' }, () => {})
    t.kothar.core.handle({ type: 'chat.delete', chatId: t.chatId }, () => {})
    await until(() => t.store.server('fake')?.spaces.length === 1)
    expect(t.store.server('fake')!.spaces).toEqual(['keep'])
  })

  it('lists a server never connected before in the background, for the next message', async () => {
    const t = await kotharWith([fakeServer()])
    await t.turn()
    expect(await t.names()).toEqual([])
    await until(() => (t.store.tools('fake')?.tools.length ?? 0) > 0)
    await t.turn()
    expect(await t.names()).toContain('fake__echo')
  })
})

describe('remote servers', () => {
  // A Streamable HTTP MCP server on a spare port that wants Authorization: Bearer right-token.
  async function remote() {
    const { createServer } = await import('node:http')
    const { McpServer } = await import('@modelcontextprotocol/server')
    const { NodeStreamableHTTPServerTransport } = await import('@modelcontextprotocol/node')
    const z = await import('zod')
    const seen: string[] = []
    const http = createServer(async (request, response) => {
      seen.push(String(request.headers['x-team'] ?? ''))
      if (request.headers.authorization !== 'Bearer right-token-123') return void response.writeHead(401).end()
      const server = new McpServer({ name: 'remote', version: '1.0.0' })
      server.registerTool('whoami', { description: 'Who you are', inputSchema: z.object({}) }, async () => ({ content: [{ type: 'text' as const, text: 'you' }] }))
      const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
      await server.connect(transport)
      await transport.handleRequest(request, response)
    })
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>((resolve) => http.close(() => resolve())))
    const port = (http.address() as { port: number }).port
    return { url: `http://127.0.0.1:${port}/mcp`, seen }
  }

  const remoteServer = (url: string): ServerConfig => ({
    id: 'remote',
    name: 'Remote',
    enabled: true,
    transport: 'http',
    url,
    headers: { 'x-team': 'core' },
    secretHeaders: ['Authorization'],
    approval: 'ask',
    spaces: 'all',
    addedAt: '2026-11-12T00:00:00.000Z',
  })

  it('reaches a remote server with its secret header, and says when it needs a sign-in', async () => {
    const { url, seen } = await remote()
    const store = openStore(tempDir('kothar-mcp-remote-'))
    const events: ActivityInput[] = []
    const clients = openClients({ store, home: tmpdir(), now: () => Date.now(), record: (e) => events.push(e), idleMs: () => 60_000 })
    cleanups.push(() => clients.stopAll())
    const server = remoteServer(url)
    store.put(server)
    await expect(clients.test(server)).rejects.toThrow(/sign in/)
    expect(clients.status('remote').state).toBe('needs-sign-in')
    store.setSecrets('remote', { headers: { Authorization: 'Bearer right-token-123' } })
    expect((await clients.test(server)).tools.map((t) => t.name)).toEqual(['whoami'])
    expect((await clients.call(server, 'whoami', {}, 'c')).content).toEqual([{ type: 'text', text: 'you' }])
    expect(seen).toContain('core')
    expect(JSON.stringify(events)).not.toContain('right-token-123')
  })
})

describe('the MCP tab', () => {
  type Row = { key: string; label: string; excerpt: { text: string }; dot: string; selected?: boolean; link?: { text: string; url: string }; button?: { label: string; pressed: boolean; switch: boolean; action: { name: string; value: string } } }
  type View = { type: string; items?: Row[]; children?: View[]; text?: string; url?: string }
  const draw = (t: Awaited<ReturnType<typeof kotharWith>>, chat: unknown = t.chat()) => t.mcp.panels![0]!.render(chat as never, {} as never) as View
  // The tab's server rows, as a space's lead chat (or a subagent's, given) draws them: every list labelled for them.
  const rows = (t: Awaited<ReturnType<typeof kotharWith>>, chat?: unknown) =>
    draw(t, chat).children!.filter((c) => c.type === 'list').flatMap((c) => c.items!)
  const act = async (t: Awaited<ReturnType<typeof kotharWith>>, name: string, value: string) => {
    const before = JSON.stringify(draw(t))
    t.handle({ type: 'extension.panel.action', chatId: t.chatId, extension: 'mcp', panel: 'servers', action: { name, value } })
    await until(() => JSON.stringify(draw(t)) !== before)
  }

  it('says under the name what failed, with Fix in Settings in place of the switch', async () => {
    const broken = fakeServer({ id: 'broken', name: 'Broken', args: ['-e', 'console.error("missing API key"); process.exit(1)'] })
    const t = await kotharWith([fakeServer(), broken])
    await t.mcp.state().clients!.test(fakeServer())
    await expect(t.mcp.state().clients!.test(broken)).rejects.toThrow()
    const items = rows(t)
    const failing = items.find((i) => i.key === 'broken')!
    expect(failing).toMatchObject({ dot: 'error', excerpt: { text: expect.stringMatching(/^Failed: .*missing API key/) }, link: { text: 'Fix in Settings', url: 'kothar:settings/extension:mcp' } })
    expect(failing).not.toHaveProperty('button')
    expect(items.find((i) => i.key === 'fake')).toMatchObject({ dot: 'success', excerpt: { text: expect.stringMatching(/^\d+ tools · every space$/) }, button: { switch: true, pressed: true } })
  })

  it('draws each server as a row with a switch, says where it is on, and drops the old note', async () => {
    const t = await kotharWith([fakeServer(), fakeServer({ id: 'other', name: 'Other', spaces: ['not-this-space'] }), fakeServer({ id: 'idle', name: 'Idle', enabled: false })])
    const view = draw(t)
    expect(JSON.stringify(view)).not.toMatch(/Counts from your next message|Turn on here|Turn off here/)
    expect(view.children!.at(-1)).toMatchObject({ type: 'link', text: 'Add servers…' })
    const items = rows(t)
    expect(items.map((i) => i.key)).toEqual(['fake', 'other'])
    expect(items[0]).toMatchObject({ label: 'Fake', excerpt: { text: 'Starts when first used · every space' }, action: { name: 'open', value: 'fake' }, button: { label: 'Fake', pressed: true, action: { name: 'off' } } })
    expect(items[1]).toMatchObject({ dot: 'faint', excerpt: { text: 'Off' }, button: { pressed: false, action: { name: 'on' } } })
  })

  it('lists every server on in Settings in a space, switches it for the space, and says so until the next message', async () => {
    const t = await kotharWith([
      fakeServer(),
      fakeServer({ id: 'other', name: 'Other', spaces: ['not-this-space'] }),
      fakeServer({ id: 'idle', name: 'Idle', enabled: false }),
    ])
    // Turning on an off-by-default server adds the space to its list, which Kothar 0.4.1 reads the same way.
    await act(t, 'on', 'other')
    expect(t.store.server('other')!.spaces).toEqual(['not-this-space', t.chatId])
    expect(rows(t)[1]!.excerpt.text).toBe('From your next message')
    // Turning off an on-by-default server goes in the space's off file.
    await act(t, 'off', 'fake')
    expect(t.store.server('fake')!.spaces).toBe('all')
    // Switched back before a message: nothing changed, so it says what it is again.
    await act(t, 'on', 'fake')
    expect(rows(t)[0]!.excerpt.text).toMatch(/every space$/)
    await act(t, 'off', 'fake')
    await t.turn()
    expect((await t.names()).some((n) => n.startsWith('fake__'))).toBe(false)
    // The message sent, each row says what it gives again.
    expect(rows(t).map((i) => i.excerpt.text)).toEqual(['Off', expect.stringMatching(/this space only$/)])
    // And back: off by default comes out of the list, on by default out of the off file.
    await act(t, 'off', 'other')
    await act(t, 'on', 'fake')
    expect(t.store.server('other')!.spaces).toEqual(['not-this-space'])
    expect(rows(t).map((i) => i.button!.pressed)).toEqual([true, false])
  })

  it('gives a subagent the servers on in its space, each with a switch for it alone', async () => {
    const t = await kotharWith([fakeServer(), fakeServer({ id: 'other', name: 'Other', spaces: [] })])
    const sub = { id: 'sub-1', parentId: t.chatId, name: 'Sub', worker: true }
    expect(rows(t, sub).map((i) => i.key)).toEqual(['fake'])
    expect(rows(t, sub)[0]!.excerpt.text).toMatch(/on in this space$/)
    await act(t, 'on', 'other')
    expect(rows(t, sub).map((i) => i.key)).toEqual(['fake', 'other'])
    // The lead switching one off takes it from its subagents too.
    await act(t, 'off', 'fake')
    expect(rows(t, sub).map((i) => i.key)).toEqual(['other'])
  })

  it('stays in the space when every server is off in Settings, and says where to turn one on', async () => {
    const t = await kotharWith([fakeServer({ enabled: false }), fakeServer({ id: 'other', name: 'Other', enabled: false })])
    expect(t.mcp.panels![0]!.shown!(t.chat() as never, {} as never)).toBe(true)
    expect(t.mcp.panels![0]!.empty!(t.chat() as never, {} as never)).toBe(false)
    expect(draw(t).children).toEqual([{ type: 'empty', text: 'Your 2 MCP servers are off' }, { type: 'link', text: 'Turn on in Settings', url: 'kothar:settings/extension:mcp' }])
    // No switch here: it would only pick this space for a server that's off everywhere.
    expect(JSON.stringify(draw(t))).not.toMatch(/"switch"|"pressed"/)
    // A subagent's tab is as before: hidden while nothing is on in its space.
    const sub = { id: 'sub-1', parentId: t.chatId, name: 'Sub', worker: true }
    expect(t.mcp.panels![0]!.shown!(sub as never, {} as never)).toBe(false)
  })

  it('names the one server that is off', async () => {
    const t = await kotharWith([fakeServer({ enabled: false })])
    expect(draw(t).children![0]).toEqual({ type: 'empty', text: 'Fake is off' })
  })

  it('counts as empty with no servers, and opened anyway shows where to add them', async () => {
    const t = await kotharWith([])
    expect(t.mcp.panels![0]!.shown!(t.chat() as never, {} as never)).toBe(true)
    expect(t.mcp.panels![0]!.empty!(t.chat() as never, {} as never)).toBe(true)
    expect(draw(t).children).toEqual([{ type: 'empty', text: 'No MCP servers yet' }, { type: 'link', text: 'Add servers…', url: 'kothar:marketplace/tool' }])
  })
})

describe('Settings: one switch, On in every space, and a switch for each space in its options', () => {
  // A switch in Settings, as the window sends it: the row's (every) or a space's in the server's options (space).
  const flip = async (t: Awaited<ReturnType<typeof kotharWith>>, name: 'every' | 'space', value: { server: string; on: boolean; space?: string }) => {
    t.handle({ type: 'extension.settingsView.action', extensionId: 'mcp', action: { name, value } })
    await until(() =>
      name === 'space'
        ? on(t, value.space!, value.server) === value.on
        : value.on
          ? t.store.server(value.server)!.spaces === 'all'
          : t.store.server(value.server)!.spaces !== 'all',
    )
  }
  const space = async (t: Awaited<ReturnType<typeof kotharWith>>, name: string) => {
    t.handle({ type: 'chat.create', name })
    await until(() => t.kothar.core.chats().some((c) => c.name === name))
    return t.kothar.core.chats().findLast((c) => c.name === name)!.id
  }
  // Whether the server is on in a chat, as its MCP tab shows it.
  const on = (t: Awaited<ReturnType<typeof kotharWith>>, chat: string | object, id = 'fake') => {
    const summary = typeof chat === 'string' ? t.kothar.core.chats().find((c) => c.id === chat)! : chat
    const view = t.mcp.panels![0]!.render(summary as never, {} as never) as { children: { type: string; items?: { key: string; button?: { pressed: boolean } }[] }[] }
    const row = view.children.filter((c) => c.type === 'list').flatMap((c) => c.items!).find((i) => i.key === id)
    return !!row?.button?.pressed
  }
  // Settings' page, and the row of a server in it.
  const page = (t: Awaited<ReturnType<typeof kotharWith>>) => t.settingsPage()
  const lists = (view: ExtensionView): { label?: string; items: { key: string; label: string; description?: string; badges?: unknown; detail?: string; button?: { switch?: boolean; pressed?: boolean } }[] }[] => {
    const out: never[] = []
    const walk = (v: ExtensionView) => {
      if (v.type === 'list') out.push(v as never)
      for (const child of 'children' in v && Array.isArray(v.children) ? (v.children as ExtensionView[]) : []) walk(child)
    }
    walk(view)
    return out
  }

  it('draws each server as one row: its name, where it is on under it, and one switch; no badges or right-hand detail', async () => {
    const t = await kotharWith([fakeServer(), fakeServer({ id: 'other', name: 'Other', spaces: [] })], { fake: { FAKE_TOKEN: 'tok-1' }, other: { FAKE_TOKEN: 'tok-2' } })
    const turnedOff = await space(t, 'Turned off')
    t.mcp.setChatOff(turnedOff, ['fake'])
    const rows = lists(page(t))[0]!.items
    expect(rows.map((r) => [r.label, r.description, r.button?.switch, r.button?.pressed])).toEqual([
      ['Fake', 'On in every space but Turned off', true, true],
      ['Other', 'Off', true, false],
    ])
    for (const row of rows) {
      expect(row).not.toHaveProperty('badges')
      expect(row).not.toHaveProperty('detail')
    }
    expect(JSON.stringify(page(t))).not.toMatch(/Starts when needed|community|Unknown/)
  })

  it('off takes it from every space; on gives it to every space but those that turned it off for themselves', async () => {
    const t = await kotharWith([fakeServer()], { fake: { FAKE_TOKEN: 'tok-1' } })
    const using = await space(t, 'Using')
    const turnedOff = await space(t, 'Turned off')
    t.mcp.setChatOff(turnedOff, ['fake'])
    expect([on(t, t.chatId), on(t, using), on(t, turnedOff)]).toEqual([true, true, false])
    await flip(t, 'every', { server: 'fake', on: false })
    expect(t.store.server('fake')).toMatchObject({ enabled: true, spaces: [] })
    expect([on(t, t.chatId), on(t, using), on(t, turnedOff)]).toEqual([false, false, false])
    // A space can still turn it on for itself, in the server's options.
    await flip(t, 'space', { server: 'fake', space: using, on: true })
    expect([on(t, t.chatId), on(t, using), on(t, turnedOff)]).toEqual([false, true, false])
    expect(lists(page(t))[0]!.items[0]!.description).toBe('On in Using')
    // A space made now doesn't get it.
    const later = await space(t, 'Later')
    expect(on(t, later)).toBe(false)
    // On in every space again: every space, the one that turned it off for itself aside.
    await flip(t, 'every', { server: 'fake', on: true })
    expect(t.store.server('fake')!.spaces).toBe('all')
    expect([on(t, t.chatId), on(t, using), on(t, turnedOff), on(t, later)]).toEqual([true, true, false, true])
    // Subagents follow their space, as before.
    expect(on(t, { id: 'sub-1', parentId: using, name: 'Sub', worker: true })).toBe(true)
    expect(on(t, { id: 'sub-2', parentId: turnedOff, name: 'Sub', worker: true })).toBe(false)
  })

  it('off again keeps the spaces picked one by one: on in every space and back leaves them as they were', async () => {
    // The QA run: Pager on in one space, then on in every space, then off in every space; Pager stayed off in it too.
    const t = await kotharWith([fakeServer({ spaces: [] })], { fake: { FAKE_TOKEN: 'tok-1' } })
    const pager = await space(t, 'Pager')
    const other = await space(t, 'Other')
    const later = await space(t, 'Later')
    await flip(t, 'space', { server: 'fake', space: pager, on: true })
    expect([on(t, pager), on(t, other), on(t, later)]).toEqual([true, false, false])
    await flip(t, 'every', { server: 'fake', on: true })
    expect([on(t, pager), on(t, other), on(t, later)]).toEqual([true, true, true])
    // While on in every space, a space switched off here is no longer a pick, and one switched back on is.
    await flip(t, 'space', { server: 'fake', space: other, on: false })
    await flip(t, 'space', { server: 'fake', space: other, on: true })
    await flip(t, 'space', { server: 'fake', space: pager, on: false })
    await flip(t, 'space', { server: 'fake', space: pager, on: true })
    await flip(t, 'every', { server: 'fake', on: false })
    expect(t.store.server('fake')).toMatchObject({ enabled: true, spaces: [other, pager] })
    expect(t.store.server('fake')).not.toHaveProperty('picked')
    expect([on(t, pager), on(t, other), on(t, later)]).toEqual([true, true, false])
    expect(lists(page(t))[0]!.items[0]!.description).toBe('On in Pager and Other')
  })

  it('lists each space in the server’s options with its own switch, the same one as the space’s MCP tab', async () => {
    const t = await kotharWith([fakeServer()])
    const using = await space(t, 'Using')
    await flip(t, 'space', { server: 'fake', space: using, on: false })
    expect(on(t, using)).toBe(false)
    expect(t.store.server('fake')!.spaces).toBe('all')
    t.handle({ type: 'extension.settingsView.action', extensionId: 'mcp', action: { name: 'open', value: 'fake' } })
    await until(() => lists(page(t)).some((l) => l.label === 'Spaces'))
    const spaces = lists(page(t)).find((l) => l.label === 'Spaces')!.items
    expect(spaces.find((i) => i.label === 'Using')!.button).toMatchObject({ switch: true, pressed: false })
    await flip(t, 'space', { server: 'fake', space: using, on: true })
    expect(on(t, using)).toBe(true)
  })

  it('keeps what every space has from servers saved before the switch: nothing is rewritten', async () => {
    const t = await kotharWith([fakeServer({ id: 'listed', name: 'Listed', spaces: [] }), fakeServer({ id: 'idle', name: 'Idle', enabled: false })], { listed: { FAKE_TOKEN: 'tok-1' }, idle: { FAKE_TOKEN: 'tok-2' } })
    const using = await space(t, 'Using')
    t.store.put({ ...t.store.server('listed')!, spaces: [using] })
    const before = JSON.stringify(t.store.servers())
    expect(lists(page(t))[0]!.items.map((r) => [r.label, r.description, r.button?.pressed])).toEqual([
      ['Listed', 'On in Using', false],
      ['Idle', 'Off', false],
    ])
    expect([on(t, using, 'listed'), on(t, t.chatId, 'listed'), on(t, using, 'idle')]).toEqual([true, false, false])
    expect(JSON.stringify(t.store.servers())).toBe(before)
  })
})

describe('the mcp_servers tool', () => {
  const text = (result: { content?: { text?: string }[]; rpcError?: unknown }) => JSON.stringify(result.content?.map((c) => c.text) ?? result.rpcError)

  it('lists each server and whether it is on here, turns one on after the user allows it, and one off without asking', async () => {
    const t = await kotharWith([
      fakeServer(),
      fakeServer({ id: 'other', name: 'Other', spaces: [] }),
      fakeServer({ id: 'idle', name: 'Idle', enabled: false }),
    ])
    await t.mcp.state().clients!.test(fakeServer())
    await t.turn()
    const listed = text(await t.rpc('tools/call', { name: 'mcp_servers', arguments: { action: 'list' } }))
    expect(listed).toContain('fake (Fake): on in this space (on in every space by default), 5 tools')
    expect(listed).toContain('other (Other): off in this space (off unless a space turns it on), 0 tools')
    expect(listed).toContain('idle (Idle): off in Settings (only the user can turn it on there)')
    // On asks first; denied, nothing changes.
    let call = t.rpc('tools/call', { name: 'mcp_servers', arguments: { action: 'set', server: 'other', on: true } })
    await until(() => t.card('Turn on MCP server other') !== undefined)
    let card = t.card('Turn on MCP server other')!
    if (card.type !== 'permission.requested') throw new Error('no card')
    t.handle({ type: 'permission.respond', chatId: t.chatId, requestId: card.requestId, allow: false })
    expect(text(await call)).toContain("didn't allow")
    expect(t.store.server('other')!.spaces).toEqual([])
    // Allowed, the space is added to its list.
    call = t.rpc('tools/call', { name: 'mcp_servers', arguments: { action: 'set', server: 'other', on: true } })
    await until(() => t.chat().entries.filter((e) => e.type === 'permission.requested' && e.name === 'Turn on MCP server other').length === 2)
    card = t.card('Turn on MCP server other')!
    if (card.type !== 'permission.requested') throw new Error('no card')
    t.handle({ type: 'permission.respond', chatId: t.chatId, requestId: card.requestId, allow: true })
    expect(text(await call)).toContain('Other is on in this space from the next message')
    expect(t.store.server('other')!.spaces).toEqual([t.chatId])
    // Off needs no card.
    expect(text(await t.rpc('tools/call', { name: 'mcp_servers', arguments: { action: 'set', server: 'fake', on: false } }))).toContain('Fake is off')
    expect((await t.names()).some((n) => n.startsWith('fake__'))).toBe(false)
    // A server off in Settings stays the user's to turn on.
    expect(text(await t.rpc('tools/call', { name: 'mcp_servers', arguments: { action: 'set', server: 'idle', on: true } }))).toContain('off in Settings')
  })

  it('refuses a subagent', async () => {
    const t = await kotharWith([fakeServer()])
    const tool = t.mcp.tools!.find((x) => x.name === 'mcp_servers')!
    const sub = { id: 'sub-1', parentId: t.chatId, name: 'Sub', worker: true }
    await expect(tool.run({ action: 'set', server: 'fake', on: false }, { caller: sub as never, values: {}, host: {} as never })).rejects.toThrow(
      "A subagent can't change its space's MCP servers",
    )
    expect(await tool.run({ action: 'list' }, { caller: sub as never, values: {}, host: {} as never })).toContain('fake (Fake): on in this space')
  })
})
