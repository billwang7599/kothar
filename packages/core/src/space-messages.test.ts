import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import type { Adapter, ChatEntry, EngineEvent, SessionOptions } from './shared.ts'
import { MAX_SPACE_HOPS, repliesOwed, turnHops } from './space-messages.ts'
import { until } from './test-wait.ts'

const waitUntil = (check: () => boolean) => until(check, { tries: 600 })

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

// One session per turn, held open until the test ends it with a reply, so the test can act as its agent meanwhile:
// call Kothar's tools with the session's token, as a real engine would.
type Held = { chatId: string; options: SessionOptions; prompt?: string; ended?: true; reply: (text: string) => void }

async function start(settings: object = {}) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-space-reach-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {}, ...settings }))
  const sessions: Held[] = []
  const live = new Map<string, Held>()
  const fake = createFakeAdapter([], 0, { kotharMcp: true })
  const adapter: Adapter = {
    ...fake,
    start(_machine, options, emit: (event: EngineEvent) => void) {
      // The session is the turn of the one chat that's running with no session open: turns here start one at a time.
      const starting = core.chats().filter((c) => c.status === 'running' && (!live.has(c.id) || live.get(c.id)!.ended === true))
      if (starting.length !== 1) throw new Error(`expected one chat starting a turn, not ${starting.length}`)
      const held: Held = {
        chatId: starting[0]!.id,
        options,
        reply(text) {
          held.ended = true
          emit({ type: 'text.completed', text })
          emit({ type: 'turn.completed' })
        },
      }
      sessions.push(held)
      live.set(held.chatId, held)
      return {
        prompt(text) {
          held.prompt = text
          emit({ type: 'turn.started' })
        },
        interrupt: () => {
          held.ended = true
          emit({ type: 'turn.completed', error: 'Interrupted' })
        },
        respond() {},
        close() {},
      }
    },
  }
  const core = openCore({ garage, adapters: [adapter], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [] })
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
  const chat = (id: string) => core.chats().find((c) => c.id === id)!
  // The session that runs the chat's current turn.
  const sessionOf = (id: string) => live.get(id)!
  const turns = (id: string) => sessions.filter((s) => s.chatId === id).length
  let rpcId = 0
  const rpc = async (id: string, method: string, params: unknown = {}) => {
    const token = sessionOf(id).options.kotharMcp!.token
    const response = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
    })
    return (await response.json()).result
  }
  // Calls a tool as the agent of chat id's running turn.
  const tool = async (id: string, name: string, args: object = {}) => {
    const result = await rpc(id, 'tools/call', { name, arguments: args })
    return { isError: result.isError === true, text: result.content.map((c: { text: string }) => c.text).join('\n') as string }
  }
  const tools = async (id: string) => (await rpc(id, 'tools/list')).tools as { name: string; description: string }[]
  // The user sends a message, and the turn it starts is running.
  const userSends = async (id: string, text: string) => {
    const before = turns(id)
    handle({ type: 'chat.send', chatId: id, text })
    await waitUntil(() => turns(id) > before && sessionOf(id).prompt !== undefined)
  }
  // The chat's running turn ends with this reply.
  const replies = async (id: string, text: string) => {
    const session = sessionOf(id)
    session.reply(text)
    await waitUntil(() => chat(id).status === 'idle' || sessionOf(id) !== session)
  }
  // A turn after the before-th started for the chat, with its prompt sent.
  const woken = (id: string, before: number) => waitUntil(() => turns(id) > before && sessionOf(id).prompt !== undefined)
  const reports = (id: string) => chat(id).entries.filter((e): e is Extract<ChatEntry, { type: 'worker.report' }> => e.type === 'worker.report')
  return { core, handle, space, chat, sessionOf, turns, woken, tool, tools, userSends, replies, reports }
}

describe('spaces that see each other', () => {
  it("a space lists, reads and searches the other spaces, and messages one: it shows as from that space and its reply comes back", async () => {
    const t = await start()
    const a = t.space('Storefront')
    const b = t.space('Payments')
    // Payments has something to find.
    await t.userSends(b, 'Which port does the webhook use?')
    await t.replies(b, 'The webhook listens on port 4318.')
    await waitUntil(() => t.chat(b).status === 'idle')

    await t.userSends(a, 'Ask Payments about its webhook')
    const listed = JSON.parse((await t.tool(a, 'list_chats')).text) as { id: string }[]
    expect(listed.map((c) => c.id)).toEqual([b])
    expect((await t.tool(a, 'read_chat', { chatId: b })).text).toContain('The webhook listens on port 4318.')
    const found = JSON.parse((await t.tool(a, 'search_chats', { query: 'port 4318' })).text)
    expect(found).toEqual([expect.objectContaining({ chatId: b, chat: 'Payments', kind: 'text' })])

    const paymentsTurns = t.turns(b)
    const sent = await t.tool(a, 'send_message', { chatId: b, text: 'What does the webhook need from us?' })
    expect(JSON.parse(sent.text)).toEqual({ delivered: 'sent', replyComesBack: true })
    await t.woken(b, paymentsTurns)
    // In Payments it's a message from Storefront, never the user's words.
    const incoming = t.reports(b).at(-1)!
    expect(incoming).toMatchObject({ chatId: a, name: 'Storefront', text: 'What does the webhook need from us?', space: { hops: 1 } })
    expect(t.chat(b).entries.some((e) => e.type === 'user.message' && e.text.includes('What does the webhook need'))).toBe(false)
    expect(t.sessionOf(b).prompt).toContain('Message from the space "Storefront"')
    expect(t.sessionOf(b).prompt).toContain('not the user')
    expect(t.sessionOf(b).prompt).not.toContain('New message from the user')

    // Payments answers; Storefront's own turn is still running, so the reply waits for it, then wakes it.
    const storefrontTurns = t.turns(a)
    await t.replies(b, 'A signing secret, in STRIPE_SECRET.')
    await waitUntil(() => t.chat(a).queue.length === 1)
    await t.replies(a, 'Asked Payments.')
    await t.woken(a, storefrontTurns)
    expect(t.reports(a).at(-1)).toMatchObject({ chatId: b, name: 'Payments', text: 'A signing secret, in STRIPE_SECRET.', space: { hops: 1, reply: true } })
    expect(t.sessionOf(a).prompt).toContain('Reply from the space "Payments"')
    // Its reply to the reply goes nowhere: a reply asked nothing.
    await t.replies(a, 'Payments needs a signing secret.')
    await waitUntil(() => t.chat(a).status === 'idle')
    expect(t.reports(b)).toHaveLength(1)
  })

  it("a space never stops another space, never reaches another space's subagents, and subagents reach no space", async () => {
    const t = await start()
    const a = t.space('Storefront')
    const b = t.space('Payments')
    await t.userSends(b, 'Start a subagent')
    const { chatId: worker } = JSON.parse((await t.tool(b, 'spawn_subagent', { task: 'Look around', checkout: 'shared' })).text)
    await t.woken(worker, 0)

    await t.userSends(a, 'Look at Payments')
    const stopped = await t.tool(a, 'stop_chat', { chatId: b })
    expect(stopped).toEqual({ isError: true, text: '"Payments" is another space: a space can\'t stop another space. Ask it with send_message instead.' })
    expect(t.chat(b).status).toBe('running')
    const listed = JSON.parse((await t.tool(a, 'list_chats')).text) as { id: string }[]
    expect(listed.map((c) => c.id)).toEqual([b])
    expect(await t.tool(a, 'read_chat', { chatId: worker })).toEqual({ isError: true, text: `No chat "${worker}" this chat can reach` })
    expect(await t.tool(a, 'send_message', { chatId: worker, text: 'hi' })).toEqual({ isError: true, text: `No chat "${worker}" this chat can reach` })
    expect(await t.tool(a, 'search_chats', { query: 'Look', chatId: worker })).toEqual({ isError: true, text: `No chat "${worker}" this chat can reach` })

    // The subagent gets no tool that reaches a space.
    const names = (await t.tools(worker)).map((tool) => tool.name)
    for (const name of ['list_chats', 'read_chat', 'search_chats', 'send_message', 'stop_chat']) expect(names).not.toContain(name)
  })

  it(`a chain of messages between spaces stops after ${MAX_SPACE_HOPS} hops, and the agent is told why in plain words`, async () => {
    const t = await start()
    const a = t.space('Storefront')
    const b = t.space('Payments')
    await t.userSends(a, 'Keep asking Payments')
    for (let hop = 1; hop <= MAX_SPACE_HOPS; hop++) {
      const turns = t.turns(a)
      const paymentsTurns = t.turns(b)
      expect(JSON.parse((await t.tool(a, 'send_message', { chatId: b, text: `Question ${hop}` })).text).delivered).toBe('sent')
      await t.woken(b, paymentsTurns)
      expect(t.reports(b).at(-1)!.space).toEqual({ hops: hop })
      await t.replies(b, `Answer ${hop}`)
      await waitUntil(() => t.chat(a).queue.length === 1)
      await t.replies(a, `Noted ${hop}`)
      // The reply wakes Storefront, carrying the hops of the message it answers.
      await t.woken(a, turns)
      expect(t.reports(a).at(-1)!.space).toEqual({ hops: hop, reply: true })
    }
    const refused = await t.tool(a, 'send_message', { chatId: b, text: 'One more' })
    expect(refused.isError).toBe(true)
    expect(refused.text).toBe(
      `Not sent to "Payments": this chain of messages between spaces has already gone ${MAX_SPACE_HOPS} hops, which is as ` +
        'far as Kothar lets spaces wake each other. Finish with what you have and tell the user; they can send it on.',
    )
    expect(t.reports(b)).toHaveLength(MAX_SPACE_HOPS)
    // The user starting fresh starts a new chain.
    await t.replies(a, 'Stopped asking.')
    await waitUntil(() => t.chat(a).status === 'idle')
    await t.userSends(a, 'Ask once more')
    const paymentsTurns = t.turns(b)
    expect(JSON.parse((await t.tool(a, 'send_message', { chatId: b, text: 'Fresh question' })).text).delivered).toBe('sent')
    await t.woken(b, paymentsTurns)
    expect(t.reports(b).at(-1)!.space).toEqual({ hops: 1 })
  })

  it('a message to a busy space waits for its turn to end, never steers in, and that turn replies', async () => {
    const t = await start()
    const a = t.space('Storefront')
    const b = t.space('Payments')
    await t.userSends(b, 'Work on refunds')
    await t.userSends(a, 'Ask Payments')
    expect(JSON.parse((await t.tool(a, 'send_message', { chatId: b, text: 'Done yet?' })).text).delivered).toBe('queued')
    expect(t.chat(b).queue).toHaveLength(1)
    // The user's turn ends: its reply isn't Storefront's to get.
    await t.replies(b, 'Refunds are in.')
    await waitUntil(() => t.sessionOf(b).prompt?.includes('Done yet?') === true)
    expect(t.chat(a).queue).toHaveLength(0)
    await t.replies(b, 'Yes, refunds shipped.')
    await waitUntil(() => t.chat(a).queue.length === 1)
    expect(t.chat(a).queue[0]).toMatchObject({ text: 'Yes, refunds shipped.', report: { chatId: b, space: { hops: 1, reply: true } } })
  })

  it("off, it's as before: a space reaches only its own subagents, with the same tools and words", async () => {
    const t = await start({ spacesSeeEachOther: false })
    expect(t.core.workFolder().spacesApart).toBe(true)
    const a = t.space('Storefront')
    const b = t.space('Payments')
    await t.userSends(a, 'Look at Payments')
    const offered = await t.tools(a)
    expect(offered.map((tool) => tool.name)).not.toContain('search_chats')
    expect(offered.find((tool) => tool.name === 'list_chats')!.description).toBe('List the chats this one can reach, with their status.')
    expect(offered.find((tool) => tool.name === 'send_message')!.description).not.toContain('space')
    expect(JSON.parse((await t.tool(a, 'list_chats')).text)).toEqual([])
    expect(await t.tool(a, 'send_message', { chatId: b, text: 'hi' })).toEqual({ isError: true, text: `No chat "${b}" this chat can reach` })
    expect(await t.tool(a, 'read_chat', { chatId: b })).toEqual({ isError: true, text: `No chat "${b}" this chat can reach` })
  })

  it('the switch is saved only when off, and a space not offered the reach tools before gets them only while it is on', async () => {
    const t = await start({ workers: { start: false } })
    const a = t.space('Storefront')
    await t.userSends(a, 'hi')
    expect((await t.tools(a)).map((tool) => tool.name)).toEqual(expect.arrayContaining(['list_chats', 'read_chat', 'search_chats', 'send_message', 'stop_chat']))
    await t.replies(a, 'hello')
    await waitUntil(() => t.chat(a).status === 'idle')
    t.handle({ type: 'spacesSeeEachOther.set', on: false })
    expect(t.core.workFolder().spacesApart).toBe(true)
    await t.userSends(a, 'again')
    expect((await t.tools(a)).map((tool) => tool.name).filter((name) => name.endsWith('_chat') || name.endsWith('_chats') || name === 'send_message')).toEqual([])
    t.handle({ type: 'spacesSeeEachOther.set', on: true })
    expect(t.core.workFolder()).not.toHaveProperty('spacesApart')
  })
})

describe('hops and owed replies', () => {
  const at = '2026-12-18T00:00:00.000Z'
  const later = '2026-12-18T00:01:00.000Z'
  it("a turn's hops are the most its space messages carry, and only messages (not replies) are owed its reply", () => {
    const entries: ChatEntry[] = [
      { at, type: 'worker.report', chatId: 'x', name: 'X', text: 'q', space: { hops: 2 } },
      { at, type: 'text.completed', text: 'old answer' },
      { at: later, type: 'worker.report', chatId: 'y', name: 'Y', text: 'answer', space: { hops: 1, reply: true } },
      { at: later, type: 'worker.report', chatId: 'z', name: 'Z', text: 'ask', space: { hops: 2 } },
      { at: later, type: 'user.message', text: 'and you?' },
      { at: later, type: 'text.completed', text: 'first' },
      { at: later, type: 'text.completed', text: 'final' },
    ]
    expect(turnHops(entries)).toBe(2)
    expect(repliesOwed(entries)).toEqual({ to: [{ chatId: 'z', hops: 2 }], text: 'final' })
    expect(turnHops([{ at, type: 'user.message', text: 'hi' }])).toBe(0)
  })
})
