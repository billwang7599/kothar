// The tool server looks its caller up for every message and every tool call. That must cost one chat's state, however
// many chats there are, and see only the chats the window shows.
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension } from '@kothar/extension-api'
import { afterEach, expect, it, vi } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import type { Adapter, SessionOptions } from './shared.ts'
import { until } from './test-wait.ts'

// Every build of a chat's state reads its usage once, so this lists the chats whose state was built.
const built = vi.hoisted(() => [] as string[])
vi.mock('./usage.ts', async (original) => {
  const usage = await original<typeof import('./usage.ts')>()
  const openUsage = ((deps: any) => {
    const opened = usage.openUsage<any>(deps)
    return { ...opened, usageOf: (chat: any) => (built.push(chat.info.id), opened.usageOf(chat)) }
  }) as typeof usage.openUsage
  return { ...usage, openUsage }
})

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

// A chat that sees every chat, as Home does, and one it can look for.
const watcher: Extension = {
  id: 'watcher',
  name: 'Watcher',
  description: 'Sees every chat.',
  enabledByDefault: true,
  chats: [{ id: 'watcher-chat', name: 'Watcher', instructions: 'You watch.', seesAll: true }],
}
const helper: Extension = {
  id: 'helper',
  name: 'Helper',
  description: 'A chat of its own.',
  enabledByDefault: true,
  chats: [{ id: 'helper-chat', name: 'Helper', instructions: 'You help.' }],
}

/** A core whose turns stay open, so a test can call Kothar's tools with a running session's token. */
async function start() {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-one-chat-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {} }))
  const sessions: SessionOptions[] = []
  const fake = createFakeAdapter([], 0, { kotharMcp: true })
  const adapter: Adapter = {
    ...fake,
    start(_machine, options, emit) {
      sessions.push(options)
      return { prompt: () => emit({ type: 'turn.started' }), interrupt: () => emit({ type: 'turn.completed' }), respond() {}, close() {} }
    },
  }
  const core = openCore({ garage, adapters: [adapter], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [watcher, helper] })
  cleanups.push(() => core.close(true))
  const http = createServer()
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise<void>((resolve) => (http.close(() => resolve()), http.closeAllConnections())))
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`
  const handler = core.serveMcp(url)
  http.on('request', (request, response) => void handler(request, response))
  const handle = (message: Parameters<typeof core.handle>[0]) => core.handle(message, () => {})
  handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  const space = (name: string) => {
    handle({ type: 'chat.create', name })
    return core.chats().find((c) => c.name === name)!.id
  }
  /** Starts a turn in the chat; resolves with its session's token. */
  const turn = async (chatId: string) => {
    const before = sessions.length
    handle({ type: 'chat.send', chatId, text: 'go' })
    await until(() => sessions.length > before)
    return sessions.at(-1)!.kotharMcp!.token
  }
  const rpc = async (token: string, method: string, params: unknown = {}) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    return (await response.json()).result
  }
  return { core, handle, space, turn, rpc }
}

it("a tool call builds the state of its own chat and the one it names, never the others'", async () => {
  const t = await start()
  const [caller, named, ...others] = ['Caller', 'Named', 'Third', 'Fourth', 'Fifth'].map(t.space)
  const token = await t.turn(caller!)

  built.length = 0
  await t.rpc(token, 'tools/list')
  expect(new Set(built)).toEqual(new Set([caller]))

  built.length = 0
  const read = await t.rpc(token, 'tools/call', { name: 'read_chat', arguments: { chatId: named } })
  expect(read.isError).not.toBe(true)
  expect(new Set(built)).toEqual(new Set([caller, named]))
  expect(built.filter((id) => others.includes(id))).toEqual([])

  // Listing them is what needs them all.
  built.length = 0
  await t.rpc(token, 'tools/call', { name: 'list_chats', arguments: {} })
  expect(built).toEqual(expect.arrayContaining(others))
})

it("starting a turn doesn't build the other chats' states", async () => {
  const t = await start()
  const [caller, ...others] = ['Caller', 'Second', 'Third'].map(t.space)
  built.length = 0
  await t.turn(caller!)
  expect(built).toContain(caller)
  expect(built.filter((id) => others.includes(id))).toEqual([])
})

it("a chat that isn't shown isn't found by its id", async () => {
  const t = await start()
  const reader = await t.turn('watcher-chat')
  const read = () => t.rpc(reader, 'tools/call', { name: 'read_chat', arguments: { chatId: 'helper-chat' } })
  expect((await read()).isError).not.toBe(true)
  // Its extension off, the chat stays on disk but isn't shown (core.ts shown).
  t.handle({ type: 'extension.setEnabled', extensionId: 'helper', enabled: false })
  expect(t.core.chats().some((c) => c.id === 'helper-chat')).toBe(false)
  expect(await read()).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('No chat "helper-chat"') }] })
})
