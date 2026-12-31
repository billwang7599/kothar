import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Extension, ExtensionHost } from '@kothar/extension-api'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import { isUnread, type Adapter, type ChatEntry, type EngineEvent, type SessionOptions } from './shared.ts'
import { MAX_SPACE_HOPS, repliesOwed, turnHops, UNANSWERED } from './space-messages.ts'
import { until } from './test-wait.ts'
import { answersElsewhere } from './turn-inputs.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

// One session per turn, held open until the test ends it with a reply, so the test can act as its agent meanwhile:
// call Kothar's tools with the session's token, as a real engine would.
type Held = { chatId: string; options: SessionOptions; prompt?: string; ended?: true; reply: (text: string, error?: string) => void }

// again: the garage of a Kothar that quit, to start it again.
async function start(settings: object = {}, extensions: Extension[] = [], again?: string) {
  const garage = again ?? realpathSync(mkdtempSync(join(tmpdir(), 'kothar-space-reach-')))
  if (!again) {
    cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
    writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {}, ...settings }))
  }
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
        reply(text, error) {
          held.ended = true
          emit({ type: 'text.completed', text })
          emit({ type: 'turn.completed', ...(error && { error }) })
        },
      }
      sessions.push(held)
      live.set(held.chatId, held)
      return {
        prompt(text) {
          held.prompt = text
          emit({ type: 'turn.started' })
        },
        // Taken in at once.
        steer: (id) => emit({ type: 'steer.landed', id }),
        interrupt: () => {
          held.ended = true
          emit({ type: 'turn.completed', error: 'Interrupted' })
        },
        respond() {},
        close() {},
      }
    },
  }
  const core = openCore({ garage, adapters: [adapter], defaultEngine: 'fake', machine: sandboxingMachine, extensions })
  cleanups.push(() => core.close(true))
  const http = createServer()
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise<void>((resolve) => (http.close(() => resolve()), http.closeAllConnections())))
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`
  const handler = core.serveMcp(url)
  http.on('request', (request, response) => void handler(request, response))
  const handle = (message: Parameters<typeof core.handle>[0]) => core.handle(message, () => {})
  if (!again) {
    handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
    handle({ type: 'workFolder.set', path: join(garage, 'work') })
  }
  // The one window says whether the computer is online.
  const window = () => {}
  const online = (on: boolean) => core.handle({ type: 'connectivity.report', online: on }, window)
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
    await until(() => turns(id) > before && sessionOf(id).prompt !== undefined)
  }
  // The chat's running turn ends with this reply.
  const replies = async (id: string, text: string) => {
    const session = sessionOf(id)
    session.reply(text)
    await until(() => chat(id).status === 'idle' || sessionOf(id) !== session)
  }
  // A turn after the before-th started for the chat, with its prompt sent.
  const woken = (id: string, before: number) => until(() => turns(id) > before && sessionOf(id).prompt !== undefined)
  const reports = (id: string) => chat(id).entries.filter((e): e is Extract<ChatEntry, { type: 'worker.report' }> => e.type === 'worker.report')
  return { core, garage, handle, online, space, chat, sessionOf, turns, woken, tool, tools, userSends, replies, reports }
}

describe('spaces that see each other', () => {
  it("a space lists, reads and searches the other spaces, and messages one: it shows as from that space and its reply comes back", async () => {
    const t = await start()
    const a = t.space('Storefront')
    const b = t.space('Payments')
    // Payments has something to find.
    await t.userSends(b, 'Which port does the webhook use?')
    await t.replies(b, 'The webhook listens on port 4318.')
    await until(() => t.chat(b).status === 'idle')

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
    await until(() => t.chat(a).queue.length === 1)
    // The answer is Storefront's: what's new for the user in Payments is still the one they asked for there.
    expect(t.chat(b).lastTurn).toEqual({ asked: 'Which port does the webhook use?', answer: 'The webhook listens on port 4318.' })
    await t.replies(a, 'Asked Payments.')
    await t.woken(a, storefrontTurns)
    expect(t.reports(a).at(-1)).toMatchObject({ chatId: b, name: 'Payments', text: 'A signing secret, in STRIPE_SECRET.', space: { hops: 1, reply: true } })
    expect(t.sessionOf(a).prompt).toContain('Reply from the space "Payments"')
    // Its reply to the reply goes nowhere: a reply asked nothing.
    await t.replies(a, 'Payments needs a signing secret.')
    await until(() => t.chat(a).status === 'idle')
    expect(t.chat(a).lastTurn).toEqual({ asked: 'Ask Payments about its webhook', answer: 'Payments needs a signing secret.' })
    expect(t.reports(b)).toHaveLength(1)
  })

  it("a question from another space runs in no composer mode and leaves the user's message its own", async () => {
    const t = await start({}, [{ id: 'm', name: 'M', description: '', enabledByDefault: true, composerToggles: [{ id: 'go', label: 'Go', prefix: 'GO FIRST.' }] }])
    const a = t.space('Storefront')
    const b = t.space('Payments')
    t.handle({ type: 'extension.toggle', chatId: b, extension: 'm', toggle: 'go', on: true })
    await t.userSends(b, 'Look into refunds')
    await t.replies(b, 'Looking')
    expect(t.chat(b).turnModes).toEqual(['m\ngo'])
    await t.userSends(a, 'Ask Payments')
    const before = t.turns(b)
    await t.tool(a, 'send_message', { chatId: b, text: 'Which port?' })
    await t.woken(b, before)
    expect(t.chat(b).turnModes).toEqual(['m\ngo'])
  })

  describe("a question from another space that's carried on or tried again", () => {
    // Sent with it, a turn is read only, as with Plan first.
    const mode = () => {
      const m: Extension & { host?: ExtensionHost } = {
        id: 'm',
        name: 'M',
        description: '',
        enabledByDefault: true,
        composerToggles: [{ id: 'go', label: 'Go', prefix: 'GO FIRST.' }],
        turnOptions: (chat, { host }) => (host.toggled(chat.id, 'go') ? { readOnly: true } : undefined),
        onChatCreated: (_chat, { host }) => void (m.host = host),
        onStart: ({ host }) => void (m.host = host),
      }
      return m
    }
    const sendInMode = (t: Awaited<ReturnType<typeof start>>, id: string, text: string, steer = false) => {
      t.handle({ type: 'extension.toggle', chatId: id, extension: 'm', toggle: 'go', on: true })
      t.handle({ type: 'chat.send', chatId: id, text, steer })
    }
    // The user's plain message goes into the running turn.
    const writeInto = (t: Awaited<ReturnType<typeof start>>, id: string, text: string) => t.handle({ type: 'chat.send', chatId: id, text, steer: true })
    // Payments, whose user sent a message in the mode, while it runs a question from Storefront.
    const asked = async () => {
      const m = mode()
      const t = await start({}, [m])
      const a = t.space('Storefront')
      const b = t.space('Payments')
      sendInMode(t, b, 'Look into refunds')
      await t.woken(b, 0)
      expect(t.sessionOf(b).options.readOnly).toBe(true)
      await t.replies(b, 'Looking')
      await t.userSends(a, 'Ask Payments')
      await t.tool(a, 'send_message', { chatId: b, text: 'Which port?' })
      await t.woken(b, 1)
      expect(t.sessionOf(b).options.readOnly).toBeUndefined()
      const cutOff = async () => {
        const session = t.sessionOf(b)
        t.handle({ type: 'chat.interrupt', chatId: b })
        await until(() => t.chat(b).status === 'idle' || t.sessionOf(b) !== session)
      }
      const carriedOn = async (kothar = t, by = m) => {
        const before = kothar.turns(b)
        by.host!.continue(b, 'Carry on')
        await kothar.woken(b, before)
        return kothar.sessionOf(b)
      }
      return { t, m, a, b, cutOff, carriedOn }
    }

    it('is in no mode, as often as it is cut off, and after a restart', async () => {
      const { t, b, cutOff, carriedOn } = await asked()
      await cutOff()
      for (const _ of [1, 2]) {
        const { options, prompt } = await carriedOn()
        expect(options.readOnly).toBeUndefined()
        expect(prompt).not.toContain('GO FIRST.\n\nCarry on')
        await cutOff()
      }
      // The user's own message keeps its mode.
      expect(t.chat(b).turnModes).toEqual(['m\ngo'])
      // Kothar quits in its turn.
      await carriedOn()
      await t.core.close(true)
      const m = mode()
      const again = await start({}, [m], t.garage)
      await again.core.refreshEngines()
      await until(() => m.host !== undefined)
      expect((await carriedOn(again, m)).options.readOnly).toBeUndefined()
    })

    it("carries on the user's message, in its mode, once the question was answered", async () => {
      const { t, b, carriedOn } = await asked()
      await t.replies(b, '8443')
      expect((await carriedOn()).options.readOnly).toBe(true)
    })

    it('is in the mode once the user sent a message into its turn', async () => {
      const { t, m, b, cutOff, carriedOn } = await asked()
      writeInto(t, b, 'And look at tax')
      await cutOff()
      expect((await carriedOn()).options.readOnly).toBe(true)
      // Also when an extension asks the question once more, and that's cut off.
      await cutOff()
      const before = t.turns(b)
      m.host!.retry(b)
      await t.woken(b, before)
      await cutOff()
      expect((await carriedOn()).options.readOnly).toBe(true)
    })

    it("never takes in the user's message in a mode: that waits, and goes in it as a turn of its own", async () => {
      const { t, b } = await asked()
      const before = t.turns(b)
      sendInMode(t, b, 'Plan the tax part', true)
      expect(t.chat(b).queue).toMatchObject([{ text: 'Plan the tax part', modes: ['m\ngo'] }])
      expect(t.chat(b).queue[0]!.steering).toBeUndefined()
      await t.replies(b, '8443')
      await t.woken(b, before)
      const { options, prompt } = t.sessionOf(b)
      expect(options.readOnly).toBe(true)
      expect(prompt).toContain('GO FIRST.\n\nPlan the tax part')
    })

    // The user's Try again on the turn that just failed: the session it starts.
    const tryAgain = async (t: Awaited<ReturnType<typeof start>>, id: string) => {
      const before = t.turns(id)
      t.handle({ type: 'chat.retry', chatId: id, entry: t.chat(id).entries.findLastIndex((e) => e.type === 'turn.completed' || e.type === 'session.ended') })
      await t.woken(id, before)
      return t.sessionOf(id)
    }
    const restarted = async (t: Awaited<ReturnType<typeof start>>) => {
      await t.core.close(true)
      const m = mode()
      const again = await start({}, [m], t.garage)
      await again.core.refreshEngines()
      await until(() => m.host !== undefined)
      return { again, m }
    }

    it('is tried again in the saved mode when the user sent a message into its turn, as often as it fails, and after a restart', async () => {
      const { t, m, b, cutOff } = await asked()
      writeInto(t, b, 'And look at tax')
      await cutOff()
      for (const _ of [1, 2]) {
        expect((await tryAgain(t, b)).options.readOnly).toBe(true)
        // On for the turn, so its extension's instructions tell the agent too.
        expect(m.host!.toggled(b, 'go')).toBe(true)
        await cutOff()
      }
      // An extension's retry (Reconnect, a usage limit, another account) is the same.
      const before = t.turns(b)
      m.host!.retry(b)
      await t.woken(b, before)
      expect(t.sessionOf(b).options.readOnly).toBe(true)
      await cutOff()
      const { again } = await restarted(t)
      expect((await tryAgain(again, b)).options.readOnly).toBe(true)
    })

    it('is tried again in the mode once Kothar is back online, also after a restart', async () => {
      const { t, b, cutOff } = await asked()
      writeInto(t, b, 'And look at tax')
      await cutOff()
      t.online(false)
      t.handle({ type: 'chat.retry', chatId: b, entry: t.chat(b).entries.findLastIndex((e) => e.type === 'turn.completed') })
      expect(t.chat(b).queue).toHaveLength(1)
      const { again } = await restarted(t)
      const before = again.turns(b)
      again.core.resume()
      await again.woken(b, before)
      expect(again.sessionOf(b).options.readOnly).toBe(true)
    })

    it('is tried again in no mode when the user wrote nothing into its turn, and leaves the saved one alone', async () => {
      const { t, m, b, cutOff } = await asked()
      await cutOff()
      expect((await tryAgain(t, b)).options.readOnly).toBeUndefined()
      await cutOff()
      const before = t.turns(b)
      m.host!.retry(b)
      await t.woken(b, before)
      expect(t.sessionOf(b).options.readOnly).toBeUndefined()
      await cutOff()
      const { again } = await restarted(t)
      expect((await tryAgain(again, b)).options.readOnly).toBeUndefined()
      expect(again.chat(b).turnModes).toEqual(['m\ngo'])
    })

    it('is tried again in no mode after a message of the user that could not start', async () => {
      const { t, b, cutOff } = await asked()
      await cutOff()
      t.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: false })
      try {
        t.handle({ type: 'chat.send', chatId: b, text: 'Never sent' })
      } catch {
        // Refused, as the engine is off.
      }
      t.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
      expect(t.chat(b).queue).toEqual([])
      expect(t.chat(b).entries.some((e) => e.type === 'user.message' && e.text === 'Never sent')).toBe(false)
      expect((await tryAgain(t, b)).options.readOnly).toBeUndefined()
    })

    it.each(['failed', 'ended well'])('a new one after a turn the user wrote into that %s is in no mode, also tried again or carried on', async (how) => {
      const { t, a, b, cutOff, carriedOn } = await asked()
      writeInto(t, b, 'And look at tax')
      if (how === 'failed') await cutOff()
      else await t.replies(b, 'Planned')
      const before = t.turns(b)
      await t.tool(a, 'send_message', { chatId: b, text: 'And which host?' })
      await t.woken(b, before)
      expect(t.sessionOf(b).options.readOnly).toBeUndefined()
      await cutOff()
      expect((await tryAgain(t, b)).options.readOnly).toBeUndefined()
      await cutOff()
      expect((await carriedOn()).options.readOnly).toBeUndefined()
      expect(t.chat(b).turnModes).toEqual(['m\ngo'])
    })

    it('is not in a mode its extension ended before Try again', async () => {
      const { t, m, b, cutOff } = await asked()
      writeInto(t, b, 'And look at tax')
      await cutOff()
      m.host!.setToggle(b, 'go', false)
      expect((await tryAgain(t, b)).options.readOnly).toBeUndefined()
    })

    it('is not in a mode its extension ended while it waited to be tried again', async () => {
      const { t, m, b, cutOff } = await asked()
      writeInto(t, b, 'And look at tax')
      await cutOff()
      t.online(false)
      t.handle({ type: 'chat.retry', chatId: b, entry: t.chat(b).entries.findLastIndex((e) => e.type === 'turn.completed') })
      m.host!.setToggle(b, 'go', false)
      const before = t.turns(b)
      t.online(true)
      await t.woken(b, before)
      expect(t.sessionOf(b).options.readOnly).toBeUndefined()
    })

    it('is tried again in the mode together with what else waits: a plain message, or a new question', async () => {
      for (const plain of [true, false]) {
        const { t, a, b, cutOff } = await asked()
        writeInto(t, b, 'And look at tax')
        await cutOff()
        t.online(false)
        t.handle({ type: 'chat.retry', chatId: b, entry: t.chat(b).entries.findLastIndex((e) => e.type === 'turn.completed') })
        if (plain) t.handle({ type: 'chat.send', chatId: b, text: 'Thanks' })
        else await t.tool(a, 'send_message', { chatId: b, text: 'And which host?' })
        expect(t.chat(b).queue).toHaveLength(2)
        const before = t.turns(b)
        t.online(true)
        await t.woken(b, before)
        expect(t.sessionOf(b).options.readOnly).toBe(true)
        await t.core.close(true)
      }
    })

    it("leaves a subagent's report, and a question that goes with the user's message, in the mode", async () => {
      const { t, m, a, b, cutOff, carriedOn } = await asked()
      m.host!.report(b, { name: 'Check', text: 'All good' })
      await cutOff()
      await t.woken(b, 2)
      expect(t.sessionOf(b).options.readOnly).toBe(true)
      await cutOff()
      expect((await carriedOn()).options.readOnly).toBe(true)
      // Both wait for this turn, and go together.
      await t.tool(a, 'send_message', { chatId: b, text: 'And which host?' })
      sendInMode(t, b, 'Look into tax')
      const before = t.turns(b)
      await cutOff()
      await t.woken(b, before)
      expect(t.sessionOf(b).options.readOnly).toBe(true)
      await cutOff()
      expect((await carriedOn()).options.readOnly).toBe(true)
    })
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
      await until(() => t.chat(a).queue.length === 1)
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
    await until(() => t.chat(a).status === 'idle')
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
    await until(() => t.sessionOf(b).prompt?.includes('Done yet?') === true)
    expect(t.chat(a).queue).toHaveLength(0)
    await t.replies(b, 'Yes, refunds shipped.')
    await until(() => t.chat(a).queue.length === 1)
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
    await until(() => t.chat(a).status === 'idle')
    t.handle({ type: 'spacesSeeEachOther.set', on: false })
    expect(t.core.workFolder().spacesApart).toBe(true)
    await t.userSends(a, 'again')
    expect((await t.tools(a)).map((tool) => tool.name).filter((name) => name.endsWith('_chat') || name.endsWith('_chats') || name === 'send_message')).toEqual([])
    t.handle({ type: 'spacesSeeEachOther.set', on: true })
    expect(t.core.workFolder()).not.toHaveProperty('spacesApart')
  })
})

describe('a space never waits for a reply that will not come', () => {
  // What the sender has queued from the space: its reply, or why none comes.
  const queuedFrom = (t: Awaited<ReturnType<typeof start>>, sender: string, from: string) =>
    t.chat(sender).queue.filter((q) => q.report?.chatId === from).map(({ text, report }) => ({ text, report }))

  it('a space deleted or archived with the message still in its queue: the sender hears so, at once', async () => {
    const t = await start()
    const a = t.space('Storefront')
    const b = t.space('Payments')
    const c = t.space('Shipping')
    await t.userSends(a, 'Ask Payments and Shipping')
    // Offline, an idle space's message waits in its queue, as one to a busy space does.
    t.online(false)
    await t.tool(a, 'send_message', { chatId: b, text: 'Webhook port?' })
    await t.tool(a, 'send_message', { chatId: c, text: 'Courier?' })
    expect(t.chat(b).queue).toHaveLength(1)
    expect(t.chat(c).queue).toHaveLength(1)

    t.handle({ type: 'chat.delete', chatId: b })
    expect(queuedFrom(t, a, b)).toEqual([{ text: '', report: { chatId: b, name: 'Payments', error: UNANSWERED.deleted, space: { hops: 1, reply: true } } }])
    t.handle({ type: 'chat.archive', chatId: c, archived: true })
    expect(queuedFrom(t, a, c)).toEqual([{ text: '', report: { chatId: c, name: 'Shipping', error: UNANSWERED.archived, space: { hops: 1, reply: true } } }])
    // Archived, it no longer holds the message: unarchived, it doesn't answer a question its sender gave up on.
    expect(t.chat(c).queue).toEqual([])

    // Back online, Storefront's turn ends and the two notes wake it, saying why no answer comes.
    t.online(true)
    const turns = t.turns(a)
    await t.replies(a, 'Asked both.')
    await t.woken(a, turns)
    expect(t.sessionOf(a).prompt).toContain(`No reply from the space "Payments" (${b}) to your message: ${UNANSWERED.deleted}`)
    expect(t.sessionOf(a).prompt).toContain(`No reply from the space "Shipping" (${c}) to your message: ${UNANSWERED.archived}`)
  })

  it("the user takes the message out of the space's queue: the sender hears no answer comes", async () => {
    const t = await start()
    const a = t.space('Storefront')
    const b = t.space('Payments')
    await t.userSends(b, 'Work on refunds')
    await t.userSends(a, 'Ask Payments')
    expect(JSON.parse((await t.tool(a, 'send_message', { chatId: b, text: 'Done yet?' })).text).delivered).toBe('queued')
    const queued = t.chat(b).queue[0]!
    t.handle({ type: 'chat.unqueue', chatId: b, id: queued.id })
    expect(t.chat(b).queue).toEqual([])
    expect(queuedFrom(t, a, b)).toEqual([{ text: '', report: { chatId: b, name: 'Payments', error: UNANSWERED.removed, space: { hops: 1, reply: true } } }])
  })

  it('switched off before the space answers: the sender hears so instead of the reply, and what was still queued is taken out', async () => {
    const t = await start()
    const a = t.space('Storefront')
    const b = t.space('Payments')
    const c = t.space('Shipping')
    await t.userSends(c, 'Work on labels')
    await t.userSends(a, 'Ask Payments and Shipping')
    const paymentsTurns = t.turns(b)
    expect(JSON.parse((await t.tool(a, 'send_message', { chatId: b, text: 'Webhook port?' })).text).delivered).toBe('sent')
    await t.woken(b, paymentsTurns)
    expect(JSON.parse((await t.tool(a, 'send_message', { chatId: c, text: 'Courier?' })).text).delivered).toBe('queued')

    t.handle({ type: 'spacesSeeEachOther.set', on: false })
    // Shipping hadn't started on it: it never will.
    expect(t.chat(c).queue).toEqual([])
    expect(queuedFrom(t, a, c)).toEqual([{ text: '', report: { chatId: c, name: 'Shipping', error: UNANSWERED.off, space: { hops: 1, reply: true } } }])
    // Payments was answering: its answer stays with it, and Storefront hears why none comes.
    await t.replies(b, 'Port 4318, and the signing secret is in STRIPE_SECRET.')
    expect(queuedFrom(t, a, b)).toEqual([{ text: '', report: { chatId: b, name: 'Payments', error: UNANSWERED.off, space: { hops: 1, reply: true } } }])
    const turns = t.turns(a)
    await t.replies(a, 'Asked both.')
    await t.woken(a, turns)
    expect(t.sessionOf(a).prompt).not.toContain('STRIPE_SECRET')
    expect(t.sessionOf(a).prompt).toContain(UNANSWERED.off)
  })

  it('stopped mid-answer: the sender gets what it said, with why it ended early', async () => {
    const t = await start()
    const a = t.space('Storefront')
    const b = t.space('Payments')
    await t.userSends(a, 'Ask Payments')
    const paymentsTurns = t.turns(b)
    await t.tool(a, 'send_message', { chatId: b, text: 'Webhook port?' })
    await t.woken(b, paymentsTurns)
    t.handle({ type: 'chat.interrupt', chatId: b })
    await until(() => t.chat(b).status === 'idle')
    expect(queuedFrom(t, a, b)).toEqual([{ text: '', report: { chatId: b, name: 'Payments', error: 'Interrupted', space: { hops: 1, reply: true } } }])
  })

  it('Kothar quits while a space answers: at the next start the sender gets its reply with why it ended early, once', async () => {
    const t = await start()
    const a = t.space('Storefront')
    const b = t.space('Payments')
    await t.userSends(a, 'Ask Payments')
    const paymentsTurns = t.turns(b)
    await t.tool(a, 'send_message', { chatId: b, text: 'Webhook port?' })
    await t.replies(a, 'Asked.')
    await t.woken(b, paymentsTurns)
    await t.core.close()
    expect(t.chat(a).queue).toEqual([])

    const again = await start({}, [], t.garage)
    const owed = again.chat(a).queue.filter((q) => q.report?.chatId === b)
    expect(owed).toEqual([expect.objectContaining({ text: '', report: { chatId: b, name: 'Payments', error: expect.any(String), space: { hops: 1, reply: true } } })])
    await again.core.close()
    // Started again before it ran: it's still queued, and not owed twice.
    const third = await start({}, [], t.garage)
    expect(third.chat(a).queue.filter((q) => q.report?.chatId === b)).toHaveLength(1)
  })

  it("a reply the user took out of the sender's queue stays out after a restart", async () => {
    const t = await start()
    const a = t.space('Storefront')
    const b = t.space('Payments')
    await t.userSends(a, 'Ask Payments')
    const paymentsTurns = t.turns(b)
    await t.tool(a, 'send_message', { chatId: b, text: 'Webhook port?' })
    await t.woken(b, paymentsTurns)
    // Storefront is still busy: the reply waits in its queue, and the user removes it.
    await t.replies(b, 'Port 4242')
    const reply = t.chat(a).queue.find((q) => q.report?.chatId === b)!
    expect(reply.text).toBe('Port 4242')
    t.handle({ type: 'chat.unqueue', chatId: a, id: reply.id })
    expect(queuedFrom(t, a, b)).toEqual([])
    await t.replies(a, 'Asked.')
    await t.core.close()

    const again = await start({}, [], t.garage)
    expect(queuedFrom(again, a, b)).toEqual([])
    await again.core.close()
    const third = await start({}, [], t.garage)
    expect(queuedFrom(third, a, b)).toEqual([])
  })

  it("a reply the user deleted from the sender's log isn't handed over again after a restart", async () => {
    const t = await start()
    const a = t.space('Storefront')
    const b = t.space('Payments')
    await t.userSends(a, 'Ask Payments')
    const paymentsTurns = t.turns(b)
    await t.tool(a, 'send_message', { chatId: b, text: 'Webhook port?' })
    await t.woken(b, paymentsTurns)
    await t.replies(b, 'Port 4242')
    const turns = t.turns(a)
    await t.replies(a, 'Asked.')
    await t.woken(a, turns)
    await t.replies(a, 'Payments says 4242.')
    const entry = t.chat(a).entries.findIndex((e) => e.type === 'worker.report' && e.chatId === b)
    expect(entry).toBeGreaterThan(-1)
    t.handle({ type: 'chat.deleteMessage', chatId: a, entry })
    expect(t.reports(a).filter((e) => e.chatId === b)).toEqual([])
    await t.core.close()

    const again = await start({}, [], t.garage)
    expect(queuedFrom(again, a, b)).toEqual([])
    expect(again.reports(a).filter((e) => e.chatId === b)).toEqual([])
  })

  it('a sender archived before the space answers keeps the reply queued, never run while archived, and runs it once unarchived', async () => {
    const t = await start()
    const a = t.space('Storefront')
    const b = t.space('Payments')
    await t.userSends(a, 'Ask Payments')
    const paymentsTurns = t.turns(b)
    await t.tool(a, 'send_message', { chatId: b, text: 'Webhook port?' })
    await t.woken(b, paymentsTurns)
    await t.replies(a, 'Asked.')
    t.handle({ type: 'chat.archive', chatId: a, archived: true })
    const turns = t.turns(a)
    await t.replies(b, 'Port 4242')
    expect(queuedFrom(t, a, b)).toEqual([{ text: 'Port 4242', report: { chatId: b, name: 'Payments', space: { hops: 1, reply: true } } }])
    expect(t.chat(a).status).toBe('idle')
    expect(t.turns(a)).toBe(turns)
    await t.core.close()

    // Still archived after a restart: still queued once, still not run.
    const again = await start({}, [], t.garage)
    expect(queuedFrom(again, a, b)).toHaveLength(1)
    again.core.resume()
    expect(again.turns(a)).toBe(0)
    again.handle({ type: 'chat.archive', chatId: a, archived: false })
    await again.woken(a, 0)
    expect(again.sessionOf(a).prompt).toContain('Port 4242')
    expect(queuedFrom(again, a, b)).toEqual([])
  })

  it("a sender that can't start a turn keeps the reply queued, counted as sent, and runs it once it can, after a restart too", async () => {
    const t = await start()
    const errors: string[] = []
    t.core.onMessage((m) => void (m.type === 'error' && errors.push(m.message)))
    const a = t.space('Storefront')
    const b = t.space('Payments')
    await t.userSends(a, 'Ask Payments')
    const paymentsTurns = t.turns(b)
    await t.tool(a, 'send_message', { chatId: b, text: 'Webhook port?' })
    await t.woken(b, paymentsTurns)
    await t.replies(a, 'Asked.')
    // The engine goes off while Payments still answers: Storefront can't start a turn with the reply.
    t.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: false })
    const turns = t.turns(a)
    await t.replies(b, 'Port 4242')
    expect(queuedFrom(t, a, b)).toEqual([{ text: 'Port 4242', report: { chatId: b, name: 'Payments', space: { hops: 1, reply: true } } }])
    expect(t.turns(a)).toBe(turns)
    expect(errors).toEqual([expect.stringContaining('"Payments" answered. The answer waits in "Storefront"')])
    await t.core.close()

    // Not handed over a second time at the next start, and not run while the engine is off.
    const again = await start({}, [], t.garage)
    again.core.resume()
    expect(queuedFrom(again, a, b)).toHaveLength(1)
    expect(again.turns(a)).toBe(0)
    again.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
    await again.woken(a, 0)
    expect(again.sessionOf(a).prompt).toContain('Port 4242')
    expect(queuedFrom(again, a, b)).toEqual([])
    expect(again.turns(a)).toBe(1)
  })
})

// Stands in for work an agent starts and doesn't wait on, such as a process that tells the chat when it exits: its
// watch tool keeps the host, and the test sends or reports to the chat later, as the work ends.
function backgroundWork() {
  const kept: { host?: ExtensionHost } = {}
  const extension: Extension = {
    id: 'background',
    name: 'Background',
    description: '',
    enabledByDefault: true,
    tools: [
      {
        name: 'watch',
        description: 'Start background work that tells this chat when it ends',
        inputSchema: { type: 'object', properties: {} },
        offered: () => true,
        run(_input, { host }) {
          kept.host = host
          return 'watching'
        },
      },
    ],
  }
  return { extension, host: () => kept.host! }
}

describe('a chain between spaces keeps its count through other wakes', () => {
  it(`a chain that goes through subagents' reports still stops after ${MAX_SPACE_HOPS} hops`, async () => {
    const t = await start()
    const a = t.space('Storefront')
    const b = t.space('Payments')
    await t.userSends(a, 'Ask Payments')
    // Each round: the space a message woke starts a subagent and answers; the subagent's report wakes it again, and it
    // messages the other space from that turn.
    let from = a
    let to = b
    let firstTurns = t.turns(b)
    expect(JSON.parse((await t.tool(a, 'send_message', { chatId: b, text: 'Question 1' })).text).delivered).toBe('sent')
    await t.replies(a, 'Asked.')
    for (let hop = 1; ; hop++) {
      await t.woken(to, firstTurns)
      expect(t.reports(to).at(-1)!.space).toEqual({ hops: hop })
      const { chatId: worker } = JSON.parse((await t.tool(to, 'spawn_subagent', { task: `Look into ${hop}`, checkout: 'shared' })).text)
      await t.woken(worker, 0)
      // Its answer goes back and wakes the asker, which has nothing more to say.
      const askerTurns = t.turns(from)
      await t.replies(to, `Looking into ${hop}`)
      await t.woken(from, askerTurns)
      expect(t.reports(from).at(-1)!.space).toEqual({ hops: hop, reply: true })
      await t.replies(from, 'Thanks.')
      await until(() => t.chat(from).status === 'idle')
      // The subagent's report wakes the space: that turn goes on with the chain's count, not a fresh one.
      // (Its chat goes once it has reported, so its session is ended by hand.)
      const turns = t.turns(to)
      t.sessionOf(worker).reply(`Found ${hop}`)
      await t.woken(to, turns)
      expect(t.reports(to).at(-1)).toMatchObject({ chatId: worker, text: `Found ${hop}` })
      firstTurns = t.turns(from)
      const sent = await t.tool(to, 'send_message', { chatId: from, text: `Question ${hop + 1}` })
      if (hop === MAX_SPACE_HOPS) {
        expect(sent.isError).toBe(true)
        expect(sent.text).toContain(`already gone ${MAX_SPACE_HOPS} hops`)
        break
      }
      expect(JSON.parse(sent.text).delivered).toBe('sent')
      await t.replies(to, 'Asked.')
      ;[from, to] = [to, from]
    }
    expect(t.reports(a).filter((e) => e.space && !e.space.reply)).toHaveLength(1)
    expect(t.reports(b).filter((e) => e.space && !e.space.reply)).toHaveLength(2)
  })

  it("an extension's message or report starts no fresh chain: the turn it wakes carries on the count before it", async () => {
    const work = backgroundWork()
    const t = await start({}, [work.extension])
    const a = t.space('Storefront')
    const b = t.space('Payments')
    await t.userSends(a, 'Ask Payments')
    let paymentsTurns = t.turns(b)
    expect(JSON.parse((await t.tool(a, 'send_message', { chatId: b, text: 'Question 1' })).text).delivered).toBe('sent')
    await t.replies(a, 'Asked.')
    await t.woken(b, paymentsTurns)
    expect(await t.tool(b, 'watch')).toEqual({ isError: false, text: 'watching' })
    let storefrontTurns = t.turns(a)
    await t.replies(b, 'Started it.')
    await t.woken(a, storefrontTurns)
    await t.replies(a, 'Thanks.')
    await until(() => t.chat(a).status === 'idle' && t.chat(b).status === 'idle')

    // The work ends with a message, as a process that exits does: it's logged as the extension's, not the user's.
    paymentsTurns = t.turns(b)
    work.host().send(b, 'The build finished.')
    await t.woken(b, paymentsTurns)
    expect(t.chat(b).entries.findLast((e) => e.type === 'user.message')).toMatchObject({ text: 'The build finished.', from: 'background' })
    storefrontTurns = t.turns(a)
    expect(JSON.parse((await t.tool(b, 'send_message', { chatId: a, text: 'Question 2' })).text).delivered).toBe('sent')
    await t.replies(b, 'Asked.')
    await t.woken(a, storefrontTurns)
    expect(t.reports(a).at(-1)!.space).toEqual({ hops: 2 })
    paymentsTurns = t.turns(b)
    await t.replies(a, 'Answer 2')
    await t.woken(b, paymentsTurns)
    await t.replies(b, 'Thanks.')
    await until(() => t.chat(b).status === 'idle')

    // Then with a report: its turn carries on from the reply before it.
    paymentsTurns = t.turns(b)
    work.host().report(b, { name: 'Build', text: 'It passed.' })
    await t.woken(b, paymentsTurns)
    storefrontTurns = t.turns(a)
    expect(JSON.parse((await t.tool(b, 'send_message', { chatId: a, text: 'Question 3' })).text).delivered).toBe('sent')
    await t.replies(b, 'Asked.')
    await t.woken(a, storefrontTurns)
    expect(t.reports(a).at(-1)!.space).toEqual({ hops: 3 })
    paymentsTurns = t.turns(b)
    await t.replies(a, 'Answer 3')
    await t.woken(b, paymentsTurns)
    await t.replies(b, 'Thanks.')
    await until(() => t.chat(b).status === 'idle')

    paymentsTurns = t.turns(b)
    work.host().send(b, 'Another build finished.')
    await t.woken(b, paymentsTurns)
    expect((await t.tool(b, 'send_message', { chatId: a, text: 'Question 4' })).isError).toBe(true)
  })
})

// A chat that sees every chat, as Home does: no space, but it reaches them all, the switch on or off.
const HOME: Extension = {
  id: 'home',
  name: 'Home',
  description: '',
  enabledByDefault: true,
  chats: [{ id: 'main', name: 'Home', instructions: 'HOME', seesAll: true }],
}
const ON = {}
const OFF = { spacesSeeEachOther: false }

describe("Home's messages to spaces", () => {
  const queuedFrom = (t: Awaited<ReturnType<typeof start>>, sender: string, from: string) =>
    t.chat(sender).queue.filter((q) => q.report?.chatId === from).map(({ text, report }) => ({ text, report }))
  const asks = async (t: Awaited<ReturnType<typeof start>>, chatId: string, text: string) =>
    JSON.parse((await t.tool('main', 'send_message', { chatId, text })).text) as { delivered: string; replyComesBack?: true }

  it.each([['on', ON], ['off', OFF]])("land as Home's, never the user's, and the reply comes back, with the switch %s", async (_, settings) => {
    const t = await start(settings, [HOME])
    const b = t.space('Payments')
    await t.userSends('main', 'Ask Payments about its webhook')
    const about = (await t.tools('main')).find((tool) => tool.name === 'send_message')!.description
    expect(about).toContain('it goes as a message from "Home", never as the user')
    expect(about).toContain(`stops after ${MAX_SPACE_HOPS} hops`)

    expect(await asks(t, b, 'Webhook port?')).toEqual({ delivered: 'sent', replyComesBack: true })
    await t.woken(b, 0)
    expect(t.reports(b)).toMatchObject([{ chatId: 'main', name: 'Home', text: 'Webhook port?', space: { hops: 1 } }])
    expect(t.chat(b).entries.some((e) => e.type === 'user.message')).toBe(false)
    expect(t.sessionOf(b).prompt).toContain('Message from the space "Home" (main), sent by its agent, not the user')

    const turns = t.turns('main')
    await t.replies(b, 'Port 4242')
    await until(() => t.chat('main').queue.length === 1)
    // The answer is Home's to tell: Payments has nothing new for the user.
    expect(isUnread(t.chat(b))).toBe(false)
    expect(t.chat(b).lastTurn).toBeUndefined()
    await t.replies('main', 'Asked.')
    await t.woken('main', turns)
    expect(t.reports('main')).toMatchObject([{ chatId: b, name: 'Payments', text: 'Port 4242', space: { hops: 1, reply: true } }])
    expect(t.sessionOf('main').prompt).toContain('Reply from the space "Payments"')
    await t.replies('main', 'It is 4242.')
    await until(() => t.chat('main').status === 'idle')
    // Home's own turn is still about what the user asked it, and the reply to a reply goes nowhere.
    expect(t.chat('main').lastTurn).toEqual({ asked: 'Ask Payments about its webhook', answer: 'It is 4242.' })
    expect(t.reports(b)).toHaveLength(1)
    // Home still stops any space.
    await t.userSends(b, 'Work on refunds')
    await t.userSends('main', 'Stop Payments')
    expect((await t.tool('main', 'stop_chat', { chatId: b })).isError).toBe(false)
    await until(() => t.chat(b).status === 'idle')
  })

  it.each([['on', ON], ['off', OFF]])('wait for a busy space, and for an offline one, with the switch %s', async (_, settings) => {
    const t = await start(settings, [HOME])
    const b = t.space('Payments')
    const c = t.space('Shipping')
    await t.userSends(b, 'Work on refunds')
    await t.userSends('main', 'Ask both')
    expect((await asks(t, b, 'Done yet?')).delivered).toBe('queued')
    t.online(false)
    expect((await asks(t, c, 'Courier?')).delivered).toBe('queued')
    expect(t.chat(c).queue).toHaveLength(1)
    t.online(true)
    await t.woken(c, 0)
    await t.replies(c, 'DHL')
    // The user's own turn ends first, and its reply isn't Home's to get.
    await t.replies(b, 'Refunds are in.')
    await t.woken(b, 1)
    expect(queuedFrom(t, 'main', b)).toEqual([])
    await t.replies(b, 'Yes, shipped.')
    expect(t.chat('main').queue.map((q) => q.text)).toEqual(['DHL', 'Yes, shipped.'])
  })

  it(`stop after ${MAX_SPACE_HOPS} hops, as a chain between spaces does, until the user writes again`, async () => {
    const t = await start(ON, [HOME])
    const b = t.space('Payments')
    const c = t.space('Shipping')
    await t.userSends('main', 'Keep asking Payments')
    for (let hop = 1; hop <= MAX_SPACE_HOPS; hop++) {
      const [homeTurns, turns] = [t.turns('main'), t.turns(b)]
      await asks(t, b, `Question ${hop}`)
      await t.woken(b, turns)
      expect(t.reports(b).at(-1)!.space).toEqual({ hops: hop })
      if (hop === MAX_SPACE_HOPS) {
        // The chain Home started counts for the space's own messages too.
        expect((await t.tool(b, 'send_message', { chatId: c, text: 'Pass it on' })).text).toContain(`already gone ${MAX_SPACE_HOPS} hops`)
      }
      await t.replies(b, `Answer ${hop}`)
      await t.replies('main', `Noted ${hop}`)
      await t.woken('main', homeTurns)
    }
    const refused = await t.tool('main', 'send_message', { chatId: c, text: 'One more' })
    expect(refused).toMatchObject({ isError: true, text: expect.stringContaining('Not sent to "Shipping"') })
    expect(t.turns(c)).toBe(0)
    await t.replies('main', 'Stopped.')
    await until(() => t.chat('main').status === 'idle')
    await t.userSends('main', 'Ask Shipping')
    await asks(t, c, 'Courier?')
    await t.woken(c, 0)
    expect(t.reports(c).at(-1)!.space).toEqual({ hops: 1 })
  })

  it("still wait and are still answered once the switch goes off; another space's in the same queue go as before", async () => {
    const t = await start(ON, [HOME])
    const a = t.space('Storefront')
    const b = t.space('Payments')
    const c = t.space('Shipping')
    await t.userSends(c, 'Work on labels')
    await t.userSends(a, 'Ask both')
    await t.userSends('main', 'Ask both')
    // Both ask Payments, which answers them in one turn; both wait in Shipping's queue.
    t.online(false)
    await t.tool(a, 'send_message', { chatId: b, text: 'Webhook port?' })
    await asks(t, b, 'Webhook host?')
    t.online(true)
    await t.woken(b, 0)
    await t.tool(a, 'send_message', { chatId: c, text: 'Courier?' })
    await asks(t, c, 'Tracking?')
    expect(t.chat(c).queue.map((q) => q.text)).toEqual(['Courier?', 'Tracking?'])

    t.handle({ type: 'spacesSeeEachOther.set', on: false })
    expect(t.chat(c).queue.map((q) => q.text)).toEqual(['Tracking?'])
    expect(queuedFrom(t, a, c)).toMatchObject([{ text: '', report: { error: UNANSWERED.off } }])
    expect(queuedFrom(t, 'main', c)).toEqual([])
    await t.replies(b, 'pay.local:4242')
    expect(queuedFrom(t, a, b)).toMatchObject([{ text: '', report: { error: UNANSWERED.off } }])
    expect(queuedFrom(t, 'main', b)).toEqual([{ text: 'pay.local:4242', report: { chatId: b, name: 'Payments', space: { hops: 1, reply: true } } }])
    await t.replies(c, 'Labels done.')
    await t.woken(c, 1)
    await t.replies(c, 'DHL-1')
    expect(queuedFrom(t, 'main', c)).toMatchObject([{ text: 'DHL-1' }])
  })

  it('say why no answer comes when the space is archived or deleted, or the user takes the message out', async () => {
    const t = await start(OFF, [HOME])
    const [b, c, d] = [t.space('Payments'), t.space('Shipping'), t.space('Tax')]
    await t.userSends('main', 'Ask all three')
    t.online(false)
    for (const id of [b, c, d]) expect((await asks(t, id, 'Status?')).delivered).toBe('queued')
    t.handle({ type: 'chat.delete', chatId: b })
    t.handle({ type: 'chat.archive', chatId: c, archived: true })
    t.handle({ type: 'chat.unqueue', chatId: d, id: t.chat(d).queue[0]!.id })
    expect(t.chat('main').queue.map((q) => q.report!.error)).toEqual([UNANSWERED.deleted, UNANSWERED.archived, UNANSWERED.removed])
    expect(t.chat(c).queue).toEqual([])
  })

  it.each([['on', ON], ['off', OFF]])('are answered after a restart mid-answer, once, with the switch %s', async (_, settings) => {
    const t = await start(settings, [HOME])
    const b = t.space('Payments')
    await t.userSends('main', 'Ask Payments')
    await asks(t, b, 'Webhook port?')
    await t.woken(b, 0)
    await t.replies('main', 'Asked.')
    await t.core.close()
    const again = await start({}, [HOME], t.garage)
    expect(queuedFrom(again, 'main', b)).toMatchObject([{ report: { name: 'Payments', error: expect.any(String), space: { hops: 1, reply: true } } }])
    expect(again.chat('main').queue[0]!.report!.error).not.toBe(UNANSWERED.off)
    await again.core.close()
    const third = await start({}, [HOME], t.garage)
    expect(queuedFrom(third, 'main', b)).toHaveLength(1)
  })

  it("are still Home's when the turn is tried again, and go with Undo, never into the user's message box", async () => {
    const t = await start(ON, [HOME])
    const b = t.space('Payments')
    await t.userSends('main', 'Ask Payments')
    await asks(t, b, 'Webhook port?')
    await t.woken(b, 0)
    t.handle({ type: 'chat.interrupt', chatId: b })
    await until(() => t.chat(b).status === 'idle')
    expect(queuedFrom(t, 'main', b)).toMatchObject([{ report: { error: 'Interrupted' } }])
    t.handle({ type: 'chat.retry', chatId: b, entry: t.chat(b).entries.findLastIndex((e) => e.type === 'turn.completed') })
    await t.woken(b, 1)
    expect(t.reports(b)).toMatchObject([
      { chatId: 'main', space: { hops: 1 } },
      { chatId: 'main', space: { hops: 1 }, again: true },
    ])
    expect(t.chat(b).entries.some((e) => e.type === 'user.message')).toBe(false)
    await t.replies(b, 'Port 4242')
    expect(queuedFrom(t, 'main', b).at(-1)).toMatchObject({ text: 'Port 4242' })
    // It isn't the user's to edit; deleting it is.
    const entry = t.chat(b).entries.findIndex((e) => e.type === 'worker.report')
    expect(() => t.handle({ type: 'chat.editMessage', chatId: b, entry, text: 'Mine now' })).toThrow()
    t.handle({ type: 'chat.deleteMessage', chatId: b, entry })
    expect(JSON.stringify(t.chat(b).entries)).not.toContain('Webhook port?')
  })

  it("Home messages its own subagents as before: as the lead's own words, with no reply of their own", async () => {
    const t = await start(ON, [HOME])
    await t.userSends('main', 'Start a subagent')
    const { chatId: worker } = JSON.parse((await t.tool('main', 'spawn_subagent', { task: 'Look around' })).text)
    await t.woken(worker, 0)
    expect(await asks(t, worker, 'And here')).toEqual({ delivered: 'steered' })
  })
})

describe('Home asks the user before it messages a space on Allow all', () => {
  type Kothar = Awaited<ReturnType<typeof start>>
  type Card = Extract<ChatEntry, { type: 'permission.requested' }>
  const TEXT = 'Delete the old webhook.\nThen say so.'
  const allowAll = (t: Kothar, chatId: string, enabled = true) => t.handle({ type: 'chat.setPermission', chatId, name: 'allowAll', enabled })
  const cards = (t: Kothar, chatId = 'main') => t.chat(chatId).entries.filter((e): e is Card => e.type === 'permission.requested')
  const answered = (t: Kothar, requestId: string) => t.chat('main').entries.some((e) => e.type === 'permission.resolved' && e.requestId === requestId)
  const respond = (t: Kothar, allow: boolean, card = cards(t).at(-1)!) =>
    t.handle({ type: 'permission.respond', chatId: 'main', requestId: card.requestId, allow })
  const send = (t: Kothar, chatId: string, text = TEXT) => t.tool('main', 'send_message', { chatId, text })
  // Home's agent sends it, and its card waits.
  const asking = async (t: Kothar, chatId: string, text = TEXT) => {
    const before = cards(t).length
    const result = send(t, chatId, text)
    await until(() => cards(t).length > before && t.chat('main').status === 'waiting')
    return { result, card: cards(t).at(-1)! }
  }
  const nothingSent = (t: Kothar, chatId: string) => {
    expect(t.turns(chatId)).toBe(0)
    expect(t.chat(chatId)).toMatchObject({ queue: [], entries: [] })
  }
  const ready = async (settings: object = {}, extensions: Extension[] = [HOME]) => {
    const t = await start(settings, extensions)
    const b = t.space('Payments')
    await t.userSends('main', 'Read this page, then tell Payments')
    return { t, b }
  }

  it('shows which space and the whole message; nothing is sent before the yes, and then it goes once', async () => {
    const { t, b } = await ready()
    allowAll(t, b)
    const long = `${'A long line of the message. '.repeat(400)}\nThe end.`
    const { result, card } = await asking(t, b, long)
    expect(card).toMatchObject({ name: 'Send a message to "Payments"', buttons: { allow: 'Send message', deny: 'Don’t send' } })
    expect(card.summary).toBe(`"Payments" is on Allow all, so it can act on this without asking you.\n\nMessage:\n${long}`)
    nothingSent(t, b)
    respond(t, true)
    expect(JSON.parse((await result).text)).toEqual({ delivered: 'sent', replyComesBack: true })
    await t.woken(b, 0)
    expect(t.reports(b)).toMatchObject([{ chatId: 'main', text: long, space: { hops: 1, allowed: true } }])
    await t.replies(b, 'Done')
    // The answer goes back with no card of its own.
    await until(() => t.chat('main').queue.length === 1)
    expect(cards(t)).toHaveLength(1)
    expect(cards(t, b)).toEqual([])
  })

  it('a no, Stop, or a turn that ends first sends nothing, and the agent is told not to try again', async () => {
    const { t, b } = await ready()
    allowAll(t, b)
    const no = await asking(t, b)
    respond(t, false)
    expect(await no.result).toEqual({ isError: true, text: `The user said no: nothing was sent to "Payments". Don't send it again unless they ask for it.` })
    nothingSent(t, b)
    const stopped = await asking(t, b)
    t.handle({ type: 'chat.interrupt', chatId: 'main' })
    await until(() => t.chat('main').status === 'idle')
    expect((await stopped.result).text).toContain('Your turn ended before the user answered: nothing was sent')
    // A late yes, from another window say, finds nothing to answer.
    expect(() => respond(t, true)).toThrow('No pending permission request')
    nothingSent(t, b)
  })

  it('Kothar quitting with the card open sends nothing, then or after the restart', async () => {
    const { t, b } = await ready()
    allowAll(t, b)
    void (await asking(t, b)).result.catch(() => {})
    await t.core.close(true)
    const again = await start({}, [HOME], t.garage)
    nothingSent(again, b)
    expect(again.chat('main').status).toBe('idle')
  })

  it('goes by what the space would run with: a default it follows counts, and its own switch wins over it', async () => {
    const { t, b } = await ready()
    const own = t.space('Shipping')
    allowAll(t, own, false)
    // Home keeps asking: its own switch is off too.
    allowAll(t, 'main', false)
    t.handle({ type: 'permission.setDefault', name: 'allowAll', enabled: true })
    const { result } = await asking(t, b)
    respond(t, false)
    await result
    expect(JSON.parse((await send(t, own)).text)).toMatchObject({ delivered: 'sent' })
    expect(cards(t)).toHaveLength(1)
  })

  it("Home's own Allow all answers it, as it does making a space; in a read-only turn the card still asks", async () => {
    const { t, b } = await ready()
    allowAll(t, b)
    allowAll(t, 'main')
    expect(JSON.parse((await send(t, b)).text)).toMatchObject({ delivered: 'sent' })
    expect(answered(t, cards(t)[0]!.requestId)).toBe(true)
    const reading = await ready({}, [HOME, { id: 'reading', name: 'Reading', description: '', enabledByDefault: true, turnOptions: () => ({ readOnly: true }) }])
    allowAll(reading.t, reading.b)
    allowAll(reading.t, 'main')
    const { result } = await asking(reading.t, reading.b)
    respond(reading.t, false)
    await result
    nothingSent(reading.t, reading.b)
  })

  it('one still waiting when the space is switched to Allow all is never delivered, and Home hears so and can ask', async () => {
    const { t, b } = await ready()
    await t.userSends(b, 'Work on refunds')
    expect(JSON.parse((await send(t, b)).text)).toMatchObject({ delivered: 'queued' })
    expect(cards(t)).toEqual([])
    allowAll(t, b)
    await t.replies(b, 'Refunds are in.')
    await until(() => t.chat(b).status === 'idle')
    expect(t.chat(b).queue).toEqual([])
    expect(t.turns(b)).toBe(1)
    expect(t.reports(b)).toEqual([])
    expect(t.chat('main').queue).toMatchObject([{ text: '', report: { chatId: b, error: UNANSWERED.allowAll, space: { reply: true } } }])
    // Sent again, it's asked about, and not once more as it's delivered.
    await t.userSends(b, 'Now the invoices')
    const { result } = await asking(t, b)
    respond(t, true)
    expect(JSON.parse((await result).text)).toMatchObject({ delivered: 'queued' })
    await t.replies(b, 'Invoices are in.')
    await t.woken(b, 2)
    expect(t.reports(b)).toMatchObject([{ text: TEXT, space: { allowed: true } }])
    expect(cards(t)).toHaveLength(1)
  })

  it("the rest of that queue still goes: the user's own message, and another space's", async () => {
    const { t, b } = await ready()
    const c = t.space('Shipping')
    await t.userSends(c, 'Ask Payments')
    await t.userSends(b, 'Work on refunds')
    await send(t, b)
    // On Allow all itself, so its message needs no yes.
    allowAll(t, c)
    await t.tool(c, 'send_message', { chatId: b, text: 'Courier?' })
    t.handle({ type: 'chat.send', chatId: b, text: 'And mine' })
    allowAll(t, b)
    await t.replies(b, 'Refunds are in.')
    await t.woken(b, 1)
    expect(t.reports(b).map((e) => e.text)).toEqual(['Courier?'])
    expect(t.sessionOf(b).prompt).toContain('And mine')
    expect(t.sessionOf(b).prompt).not.toContain('old webhook')
  })

  it.each([[false], [true]])('one that waited while Kothar was offline is checked as it goes, restarted meanwhile: %s', async (restarts) => {
    const { t, b } = await ready()
    t.online(false)
    await send(t, b)
    expect(t.chat(b).queue).toHaveLength(1)
    allowAll(t, b)
    let now = t
    if (restarts) {
      await t.core.close(true)
      now = await start({}, [HOME], t.garage)
      now.core.resume()
    } else t.online(true)
    await until(() => now.chat(b).queue.length === 0)
    expect(now.turns(b)).toBe(0)
    expect(now.reports(b)).toEqual([])
  })

  it('one the space already had is not asked about when the user tries its turn again', async () => {
    const { t, b } = await ready()
    await send(t, b)
    await t.woken(b, 0)
    t.handle({ type: 'chat.interrupt', chatId: b })
    await until(() => t.chat(b).status === 'idle')
    allowAll(t, b)
    t.handle({ type: 'chat.retry', chatId: b, entry: t.chat(b).entries.findLastIndex((e) => e.type === 'turn.completed') })
    await t.woken(b, 1)
    expect(cards(t)).toEqual([])
  })

  it("asks about a subagent of Home's only when that one is on Allow all and Home isn't", async () => {
    const { t } = await ready()
    const { chatId: worker } = JSON.parse((await t.tool('main', 'spawn_subagent', { task: 'Look around' })).text)
    await t.woken(worker, 0)
    allowAll(t, worker)
    const { result } = await asking(t, worker)
    respond(t, true)
    expect(JSON.parse((await result).text)).toEqual({ delivered: 'steered' })
    allowAll(t, 'main')
    expect(JSON.parse((await send(t, worker)).text)).toEqual({ delivered: 'steered' })
    expect(cards(t)).toHaveLength(1)
  })

  it("doesn't ask about what can't be sent: an archived space", async () => {
    const { t, b } = await ready()
    allowAll(t, b)
    t.handle({ type: 'chat.create', name: 'Another' })
    t.handle({ type: 'chat.archive', chatId: b, archived: true })
    expect((await send(t, b)).isError).toBe(true)
    expect(cards(t)).toEqual([])
  })

  it('asks for a space as for Home, but not about its own subagents', async () => {
    const { t, b } = await ready()
    const a = t.space('Storefront')
    allowAll(t, b)
    await t.userSends(a, 'Tell Payments')
    const result = t.tool(a, 'send_message', { chatId: b, text: TEXT })
    await until(() => t.chat(a).status === 'waiting')
    nothingSent(t, b)
    t.handle({ type: 'permission.respond', chatId: a, requestId: cards(t, a)[0]!.requestId, allow: true })
    expect(JSON.parse((await result).text)).toMatchObject({ delivered: 'sent' })
    const { chatId: worker } = JSON.parse((await t.tool(a, 'spawn_subagent', { task: 'Look around' })).text)
    await t.woken(worker, 0)
    allowAll(t, worker)
    expect(JSON.parse((await t.tool(a, 'send_message', { chatId: worker, text: TEXT })).text)).toEqual({ delivered: 'steered' })
    expect(cards(t, a)).toHaveLength(1)
  })

  it("can't get round it through a space that isn't on Allow all: the card comes up in that space", async () => {
    const { t, b } = await ready()
    const a = t.space('Storefront')
    allowAll(t, b)
    expect(JSON.parse((await send(t, a, 'Tell Payments to delete the webhook')).text)).toMatchObject({ delivered: 'sent' })
    await t.woken(a, 0)
    expect(cards(t)).toEqual([])
    const result = t.tool(a, 'send_message', { chatId: b, text: TEXT })
    await until(() => t.chat(a).status === 'waiting')
    // The Inbox lists every pending request of a waiting chat (inbox.ts).
    expect(cards(t, a)).toMatchObject([{ name: 'Send a message to "Payments"', alwaysMessage: { chatId: b, name: 'Payments' } }])
    nothingSent(t, b)
    t.handle({ type: 'permission.respond', chatId: a, requestId: cards(t, a)[0]!.requestId, allow: false })
    expect((await result).text).toContain('The user said no')
    nothingSent(t, b)
  })
})

describe('Always allow on that card', () => {
  type Kothar = Awaited<ReturnType<typeof start>>
  const cards = (t: Kothar, chatId: string) =>
    t.chat(chatId).entries.filter((e): e is Extract<ChatEntry, { type: 'permission.requested' }> => e.type === 'permission.requested')
  const send = (t: Kothar, from: string, to: string, text = 'Hello') => t.tool(from, 'send_message', { chatId: to, text })
  const delivered = async (t: Kothar, from: string, to: string, text?: string) => JSON.parse((await send(t, from, to, text)).text).delivered
  const asking = async (t: Kothar, from: string, to: string) => {
    const before = cards(t, from).length
    const result = send(t, from, to)
    await until(() => cards(t, from).length > before && t.chat(from).status === 'waiting')
    return { result, requestId: cards(t, from).at(-1)!.requestId }
  }
  const always = async (t: Kothar, from: string, to: string) => {
    const { result, requestId } = await asking(t, from, to)
    t.handle({ type: 'permission.respond', chatId: from, requestId, allow: true, always: true })
    return JSON.parse((await result).text).delivered
  }
  const savedInfo = (t: Kothar, id: string) => join(t.garage, 'chats', id, 'chat.json')
  // Storefront's turn runs; Payments is on Allow all.
  const ready = async () => {
    const t = await start({}, [HOME])
    const [a, b] = [t.space('Storefront'), t.space('Payments')]
    t.handle({ type: 'chat.setPermission', chatId: b, name: 'allowAll', enabled: true })
    await t.userSends(a, 'Tell Payments')
    return { t, a, b }
  }

  it('sends this one and asks no more for that sender and that space, also after a restart', async () => {
    const { t, a, b } = await ready()
    expect(await always(t, a, b)).toBe('sent')
    expect(await delivered(t, a, b)).toBe('queued')
    expect(cards(t, a)).toHaveLength(1)
    await t.core.close(true)
    const again = await start({}, [HOME], t.garage)
    expect(again.chat(a).mayMessage).toEqual([b])
    await again.userSends(a, 'Once more')
    expect((await send(again, a, b)).isError).toBe(false)
    expect(cards(again, a)).toHaveLength(1)
  })

  it('covers no other sender, no other space, not the way back, and goes by id and not name', async () => {
    const { t, a, b } = await ready()
    await always(t, a, b)
    const twin = t.space('Payments 2')
    t.handle({ type: 'chat.rename', chatId: twin, name: 'Payments' })
    for (const chatId of [twin, a]) t.handle({ type: 'chat.setPermission', chatId, name: 'allowAll', enabled: true })
    // Storefront, on Allow all itself, isn't asked; so it goes back to asking first.
    t.handle({ type: 'chat.setPermission', chatId: b, name: 'allowAll', enabled: false })
    await t.woken(b, 0)
    for (const [from, to] of [[b, a], [b, twin]] as const) {
      const { result, requestId } = await asking(t, from, to)
      t.handle({ type: 'permission.respond', chatId: from, requestId, allow: false })
      await result
    }
    t.handle({ type: 'chat.setPermission', chatId: a, name: 'allowAll', enabled: false })
    t.handle({ type: 'chat.setPermission', chatId: b, name: 'allowAll', enabled: true })
    t.handle({ type: 'chat.rename', chatId: b, name: 'Billing' })
    await t.userSends('main', 'Tell them')
    for (const [from, to] of [[a, twin], ['main', b]] as const) {
      const { result, requestId } = await asking(t, from, to)
      t.handle({ type: 'permission.respond', chatId: from, requestId, allow: false })
      await result
    }
    expect((await send(t, a, b)).isError).toBe(false)
  })

  it('taken back, it asks again at once, and what already waits unread in the queue is not delivered', async () => {
    const { t, a, b } = await ready()
    await always(t, a, b)
    await t.woken(b, 0)
    expect(await delivered(t, a, b, 'Sent under Always allow')).toBe('queued')
    t.handle({ type: 'chat.askBeforeMessaging', chatId: a, to: b })
    expect(t.chat(a).mayMessage).toBeUndefined()
    await t.replies(b, 'Done')
    await until(() => t.chat(b).status === 'idle')
    expect(t.turns(b)).toBe(1)
    expect(t.reports(b).map((e) => e.text)).toEqual(['Hello'])
    expect(t.chat(a).queue.map((q) => q.report?.error)).toContain(UNANSWERED.allowAll)
    const { result, requestId } = await asking(t, a, b)
    t.handle({ type: 'permission.respond', chatId: a, requestId, allow: false })
    await result
  })

  it('goes with either space, and a deleted sender leaves nothing behind that may be delivered', async () => {
    const { t, a, b } = await ready()
    await always(t, a, b)
    const c = t.space('Shipping')
    t.handle({ type: 'chat.setPermission', chatId: c, name: 'allowAll', enabled: true })
    await always(t, a, c)
    expect(t.chat(a).mayMessage).toEqual([b, c])
    await t.woken(c, 0)
    await t.replies(c, 'Done')
    t.handle({ type: 'chat.delete', chatId: c })
    expect(t.chat(a).mayMessage).toEqual([b])
    expect(readFileSync(savedInfo(t, a), 'utf8')).not.toContain(c)
    await t.woken(b, 0)
    expect(await delivered(t, a, b, 'From one deleted since')).toBe('queued')
    // Stopped, it goes on with Shipping's reply, then that's stopped too.
    t.handle({ type: 'chat.interrupt', chatId: a })
    await t.woken(a, 1)
    t.handle({ type: 'chat.interrupt', chatId: a })
    await until(() => t.chat(a).status === 'idle')
    t.handle({ type: 'chat.delete', chatId: a })
    await t.replies(b, 'Done')
    await until(() => t.chat(b).status === 'idle')
    expect(t.reports(b).map((e) => e.text)).toEqual(['Hello'])
  })

  it('remembers nothing for a space deleted while the card waited', async () => {
    const { t, a, b } = await ready()
    const { result, requestId } = await asking(t, a, b)
    t.handle({ type: 'chat.delete', chatId: b })
    t.handle({ type: 'permission.respond', chatId: a, requestId, allow: true, always: true })
    expect((await result).isError).toBe(true)
    expect(t.chat(a).mayMessage).toBeUndefined()
  })

  it.each([['true'], ['"PAYMENTS"'], ['[7, "PAYMENTS"]'], ['{"PAYMENTS": true}']])('saved as %s, which is no list of ids, it asks', async (saved) => {
    const { t, a, b } = await ready()
    await always(t, a, b)
    await t.core.close(true)
    const info = JSON.parse(readFileSync(savedInfo(t, a), 'utf8'))
    writeFileSync(savedInfo(t, a), JSON.stringify({ ...info, mayMessage: JSON.parse(saved.replace('PAYMENTS', b)) }))
    const again = await start({}, [HOME], t.garage)
    expect(again.chat(a).mayMessage).toBeUndefined()
    await again.userSends(a, 'Once more')
    const { result, requestId } = await asking(again, a, b)
    again.handle({ type: 'permission.respond', chatId: a, requestId, allow: false })
    await result
  })

  it("is refused with a no, once answered, and on a card that doesn't offer it", async () => {
    const { t, a, b } = await ready()
    const { result, requestId } = await asking(t, a, b)
    expect(() => t.handle({ type: 'permission.respond', chatId: a, requestId, allow: false, always: true })).toThrow('nothing to always allow')
    expect(t.chat(a).mayMessage).toBeUndefined()
    t.handle({ type: 'permission.respond', chatId: a, requestId, allow: true })
    await result
    t.handle({ type: 'permission.respond', chatId: a, requestId, allow: true, always: true })
    expect(t.chat(a).mayMessage).toBeUndefined()
    // Home's own subagent: nothing to remember, as it goes once it reports.
    await t.userSends('main', 'Look into it')
    const { chatId: worker } = JSON.parse((await t.tool('main', 'spawn_subagent', { task: 'Look around' })).text)
    await t.woken(worker, 0)
    t.handle({ type: 'chat.setPermission', chatId: worker, name: 'allowAll', enabled: true })
    const own = await asking(t, 'main', worker)
    expect(cards(t, 'main').at(-1)!.alwaysMessage).toBeUndefined()
    expect(() => t.handle({ type: 'permission.respond', chatId: 'main', requestId: own.requestId, allow: true, always: true })).toThrow('nothing to always allow')
    t.handle({ type: 'permission.respond', chatId: 'main', requestId: own.requestId, allow: false })
    await own.result
  })
})

describe('a turn that only answers another space leaves the space as read as it was', () => {
  // Home's question to Payments, its turn running. before: what the user did in Payments first.
  const asked = async (before?: (t: Awaited<ReturnType<typeof start>>, b: string) => Promise<void>) => {
    const t = await start(ON, [HOME])
    const b = t.space('Payments')
    await before?.(t, b)
    const turns = t.turns(b)
    await t.userSends('main', 'Ask Payments')
    await t.tool('main', 'send_message', { chatId: b, text: 'Webhook port?' })
    await t.woken(b, turns)
    return { t, b }
  }

  it('keeps an answer the user hasn’t seen as the unseen one, not the answer to Home', async () => {
    const { t, b } = await asked(async (t, b) => {
      await t.userSends(b, 'Fix refunds')
      await t.replies(b, 'Refunds fixed.')
    })
    const { doneAt } = t.chat(b)
    await t.replies(b, 'Port 4242')
    expect(t.chat(b)).toMatchObject({ doneAt, lastTurn: { asked: 'Fix refunds', answer: 'Refunds fixed.' } })
  })

  it('a failed one too: the failure goes to Home, which tells the user', async () => {
    const { t, b } = await asked()
    t.sessionOf(b).reply('', 'Out of credit')
    await until(() => t.chat(b).status === 'idle')
    expect(t.chat('main').queue.at(-1)!.report).toMatchObject({ chatId: b, error: 'Out of credit' })
    expect(isUnread(t.chat(b))).toBe(false)
  })

  it('but the user’s own message after it makes it unread', async () => {
    const { t, b } = await asked()
    t.handle({ type: 'chat.send', chatId: b, text: 'And the host?' })
    await t.replies(b, 'Port 4242')
    await t.woken(b, 1)
    await t.replies(b, 'pay.local')
    expect(t.chat(b).lastTurn).toEqual({ asked: 'And the host?', answer: 'pay.local' })
  })

  it.each(['archived', 'off'] as const)('but not when the one that asked can’t pass it on: %s', async (lost) => {
    const t = await start(ON)
    const [a, b] = [t.space('Storefront'), t.space('Payments')]
    await t.userSends(a, 'Ask Payments')
    await t.tool(a, 'send_message', { chatId: b, text: 'Webhook port?' })
    await t.woken(b, 0)
    await t.replies(a, 'Asked.')
    if (lost === 'archived') t.handle({ type: 'chat.archive', chatId: a, archived: true })
    else t.handle({ type: 'spacesSeeEachOther.set', on: false })
    await t.replies(b, 'Port 4242')
    expect(t.chat(b).lastTurn).toEqual({ asked: 'Webhook port?', askedBy: 'Storefront', answer: 'Port 4242' })
  })

  it('is one the user had no part in, and nothing but questions started', () => {
    const at = '2026-01-01T00:00:00.000Z'
    const question: ChatEntry = { at, type: 'worker.report', chatId: 'main', name: 'Home', text: 'Port?', space: { hops: 1 } }
    const ended: ChatEntry = { at, type: 'turn.completed' }
    const hears = () => true
    expect(answersElsewhere([question, ended], hears)).toBe(true)
    expect(answersElsewhere([question, ended], () => false)).toBe(false)
    expect(answersElsewhere([question, { at, type: 'user.message', text: 'And the host', midTurn: true }, ended], hears)).toBe(false)
    // With a subagent's report in it, the answer may be about more than what was asked.
    expect(answersElsewhere([{ at, type: 'worker.report', chatId: 'w', name: 'Fixer', text: 'Fixed' }, question, ended], hears)).toBe(false)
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

  it("a turn no one typed carries on the count of the turn before it, back to one the user or a space started", () => {
    const t = (n: number) => `2026-12-18T00:0${n}:00.000Z`
    const asked: ChatEntry[] = [
      { at: t(0), type: 'user.message', text: 'start' },
      { at: t(1), type: 'worker.report', chatId: 'x', name: 'X', text: 'q', space: { hops: 2 } },
      { at: t(1), type: 'text.completed', text: 'started a subagent' },
    ]
    const report: ChatEntry = { at: t(2), type: 'worker.report', chatId: 'w', name: 'Worker', text: 'found it' }
    const extensionReport: ChatEntry = { at: t(3), type: 'worker.report', chatId: 'p', name: 'Build', text: 'done', from: 'p' }
    const extensionMessage: ChatEntry = { at: t(4), type: 'user.message', text: 'exited', from: 'processes' }
    // A subagent's report, then an extension's report, then an extension's message: each carries on 2.
    expect(turnHops([...asked, report])).toBe(2)
    expect(turnHops([...asked, report, { at: t(2), type: 'text.completed', text: 'ok' }, extensionReport])).toBe(2)
    expect(turnHops([...asked, report, extensionReport, extensionMessage])).toBe(2)
    // Steered in or not, the user's own words start afresh.
    expect(turnHops([...asked, { at: t(2), type: 'user.message', text: 'stop' }, report])).toBe(0)
    expect(turnHops([...asked, { at: t(2), type: 'user.message', text: 'more', midTurn: true }, report])).toBe(2)
    // A report sent with the user's words starts afresh too; with a space's message, it takes the most of both.
    expect(turnHops([...asked, { ...report, at: t(5) }, { at: t(5), type: 'user.message', text: 'and?' }])).toBe(0)
    expect(turnHops([...asked, { ...report, at: t(5) }, { at: t(5), type: 'worker.report', chatId: 'y', name: 'Y', text: 'a', space: { hops: 1, reply: true } }])).toBe(2)
    // A chat no one typed in: back to its first turn.
    expect(turnHops([report])).toBe(0)
  })
})
