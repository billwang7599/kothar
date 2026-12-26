import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ActivityEvent, Extension, ExtensionHost } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { inputSummary, readableInput } from './activity-steps.ts'
import { createFakeAdapter, type FakeStep } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import type { Adapter, SessionOptions } from './shared.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

// A turn held open on the engine's permission request, so the session's Kothar MCP server is there to call.
const waiting: FakeStep[] = [
  { type: 'tool.started', toolId: 't1', name: 'Bash', kind: 'shell', summary: 'touch x', input: { command: 'touch x' } },
  { type: 'permission', toolId: 't1', name: 'Bash', kind: 'shell', summary: 'touch x', input: { command: 'touch x' }, output: 'created' },
  { type: 'text.completed', text: 'Done' },
]

const SCRIPT = `(() => {\n${'  document.title\n'.repeat(1200)}})()`

// `pages` offers browse-like tools; `reader` offers read_page, which calls them through host.callTool, as Link Reader
// reads a page through Browser. `inspector` keeps the Activity.
async function start() {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-activity-steps-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  const events: ActivityEvent[] = []
  const signals: (AbortSignal | undefined)[] = []
  let readerHost: ExtensionHost | undefined
  const pages: Extension = {
    id: 'pages',
    name: 'Pages',
    description: '',
    enabledByDefault: true,
    tools: [
      { name: 'page_open', description: 'Opens', inputSchema: { type: 'object' }, offered: () => true, run: (input) => `opened ${input.url}` },
      { name: 'page_eval', description: 'Runs', inputSchema: { type: 'object' }, offered: () => true, run: (_input, { signal }) => (signals.push(signal), { title: 'Bike' }) },
      {
        name: 'page_close',
        description: 'Closes',
        inputSchema: { type: 'object' },
        offered: () => true,
        run: () => {
          throw new Error('tab already closed')
        },
      },
    ],
  }
  const reader: Extension = {
    id: 'reader',
    name: 'Reader',
    description: '',
    enabledByDefault: true,
    onChatCreated: (_chat, context) => void (readerHost = context.host),
    tools: [
      {
        name: 'read_page',
        description: 'Reads a page',
        inputSchema: { type: 'object', properties: { url: { type: 'string' } } },
        offered: () => true,
        async run(input, { caller, host }) {
          await host.callTool(caller.id, 'page_open', { url: input.url })
          await host.callTool(caller.id, 'page_eval', { script: SCRIPT })
          await host.callTool(caller.id, 'page_close', {}).catch(() => {})
          if (input.url === 'https://bad.example') throw new Error('sign in to bad.example')
          return 'Bike, $120'
        },
      },
    ],
  }
  const inspector: Extension = { id: 'inspector', name: 'Inspector', description: '', enabledByDefault: true, onActivity: (event) => void events.push(event) }
  const sessions: SessionOptions[] = []
  const fake = createFakeAdapter(waiting, 0)
  const adapter: Adapter = {
    ...fake,
    kotharMcp: true,
    start(machine, options, emit) {
      sessions.push(options)
      return fake.start(machine, options, emit)
    },
  }
  const core = openCore({ garage, adapters: [adapter], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [pages, reader, inspector] })
  cleanups.push(() => core.close(true))
  const http = createServer()
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise<void>((resolve) => (http.close(() => resolve()), http.closeAllConnections())))
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`
  const handler = core.serveMcp(url)
  http.on('request', (request, response) => void handler(request, response))
  core.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true }, () => {})
  core.handle({ type: 'workFolder.set', path: join(garage, 'work') }, () => {})
  core.handle({ type: 'chat.create', name: 'Space' }, () => {})
  const id = core.chats()[0]!.id
  const chat = () => core.chats().find((c) => c.id === id)!
  core.handle({ type: 'chat.send', chatId: id, text: 'go' }, () => {})
  await until(() => chat().entries.some((e) => e.type === 'permission.requested'))
  let rpcId = 0
  const call = async (name: string, args: unknown) => {
    const token = sessions.at(-1)?.kotharMcp?.token
    if (!token) throw new Error('the session got no Kothar MCP server')
    const response = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } }),
    })
    return (await response.json()).result as { isError?: boolean }
  }
  const tools = () => events.filter((event) => event.kind === 'tool')
  return { id, call, tools, signals, readerHost: () => readerHost! }
}

describe('Activity for tools an extension calls', () => {
  it('folds what one agent call runs into one step, titled with what was asked and how many steps it took', async () => {
    const t = await start()
    await t.call('read_page', { url: 'https://shop.example/bike' })
    expect(t.tools()).toHaveLength(1)
    const [event] = t.tools()
    expect(event).toMatchObject({
      by: { extension: 'reader', name: 'Reader' },
      title: 'read_page · url: https://shop.example/bike · 3 Pages steps, 1 failed',
      detail: 'Step 3, page_close, failed: tab already closed',
      result: 'Bike, $120',
    })
    expect(event!.error).toBeUndefined()
    expect(event!.sections!.map((s) => s.label)).toEqual([
      '1. page_open · url: https://shop.example/bike',
      `2. page_eval · script (${SCRIPT.length.toLocaleString('en-US')} characters)`,
      '3. page_close · no input · failed',
    ])
    // The whole script is there once the step is opened, with its own line breaks.
    expect(event!.sections![1]!.text).toContain(SCRIPT)
    expect(event!.sections![1]!.text).toContain('Result:\n{"title":"Bike"}')
  })

  it('shows the agent call’s own failure on the step', async () => {
    const t = await start()
    expect((await t.call('read_page', { url: 'https://bad.example' })).isError).toBe(true)
    expect(t.tools()).toHaveLength(1)
    expect(t.tools()[0]).toMatchObject({ error: 'sign in to bad.example' })
  })

  it('passes the agent call’s stop signal to the tools it runs on the way, and none to a call outside one', async () => {
    const t = await start()
    await t.call('read_page', { url: 'https://shop.example/bike' })
    await t.readerHost().callTool(t.id, 'page_eval', {})
    expect(t.signals).toEqual([expect.any(AbortSignal), undefined])
  })

  it('lists a call made outside any agent call on its own, its input readable and its label short', async () => {
    const t = await start()
    await t.readerHost().callTool(t.id, 'page_eval', { script: SCRIPT })
    expect(t.tools()).toHaveLength(1)
    const [event] = t.tools()
    expect(event!.title).toBe(`Called Pages’s tool page_eval · script (${SCRIPT.length.toLocaleString('en-US')} characters)`)
    expect(event!.sections![0]!.text).toBe(`script (${SCRIPT.length.toLocaleString('en-US')} characters):\n${SCRIPT}`)
  })
})

describe('inputs in Activity', () => {
  it('summarises short fields and gives long ones as their size', () => {
    expect(inputSummary({ url: 'https://a.example', script: 'x'.repeat(500) })).toBe('url: https://a.example, script (500 characters)')
    expect(inputSummary({ text: 'y'.repeat(200).slice(0, 100) }, 20)).toBe('text: yyyyyyyyyyyyy…')
    expect(inputSummary({})).toBe('')
  })

  it('reads short fields first, then long ones whole with their own line breaks', () => {
    expect(readableInput({ code: 'a\nb', tab: 2, opts: { wait: true } })).toBe('tab: 2\nopts: {"wait":true}\n\ncode (3 characters):\na\nb')
    expect(readableInput({})).toBe('(no input)')
  })
})
