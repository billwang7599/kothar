import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ExtensionHost, ExtensionTool, ExtensionValues } from '@kothar/extension-api'
import { openKotharMcp } from './kothar-mcp.ts'
import type { ModelPick } from './models.ts'
import type { ChatEntry, ChatState, NewChat } from './shared.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const at = '2026-11-07T00:00:00.000Z'

function chat(id: string, change: Partial<ChatState> = {}): ChatState {
  return {
    id,
    name: `Chat ${id}`,
    folders: [],
    files: [],
    engine: 'fake',
    archived: false,
    createdAt: at,
    status: 'idle',
    entries: [],
    draft: '',
    queue: [],
    ...change,
  }
}

const said = (...texts: string[]): ChatEntry[] =>
  texts.map((text, i) => (i % 2 ? { at, type: 'text.completed', text } : { at, type: 'user.message', text }))

async function start(workers = { enabled: false, limit: 4 }) {
  const dir = mkdtempSync(join(tmpdir(), 'kothar-mcp-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const chats: ChatState[] = [
    chat('main', { entries: said('hello', 'hi there') }),
    chat('aaaa0001', { folders: ['/tmp/app'], entries: said('build it', 'on it', 'and test it', 'done') }),
    chat('bbbb0001'),
    chat('cccc0001'),
  ]
  const calls: unknown[][] = []
  const created = (spec: NewChat & { parentId?: string; worker?: boolean }) => {
    calls.push(['createChat', spec])
    const made = chat('dddd0001', { parentId: spec.parentId, ...(spec.worker && { worker: true }) })
    chats.push(made)
    return made
  }
  const extensionTools: { tool: ExtensionTool; values: ExtensionValues }[] = []
  // The roles extensions on for a chat declare, as core.ts passes them.
  const roles = [
    { id: 'planning', label: 'Planning' },
    { id: 'searching', label: 'Searching', description: 'Research subagents.' },
  ]
  // Settings → Subagents' Agents pick models: off (undefined) until a test turns it on with the models it lists.
  const picks: { on?: ModelPick[] } = {}
  const host = {
    createChat: ({ name, folders, files, engine }) => created({ name: name ?? "", folders, files, engine }),
    send: (chatId, text) => void calls.push(['send', chatId, text]),
  } as Partial<ExtensionHost> as ExtensionHost
  const mcp = openKotharMcp({
    chats: () => chats,
    chat: (chatId) => chats.find((c) => c.id === chatId),
    seesAll: (chatId) => chatId === 'main',
    extensionTools: () => extensionTools.map((entry) => ({ ...entry, host })),
    startChild(parentId, spec, task) {
      const made = created({ parentId, ...spec, worker: true })
      calls.push(['send', made.id, task])
      return made
    },
    roles: () => roles,
    subagentModels: () => picks.on,
    workers: () => workers,
    deliver(chatId, text) {
      calls.push(['deliver', chatId, text])
      const status = chats.find((c) => c.id === chatId)!.status
      return status === 'idle' ? 'sent' : status === 'running' ? 'steered' : 'queued'
    },
    message(fromId, toId, text) {
      calls.push(['message', fromId, toId, text])
      return chats.find((c) => c.id === toId)!.status === 'idle' ? 'sent' : 'queued'
    },
    mayMessage: async () => undefined,
    async reviewWorker(chatId, workerId, action) {
      calls.push(['reviewWorker', chatId, workerId, action])
      return `Merged subagent "${workerId}"`
    },
    ask: async () => undefined,
    asksItself: () => true,
    async forget(chatId, ids) {
      calls.push(['forget', chatId, ids])
      return 'Forgot 1 message.'
    },
    stop(chatId) {
      calls.push(['stop', chatId])
      chats.find((c) => c.id === chatId)!.status = 'stopping'
    },
  })
  const http = createServer((request, response) => void mcp.handle(request, response))
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise<void>((resolve) => http.close(() => resolve())))
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`

  let id = 0
  const rpc = async (token: string, method: string, params: unknown = {}) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
    })
    return { status: response.status, body: response.status === 200 ? await response.json() : undefined }
  }
  const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
    const { body } = await rpc(token, 'tools/call', { name, arguments: args })
    if (body.error) return { isError: true, text: String(body.error.message) }
    const result = body.result
    const text = result.content.map((c: { text: string }) => c.text).join('\n')
    return { isError: result.isError === true, text }
  }
  const json = async (token: string, name: string, args: Record<string, unknown> = {}) => {
    const result = await tool(token, name, args)
    expect(result).toMatchObject({ isError: false })
    return JSON.parse(result.text)
  }
  const grant = (chatId: string) => {
    const token = mcp.grant(chatId)
    if (!token) throw new Error(`no token for ${chatId}`)
    return token
  }
  const names = async (chatId: string) =>
    (await rpc(grant(chatId), 'tools/list')).body.result.tools.map((t: { name: string }) => t.name).sort()
  return { mcp, url, chats, calls, extensionTools, rpc, tool, json, grant, names, workers, roles, picks }
}

describe('Kothar MCP server', () => {
  it('turns away requests without a live token', async () => {
    const { mcp, rpc, grant } = await start()
    expect((await rpc('', 'tools/list')).status).toBe(401)
    expect((await rpc('made-up', 'tools/list')).status).toBe(401)
    const token = grant('main')
    expect((await rpc(token, 'tools/list')).status).toBe(200)
    mcp.revoke(token)
    expect((await rpc(token, 'tools/list')).status).toBe(401)
  })

  it('gives every chat a token, for forget at least, and none to a chat that is gone', async () => {
    const { mcp, names } = await start()
    expect(await names('bbbb0001')).toEqual(['forget'])
    expect(mcp.grant('cccc0001')).toBeDefined()
    expect(mcp.grant('nope')).toBeUndefined()
  })

  it('forgets in the caller\'s own chat only, passing the ids it was given', async () => {
    const { grant, calls, tool } = await start()
    const result = await tool(grant('bbbb0001'), 'forget', { ids: [3, '10+4'], reason: 'the user asked' })
    expect(result).toEqual({ isError: false, text: 'Forgot 1 message.' })
    expect(calls).toEqual([['forget', 'bbbb0001', [3, '10+4']]])
  })

  it('offers the chat tools to a chat that sees every chat', async () => {
    const { names } = await start()
    expect(await names('main')).toEqual(['forget', 'list_chats', 'read_chat', 'send_message', 'stop_chat'])
  })

  it('lists every other chat to a chat that sees every chat', async () => {
    const { json, grant } = await start()
    const listed = await json(grant('main'), 'list_chats')
    expect(listed.map((c: { id: string }) => c.id)).toEqual(['aaaa0001', 'bbbb0001', 'cccc0001'])
    expect(listed[0]).toEqual({
      id: 'aaaa0001',
      name: 'Chat aaaa0001',
      folders: ['/tmp/app'],
      status: 'idle',
      engine: 'fake',
      archived: false,
    })
  })

  it('reads a chat as messages only, with tool calls only when asked for', async () => {
    const { chats, tool, grant } = await start()
    const entries: ChatEntry[] = [
      { at, type: 'user.message', text: 'List the files' },
      { at, type: 'turn.started' },
      { at, type: 'tool.started', toolId: 't1', name: 'Bash', kind: 'shell', summary: 'ls -la', input: {} },
      { at, type: 'tool.completed', toolId: 't1', output: 'a\nb', isError: false },
      { at, type: 'text.completed', text: 'Two files.' },
      { at, type: 'turn.completed', error: 'Interrupted' },
    ]
    chats.find((c) => c.id === 'cccc0001')!.entries = entries
    const token = grant('main')
    expect(await tool(token, 'read_chat', { chatId: 'cccc0001' })).toEqual({
      isError: false,
      text: 'User: List the files\n\nAssistant: Two files.\n\n[Turn ended early: Interrupted]',
    })
    expect((await tool(token, 'read_chat', { chatId: 'cccc0001', last: 2 })).text).toBe(
      'Assistant: Two files.\n\n[Turn ended early: Interrupted]',
    )
    // Messages only, as memory gives them; tool calls come only when asked for, as zoom's tools does.
    expect((await tool(token, 'read_chat', { chatId: 'cccc0001', tools: true })).text).toBe(
      'User: List the files\n\nTool Bash: ls -la\n\nAssistant: Two files.\n\n[Turn ended early: Interrupted]',
    )
  })

  it("reads a subagent's report as a subagent's, never a worker's", async () => {
    const { chats, tool, grant } = await start()
    chats.find((c) => c.id === 'cccc0001')!.entries = [
      { at, type: 'worker.report', chatId: 'dddd0001', name: 'Sub', text: 'Done' },
      { at, type: 'worker.report', chatId: 'dddd0002', name: 'Notes', text: '', from: 'notes' },
    ] as ChatEntry[]
    expect((await tool(grant('main'), 'read_chat', { chatId: 'cccc0001' })).text).toBe(
      'Subagent "Sub" reported: Done\n\nExtension report "Notes" reported: (No reply)',
    )
  })

  it('refuses to read or message a chat the caller cannot reach', async () => {
    const { calls, tool, grant } = await start({ enabled: true, limit: 4 })
    const token = grant('aaaa0001')
    for (const chatId of ['main', 'aaaa0001', 'bbbb0001', 'nope']) {
      const refused = { isError: true, text: `No chat "${chatId}" this chat can reach` }
      expect(await tool(token, 'read_chat', { chatId })).toEqual(refused)
      expect((await tool(token, 'send_message', { chatId, text: 'hi' })).isError).toBe(true)
      expect(await tool(token, 'stop_chat', { chatId })).toEqual(refused)
    }
    expect(await tool(grant('main'), 'read_chat', { chatId: 'main' })).toMatchObject({ isError: true })
    expect(calls).toEqual([])
  })

  it("sends Home's message to a space as its own, and one to its subagent as the composer would, steered or queued", async () => {
    const { chats, calls, tool, grant } = await start()
    const token = grant('main')
    const send = async (chatId: string, text: string) => JSON.parse((await tool(token, 'send_message', { chatId, text })).text)
    expect(await send('cccc0001', 'Go on')).toEqual({ delivered: 'sent', replyComesBack: true })
    chats.find((c) => c.id === 'aaaa0001')!.status = 'running'
    expect(await send('aaaa0001', 'Hi')).toEqual({ delivered: 'queued', replyComesBack: true })
    chats.push(chat('eeee0001', { parentId: 'main', worker: true, status: 'running' }))
    expect(await send('eeee0001', 'Look here')).toEqual({ delivered: 'steered' })
    chats.at(-1)!.status = 'waiting'
    expect(await send('eeee0001', 'And here')).toEqual({ delivered: 'queued' })
    expect(calls).toEqual([
      ['message', 'main', 'cccc0001', 'Go on'],
      ['message', 'main', 'aaaa0001', 'Hi'],
      ['deliver', 'eeee0001', 'Look here'],
      ['deliver', 'eeee0001', 'And here'],
    ])
  })

  it('stops a chat it can reach, and says so when it is already idle or stopping', async () => {
    const { chats, calls, tool, grant } = await start()
    const token = grant('main')
    expect(await tool(token, 'stop_chat', { chatId: 'cccc0001' })).toEqual({
      isError: false,
      text: 'Chat "cccc0001" is already idle',
    })
    chats.find((c) => c.id === 'aaaa0001')!.status = 'running'
    expect(await tool(token, 'stop_chat', { chatId: 'aaaa0001' })).toEqual({
      isError: false,
      text: 'Stopping chat "aaaa0001"',
    })
    expect((await tool(token, 'stop_chat', { chatId: 'aaaa0001' })).text).toBe('Chat "aaaa0001" is already stopping')
    expect(await tool(token, 'stop_chat', { chatId: 'main' })).toMatchObject({ isError: true })
    expect(calls).toEqual([['stop', 'aaaa0001']])
  })

  describe('extension tools', () => {
    const make: ExtensionTool = {
      name: 'make',
      description: 'Make a chat',
      inputSchema: { type: 'object', properties: { name: { type: 'string', minLength: 1 } }, required: ['name'] },
      offered: (caller) => caller.id !== 'bbbb0001',
      async run(input, { caller, values, host }) {
        if (input.name === 'fail') throw new Error('No such luck')
        const made = host.createChat({ name: String(input.name), folders: ['/tmp/x'] })
        host.send(made.id, 'Go')
        return { caller: caller.id, worker: caller.worker ?? false, values, chatId: made.id }
      },
    }

    it('offers an extension tool to the callers it picks, with a token for a chat that has nothing else', async () => {
      const { extensionTools, names, mcp } = await start()
      extensionTools.push({ tool: make, values: { size: 2 } })
      expect(await names('main')).toContain('make')
      expect(await names('aaaa0001')).toEqual(['forget', 'make'])
      expect(await names('bbbb0001')).toEqual(['forget'])
      extensionTools.splice(0)
      expect(mcp.grant('aaaa0001')).toBeDefined()
    })

    it('runs it with the caller, its values and a host that makes top-level chats and starts them', async () => {
      const { extensionTools, calls, json, grant } = await start()
      extensionTools.push({ tool: make, values: { size: 2 } })
      expect(await json(grant('aaaa0001'), 'make', { name: 'Docs' })).toEqual({
        caller: 'aaaa0001',
        worker: false,
        values: { size: 2 },
        chatId: 'dddd0001',
      })
      expect(calls).toEqual([
        ['createChat', { name: 'Docs', folders: ['/tmp/x'] }],
        ['send', 'dddd0001', 'Go'],
      ])
    })

    describe('told when nobody waits for its answer', () => {
      // A tool that runs until it's stopped, and gives back why.
      const waits = async () => {
        const t = await start()
        const started: AbortSignal[] = []
        const why: string[] = []
        const wait: ExtensionTool = {
          name: 'wait',
          description: 'Waits',
          inputSchema: { type: 'object' },
          offered: () => true,
          run: (_input, { signal }) =>
            new Promise((resolve) => {
              const stop = () => (why.push(String(signal!.reason)), resolve('stopped'))
              if (signal!.aborted) stop()
              else signal!.addEventListener('abort', stop, { once: true })
              started.push(signal!)
            }),
        }
        t.extensionTools.push({ tool: wait, values: {} })
        const token = t.grant('aaaa0001')
        const post = (message: object, signal?: AbortSignal) =>
          fetch(t.url, {
            method: 'POST',
            headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
            body: JSON.stringify({ jsonrpc: '2.0', ...message }),
            ...(signal && { signal }),
          })
        const call = (id: number, signal?: AbortSignal) => post({ id, method: 'tools/call', params: { name: 'wait', arguments: {} } }, signal)
        return { ...t, token, started, why, post, call }
      }

      it('when the engine hangs up', async () => {
        const t = await waits()
        const engine = new AbortController()
        const call = t.call(1, engine.signal).catch(() => 'hung up')
        await until(() => t.started.length === 1)
        engine.abort()
        await call
        await until(() => t.why.length === 1)
        expect(t.why).toEqual(['AbortError: The engine stopped waiting for this call'])
      })

      it('when the engine cancels it, and not the call beside it', async () => {
        const t = await waits()
        const calls = [t.call(1), t.call(2)]
        await until(() => t.started.length === 2)
        await t.post({ method: 'notifications/cancelled', params: { requestId: 2 } })
        await calls[1]
        expect(t.why).toEqual(['AbortError: The engine stopped waiting for this call'])
        t.mcp.revoke(t.token)
        await calls[0]
        expect(t.why[1]).toBe('AbortError: The turn was stopped')
      })

      it('when its chat is stopped, and so is a call the engine makes after that', async () => {
        const t = await waits()
        const call = t.call(1)
        await until(() => t.started.length === 1)
        t.mcp.stopCalls('bbbb0001')
        expect(t.why).toEqual([])
        t.mcp.stopCalls('aaaa0001')
        expect(t.why).toEqual(['AbortError: The turn was stopped'])
        await call
        await t.call(2)
        expect(t.started[1]!.aborted).toBe(true)
      })
    })

    it('answers a thrown error or input its schema rules out as a tool error', async () => {
      const { extensionTools, calls, tool, grant } = await start()
      extensionTools.push({ tool: make, values: {} })
      expect(await tool(grant('main'), 'make', { name: 'fail' })).toEqual({ isError: true, text: 'No such luck' })
      expect((await tool(grant('main'), 'make', { name: '' })).isError).toBe(true)
      expect((await tool(grant('main'), 'make', {})).isError).toBe(true)
      expect(calls).toEqual([])
    })
  })

  describe('relayed tools (result: mcp)', () => {
    const picture: ExtensionTool = {
      name: 'github__get_avatar',
      description: 'Relayed',
      inputSchema: { type: 'object', properties: { user: { type: 'string' } }, additionalProperties: false },
      offered: () => true,
      result: 'mcp',
      run: async (input) =>
        input.user === 'bad'
          ? { content: [{ type: 'text', text: 'Not found' }], isError: true }
          : { content: [{ type: 'text', text: 'here' }, { type: 'image', data: 'AAAA', mimeType: 'image/png' }] },
    }

    it('passes content blocks through as they are, errors too', async () => {
      const { extensionTools, rpc, grant } = await start()
      extensionTools.push({ tool: picture, values: {} })
      const ok = (await rpc(grant('main'), 'tools/call', { name: picture.name, arguments: { user: 'a' } })).body.result
      expect(ok.content).toEqual([
        { type: 'text', text: 'here' },
        { type: 'image', data: 'AAAA', mimeType: 'image/png' },
      ])
      const bad = (await rpc(grant('main'), 'tools/call', { name: picture.name, arguments: { user: 'bad' } })).body.result
      expect(bad).toMatchObject({ isError: true, content: [{ type: 'text', text: 'Not found' }] })
    })

    it('sends anything else as text, and leaves out a tool whose name is taken', async () => {
      const { extensionTools, rpc, grant, names } = await start()
      extensionTools.push({ tool: { ...picture, run: () => ({ odd: true }) }, values: {} })
      extensionTools.push({ tool: { ...picture, description: 'Twin' }, values: {} })
      extensionTools.push({ tool: { ...picture, name: 'list_chats' }, values: {} })
      expect((await names('aaaa0001')).filter((name: string) => name === picture.name)).toHaveLength(1)
      const odd = (await rpc(grant('main'), 'tools/call', { name: picture.name, arguments: {} })).body.result
      expect(odd.content).toEqual([{ type: 'text', text: '{"odd":true}' }])
    })
  })

  describe('workers', () => {
    const on = (limit = 4) => start({ enabled: true, limit })

    it('offers spawn_subagent to every chat but a subagent, only while the extension is on', async () => {
      const off = await start()
      expect(await off.names('main')).not.toContain('spawn_subagent')
      expect(await off.names('bbbb0001')).toEqual(['forget'])

      const { names, chats } = await on()
      expect(await names('main')).toContain('spawn_subagent')
      // Never the old names spawn_worker and review_worker: they're answered, not listed.
      const tools = ['forget', 'list_chats', 'read_chat', 'review_subagent', 'send_message', 'spawn_subagent', 'stop_chat']
      expect(await names('aaaa0001')).toEqual(tools)
      expect(await names('bbbb0001')).toEqual(tools)
      chats.push(chat('eeee0001', { parentId: 'bbbb0001', worker: true }))
      expect(await names('eeee0001')).toEqual(['forget'])
    })

    it("passes review_subagent to the core, which asks the user", async () => {
      const { calls, tool, grant } = await on()
      const token = grant('aaaa0001')
      expect(await tool(token, 'review_subagent', { workerId: 'w1', action: 'merge' })).toEqual({ isError: false, text: 'Merged subagent "w1"' })
      expect(calls).toEqual([['reviewWorker', 'aaaa0001', 'w1', 'merge']])
    })

    it('still answers to the old name review_worker, the same tool, never listed', async () => {
      const { calls, tool, rpc, grant, mcp } = await on()
      const token = grant('aaaa0001')
      expect(await tool(token, 'review_worker', { workerId: 'w1', action: 'keep' })).toEqual({ isError: false, text: 'Merged subagent "w1"' })
      expect(calls).toEqual([['reviewWorker', 'aaaa0001', 'w1', 'keep']])
      const listed = (await rpc(token, 'tools/list')).body.result.tools.map((t: { name: string }) => t.name)
      expect(listed).toContain('review_subagent')
      expect(listed).not.toContain('review_worker')
      expect(mcp.toolsFor('aaaa0001').map((t) => t.name)).toContain('review_subagent')
      expect(mcp.toolsFor('aaaa0001').map((t) => t.name)).not.toContain('review_worker')
    })

    it('refuses to spawn once the extension is turned off mid-session', async () => {
      const { calls, tool, grant, workers } = await on()
      const token = grant('aaaa0001')
      workers.enabled = false
      expect((await tool(token, 'spawn_subagent', { task: 'Go' })).isError).toBe(true)
      expect(calls).toEqual([])
    })

    it('still answers to the old name spawn_worker, the same tool, never listed', async () => {
      const { calls, json, rpc, grant, mcp } = await on()
      expect(await json(grant('aaaa0001'), 'spawn_worker', { task: 'Read the tests' })).toEqual({ chatId: 'dddd0001' })
      expect(calls).toEqual([
        ['createChat', { parentId: 'aaaa0001', name: 'Read the tests', worker: true }],
        ['send', 'dddd0001', 'Read the tests'],
      ])
      const listed = (await rpc(grant('aaaa0001'), 'tools/list')).body.result.tools.map((t: { name: string }) => t.name)
      expect(listed).toContain('spawn_subagent')
      expect(listed).not.toContain('spawn_worker')
      expect(mcp.toolsFor('aaaa0001').map((t) => t.name)).toContain('spawn_subagent')
      expect(mcp.toolsFor('aaaa0001').map((t) => t.name)).not.toContain('spawn_worker')
    })

    it("refuses the old name spawn_worker where spawn_subagent isn't offered, as it refuses spawn_subagent", async () => {
      const { calls, tool, grant, chats } = await on()
      chats.push(chat('eeee0001', { parentId: 'bbbb0001', worker: true }))
      expect((await tool(grant('eeee0001'), 'spawn_worker', { task: 'Go' })).isError).toBe(true)
      expect(calls).toEqual([])
    })

    it("spawns a subagent named after its task on its role's models, never an engine it names, and starts it", async () => {
      const { calls, json, tool, grant } = await on()
      expect(await json(grant('aaaa0001'), 'spawn_subagent', { task: 'Read the tests' })).toEqual({
        chatId: 'dddd0001',
      })
      const search = { task: 'Search', engine: 'pi', role: 'searching' }
      expect(await json(grant('main'), 'spawn_subagent', search)).toEqual({ chatId: 'dddd0001' })
      // A long task with no name of its own is cut after its last whole word that fits, never mid-word.
      const long = 'Lint   every file\nin the packages folder, then fix whatever the linter says about unused imports'
      expect(await json(grant('bbbb0001'), 'spawn_subagent', { task: long })).toEqual({ chatId: 'dddd0001' })
      const name = 'Lint every file in the packages folder, then fix…'
      const worker = { worker: true }
      expect(calls).toEqual([
        ['createChat', { parentId: 'aaaa0001', name: 'Read the tests', ...worker }],
        ['send', 'dddd0001', 'Read the tests'],
        ['createChat', { parentId: 'main', name: 'Search', worker: true, role: 'searching' }],
        ['send', 'dddd0001', 'Search'],
        ['createChat', { parentId: 'bbbb0001', name, ...worker }],
        ['send', 'dddd0001', long],
      ])
      expect((await tool(grant('main'), 'spawn_subagent', { task: 'Go', role: 'chat' })).isError).toBe(true)
      expect(calls).toHaveLength(6)
    })

    it("offers the roles extensions on for the chat declare, and no role when none do", async () => {
      const { calls, rpc, tool, grant, roles, mcp } = await on()
      const spawnSchema = async (chatId: string) =>
        (await rpc(grant(chatId), 'tools/list')).body.result.tools.find((t: { name: string }) => t.name === 'spawn_subagent').inputSchema
      const offered = await spawnSchema('aaaa0001')
      expect(offered.properties.role.enum).toEqual(['planning', 'searching'])
      expect(offered.properties.role.description).toContain('searching: Searching (Research subagents.)')
      expect(mcp.toolsFor('aaaa0001').find((t) => t.name === 'spawn_subagent')?.schema).toMatchObject({
        properties: { role: { enum: ['planning', 'searching'] } },
      })
      roles.splice(0)
      expect((await spawnSchema('aaaa0001')).properties.role).toBeUndefined()
      // With none, a role it names anyway is dropped, as an engine it names is: the worker runs on Workers' models.
      expect((await tool(grant('aaaa0001'), 'spawn_subagent', { task: 'Go', role: 'planning' })).isError).toBe(false)
      expect(calls[0]).toEqual(['createChat', { parentId: 'aaaa0001', name: 'Go', worker: true }])
    })

    describe('Agents pick models', () => {
      const MODELS: ModelPick[] = [
        { engine: 'fake', engineName: 'Fake', model: 'fast', label: 'Fast' },
        { engine: 'fake', engineName: 'Fake', model: 'deep', label: 'Deep' },
        { engine: 'other', engineName: 'Other', model: 'fast', label: 'Fast' },
      ]
      const spawnSchema = async (t: Awaited<ReturnType<typeof start>>, chatId = 'aaaa0001') =>
        (await t.rpc(t.grant(chatId), 'tools/list')).body.result.tools.find((x: { name: string }) => x.name === 'spawn_subagent').inputSchema

      it('takes no model while the switch is off, and drops one sent anyway', async () => {
        const t = await start({ enabled: true, limit: 4 })
        const schema = await spawnSchema(t)
        expect(schema.properties.model).toBeUndefined()
        expect(schema.properties.engine).toBeUndefined()
        expect(Object.keys(schema.properties)).toEqual(['task', 'role', 'checkout'])
        expect(await t.json(t.grant('aaaa0001'), 'spawn_subagent', { task: 'Go', model: 'deep', role: 'planning' })).toEqual({ chatId: 'dddd0001' })
        expect(t.calls[0]).toEqual(['createChat', { parentId: 'aaaa0001', name: 'Go', worker: true, role: 'planning' }])
      })

      it('lists the models it may name while the switch is on', async () => {
        const t = await start({ enabled: true, limit: 4 })
        t.picks.on = MODELS
        const schema = await spawnSchema(t)
        expect(schema.properties.model.type).toBe('string')
        expect(schema.properties.model.description).toContain('fast (Fast, Fake); deep (Deep, Fake); fast (Fast, Other)')
        expect(schema.properties.model.description).toContain('wins over role')
        expect(schema.properties.engine.enum).toEqual(['fake', 'other'])
        expect(schema.required).toEqual(['task'])
        // No engine on and signed in lists models: nothing to name, so no model.
        t.picks.on = []
        expect((await spawnSchema(t)).properties.model).toBeUndefined()
      })

      it('runs on the model named, over a role, on its engine', async () => {
        const t = await start({ enabled: true, limit: 4 })
        t.picks.on = MODELS
        expect(await t.json(t.grant('aaaa0001'), 'spawn_subagent', { task: 'Go', model: 'deep', role: 'planning' })).toEqual({ chatId: 'dddd0001' })
        expect(await t.json(t.grant('aaaa0001'), 'spawn_subagent', { task: 'Again', model: 'fast', engine: 'other' })).toEqual({ chatId: 'dddd0001' })
        // None named: the role's models, as with the switch off.
        expect(await t.json(t.grant('aaaa0001'), 'spawn_subagent', { task: 'Plan', role: 'planning' })).toEqual({ chatId: 'dddd0001' })
        expect(t.calls.filter((c) => c[0] === 'createChat')).toEqual([
          ['createChat', { parentId: 'aaaa0001', name: 'Go', worker: true, engine: 'fake', model: 'deep' }],
          ['createChat', { parentId: 'aaaa0001', name: 'Again', worker: true, engine: 'other', model: 'fast' }],
          ['createChat', { parentId: 'aaaa0001', name: 'Plan', worker: true, role: 'planning' }],
        ])
      })

      it('refuses a model it can\'t run, or one on two engines with none named, naming the choices and starting nothing', async () => {
        const t = await start({ enabled: true, limit: 4 })
        t.picks.on = MODELS
        const token = t.grant('aaaa0001')
        const unknown = await t.tool(token, 'spawn_subagent', { task: 'Go', model: 'huge' })
        expect(unknown.isError).toBe(true)
        expect(unknown.text).toContain('Model "huge" isn\'t available. Pick one of: fast (Fast, Fake); deep (Deep, Fake); fast (Fast, Other).')
        const elsewhere = await t.tool(token, 'spawn_subagent', { task: 'Go', model: 'deep', engine: 'other' })
        expect(elsewhere.text).toContain('Model "deep" isn\'t available on engine "other"')
        const both = await t.tool(token, 'spawn_subagent', { task: 'Go', model: 'fast' })
        expect(both.text).toContain('Model "fast" is on more than one engine (fake, other): give engine too.')
        const bare = await t.tool(token, 'spawn_subagent', { task: 'Go', engine: 'fake' })
        expect(bare.text).toContain('Give a model with engine "fake"')
        expect(t.calls).toEqual([])
      })
    })

    it("passes no setup on at the spawn: a subagent uses its space's", async () => {
      const { calls, json, grant } = await on()
      expect(await json(grant('aaaa0001'), 'spawn_subagent', { task: 'Review', setup: 'Reviewer' })).toEqual({
        chatId: 'dddd0001',
      })
      expect(calls[0]).toEqual(['createChat', { parentId: 'aaaa0001', name: 'Review', worker: true }])
    })

    it('counts running, waiting and stopping subagents against the limit, never idle ones', async () => {
      const limit = 3
      const { chats, calls, tool, grant } = await on(limit)
      const under = (status: ChatState['status'], parentId = 'aaaa0001') => ({ parentId, worker: true, status })
      chats.push(
        chat('s1', under('running')),
        chat('s2', under('waiting')),
        chat('s3', under('stopping')),
        chat('s4', under('idle')),
        chat('s5', under('running', 'bbbb0001')),
      )
      expect(await tool(grant('aaaa0001'), 'spawn_subagent', { task: 'One more' })).toEqual({
        isError: true,
        text: expect.stringContaining(`This chat already has ${limit} subagents running (yours and any its extensions started); the limit is ${limit}.`),
      })
      expect(calls).toEqual([])
      chats.find((c) => c.id === 's3')!.status = 'idle'
      expect(await tool(grant('aaaa0001'), 'spawn_subagent', { task: 'One more' })).toMatchObject({ isError: false })
    })

    it('never limits when the limit is -1', async () => {
      const { chats, tool, grant } = await on(-1)
      for (let i = 0; i < 20; i++) chats.push(chat(`s${i}`, { parentId: 'main', worker: true, status: 'running' }))
      expect(await tool(grant('main'), 'spawn_subagent', { task: 'Go' })).toMatchObject({ isError: false })
    })

    it('shows a subagent only to its own parent', async () => {
      const { chats, json, tool, grant } = await on()
      chats.push(
        chat('s1', { parentId: 'aaaa0001', worker: true }),
        chat('s2', { parentId: 'bbbb0001', worker: true }),
        chat('s3', { parentId: 'main', worker: true }),
      )
      const ids = async (chatId: string) => (await json(grant(chatId), 'list_chats')).map((c: { id: string }) => c.id)
      expect(await ids('main')).toEqual(['aaaa0001', 'bbbb0001', 'cccc0001', 's3'])
      expect(await ids('aaaa0001')).toEqual(['s1'])
      expect(await ids('bbbb0001')).toEqual(['s2'])
      expect(await tool(grant('bbbb0001'), 'read_chat', { chatId: 'aaaa0001' })).toEqual({
        isError: true,
        text: 'No chat "aaaa0001" this chat can reach',
      })
      expect((await tool(grant('main'), 'send_message', { chatId: 's1', text: 'hi' })).isError).toBe(true)
      expect(await tool(grant('bbbb0001'), 'send_message', { chatId: 's2', text: 'hi' })).toMatchObject({
        isError: false,
      })
    })
  })
})
