import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { EngineEvent } from '@kothar/extension-api'
import { startCore } from '@kothar/core/main'
import type { Adapter, ClientMessage, CoreMessage, SessionOptions } from '@kothar/core/shared'
import { sandboxingMachine } from '@kothar/core/test-machine'
import { until as waitUntil } from '@kothar/core/test-wait'
import { afterEach, describe, expect, it } from 'vitest'
import { forApp, forModel, pageOf } from './apps.ts'
import { MCP_APPS_EXTENSION, uiOf } from './clients.ts'
import { createMcpExtension } from './index.ts'
import type { ServerConfig } from './store.ts'

const FAKE = fileURLToPath(new URL('./fixtures/fake-server.mjs', import.meta.url))
const until = (check: () => boolean) => waitUntil(check, { tries: 600 })

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const tempDir = (prefix: string) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const appServer = (init: string, change: Partial<ServerConfig> = {}): ServerConfig => ({
  id: 'fake',
  name: 'Fake',
  enabled: true,
  transport: 'stdio',
  command: process.execPath,
  args: [FAKE],
  env: { FAKE_APPS: '1', FAKE_INIT: init },
  approval: 'ask',
  spaces: 'all',
  addedAt: '2026-11-30T00:00:00.000Z',
  ...change,
})

async function kotharWithApp(change: Partial<ServerConfig> = {}) {
  const garage = tempDir('kothar-mcp-apps-')
  const init = join(garage, 'init.jsonl')
  const sessions: { options: SessionOptions; emit: (event: EngineEvent) => void }[] = []
  const held: Adapter = {
    id: 'held',
    kotharMcp: true,
    detect: async () => ({ installed: true, signedIn: true }),
    start(_machine, options, emit) {
      sessions.push({ options, emit })
      return {
        prompt: () => emit({ type: 'turn.started' }),
        interrupt: () => emit({ type: 'turn.completed', error: 'Interrupted' }),
        respond() {},
        close() {},
      }
    },
  }
  const mcp = createMcpExtension({ shell: '' })
  const env = { KOTHAR_ENGINE: 'held', KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_PORT: '0' }
  const kothar = await startCore({ env, adapters: [held], extensions: [mcp], machine: sandboxingMachine })
  cleanups.push(() => kothar.close(true))
  const messages: CoreMessage[] = []
  kothar.core.onMessage((m) => messages.push(m))
  const replies: CoreMessage[] = []
  const handle = (m: ClientMessage) => kothar.core.handle(m, (r) => replies.push(r))
  handle({ type: 'engine.setEnabled', engine: 'held', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  await until(() => mcp.state().store !== undefined)
  const server = appServer(init, change)
  mcp.state().store!.put(server)
  await mcp.state().clients!.test(server)
  handle({ type: 'chat.create', name: 'Space' })
  const chatId = kothar.core.chats().findLast((c) => c.name === 'Space')!.id
  const chat = () => kothar.core.chats().find((c) => c.id === chatId)!
  handle({ type: 'chat.send', chatId, text: 'weather' })
  await until(() => sessions.length > 0)
  const session = sessions.at(-1)!
  let id = 0
  const rpc = async (method: string, params: unknown = {}) => {
    const { url, token } = session.options.kotharMcp!
    const response = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
    })
    const body = await response.json()
    return body.result ?? { rpcError: body.error }
  }
  // The engine's side of a call to a relayed tool: its row, Kothar's MCP server answering, then its result.
  const call = async (toolId: string, name: string, input: Record<string, unknown>) => {
    session.emit({ type: 'tool.started', toolId, name: `mcp__kothar__${name}`, kind: 'mcp', summary: name, input })
    const result = await rpc('tools/call', { name, arguments: input })
    session.emit({ type: 'tool.completed', toolId, output: JSON.stringify(result.content), isError: !!result.isError })
    await until(() => chat().entries.some((e) => e.type === 'tool.completed' && e.toolId === toolId))
    return result
  }
  const completed = (toolId: string) => chat().entries.find((e) => e.type === 'tool.completed' && e.toolId === toolId)
  const ask = async (message: ClientMessage) => {
    const count = replies.length
    handle(message)
    await until(() => replies.length > count)
    return replies.at(-1)!
  }
  return { kothar, mcp, chatId, chat, handle, rpc, call, completed, ask, init, garage, messages }
}

describe('MCP Apps metadata', () => {
  it('reads a tool’s ui:// page and visibility, and the older flat key', () => {
    expect(uiOf({ ui: { resourceUri: 'ui://a/b', visibility: ['app'] } })).toEqual({ ui: { resourceUri: 'ui://a/b', visibility: ['app'] } })
    expect(uiOf({ 'ui/resourceUri': 'ui://old' })).toEqual({ ui: { resourceUri: 'ui://old' } })
    expect(uiOf({ ui: { resourceUri: 'https://not-ui' } })).toEqual({})
    expect(uiOf(undefined)).toEqual({})
  })

  it('keeps app-only tools from the agent, and lets pages call any tool that includes them', () => {
    const tool = (visibility?: ('model' | 'app')[]) => ({ name: 't', inputSchema: { type: 'object' as const }, ...(visibility && { ui: { visibility } }) })
    expect(forModel(tool())).toBe(true)
    expect(forModel(tool(['app']))).toBe(false)
    expect(forApp(tool())).toBe(true)
    expect(forApp(tool(['model']))).toBe(false)
  })

  it('takes a page as text or base64, and refuses one that isn’t HTML', () => {
    expect(pageOf({ contents: [{ uri: 'ui://a', mimeType: 'text/html;profile=mcp-app', text: '<p>hi</p>' }] }, 'ui://a').html).toBe('<p>hi</p>')
    const blob = Buffer.from('<p>b</p>').toString('base64')
    expect(pageOf({ contents: [{ uri: 'ui://a', mimeType: 'text/html;profile=mcp-app', blob }] }, 'ui://a').html).toBe('<p>b</p>')
    expect(() => pageOf({ contents: [{ uri: 'ui://a', mimeType: 'application/json', text: '{}' }] }, 'ui://a')).toThrow("isn't an MCP App page")
  })
})

describe('MCP Apps in a chat', () => {
  it('tells the server Kothar shows apps, and hides its app-only tools from the agent', async () => {
    const t = await kotharWithApp()
    expect(JSON.parse(readFileSync(t.init, 'utf8').split('\n')[0]!)).toMatchObject({
      extensions: { [MCP_APPS_EXTENSION]: { mimeTypes: ['text/html;profile=mcp-app'] } },
    })
    const names = ((await t.rpc('tools/list')).tools as { name: string }[]).map((tool) => tool.name)
    expect(names).toContain('fake__chart')
    expect(names).not.toContain('fake__refresh')
  })

  it('shows the tool’s page under its call, with the input, full result and the server’s policy', async () => {
    const t = await kotharWithApp({ approval: 'reads' })
    const result = await t.call('call-1', 'fake__chart', { city: 'Oslo' })
    expect(result.structuredContent).toEqual({ city: 'Oslo', high: 21 })
    const done = t.completed('call-1')
    if (done?.type !== 'tool.completed') throw new Error('no result')
    expect(done.frame).toMatchObject({ extension: 'mcp', label: 'Fake: Forecast' })
    const reply = await t.ask({ type: 'toolFrame.get', chatId: t.chatId, frame: done.frame!.id })
    expect(reply).toMatchObject({
      type: 'toolFrame',
      page: {
        label: 'Fake: Forecast',
        input: { city: 'Oslo' },
        result: { structuredContent: { city: 'Oslo', high: 21 } },
        tool: { name: 'chart' },
        csp: { connectDomains: ['https://api.example.com'] },
        border: false,
      },
    })
    expect((reply as { page: { html: string } }).page.html).toContain('<h1>Forecast</h1>')
  })

  it('asks the user before a page’s tool call, unless the server allows it, and refuses tools the page may not call', async () => {
    const t = await kotharWithApp({ approval: 'reads' })
    await t.call('call-1', 'fake__chart', { city: 'Oslo' })
    const frame = (t.completed('call-1') as { frame: { id: string } }).frame.id
    const request = (method: string, params: unknown, approved = false) =>
      t.ask({ type: 'toolFrame.request', chatId: t.chatId, frame, requestId: `r${Math.random()}`, method, params, approved })
    expect(await request('tools/call', { name: 'refresh', arguments: {} })).toMatchObject({ ask: 'Run refresh on Fake' })
    expect(await request('tools/call', { name: 'refresh', arguments: {} }, true)).toMatchObject({ result: { structuredContent: { high: 22 } } })
    expect(await request('resources/read', { uri: 'ui://fake/chart' })).toMatchObject({ result: { contents: [{ uri: 'ui://fake/chart' }] } })
    expect(await request('sampling/createMessage', {})).toMatchObject({ error: "Kothar doesn't answer sampling/createMessage" })
    t.mcp.state().store!.put({ ...t.mcp.state().store!.server('fake')!, approval: 'all' })
    expect(await request('tools/call', { name: 'echo', arguments: { text: 'hi' } })).toMatchObject({ result: { content: [{ text: 'hi' }] } })
  })

  it('shows no page when the server’s apps are off, and the call works as plain text', async () => {
    const t = await kotharWithApp({ apps: false, approval: 'reads' })
    const result = await t.call('call-1', 'fake__chart', { city: 'Oslo' })
    expect(result.content).toEqual([{ type: 'text', text: 'Sunny in Oslo' }])
    expect((t.completed('call-1') as { frame?: unknown }).frame).toBeUndefined()
  })

  it('refuses a page id that isn’t one', async () => {
    const t = await kotharWithApp({ approval: 'reads' })
    expect(await t.ask({ type: 'toolFrame.get', chatId: t.chatId, frame: '../../settings' })).toMatchObject({ error: 'No such page' })
  })
})
