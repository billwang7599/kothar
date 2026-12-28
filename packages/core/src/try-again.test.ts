import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineEvent, Extension } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { pageOf } from './history.ts'
import { messageEntries, messagesOf, SENT_AGAIN } from './memory.ts'
import { findInChat } from './search.ts'
import { failedTurn, type Adapter, type ChatEntry, type CoreMessage } from './shared.ts'
import { until } from './test-wait.ts'

const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close(true)))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A steering engine whose turns run until the test ends them, with an error or without. */
function testEngine() {
  const turns: ((event: EngineEvent) => void)[] = []
  const prompts: string[] = []
  const adapter: Adapter = {
    id: 'test',
    steering: true,
    detect: async () => ({ installed: true, signedIn: true }),
    start(_machine, _options, emit) {
      return {
        prompt(text) {
          prompts.push(text)
          turns.push(emit)
          emit({ type: 'turn.started' })
        },
        steer() {},
        interrupt: () => emit({ type: 'turn.completed', error: 'Interrupted', errorKind: 'interrupted' }),
        respond() {},
        close() {},
      }
    },
  }
  const end = (event: Omit<Extract<EngineEvent, { type: 'turn.completed' }>, 'type'> = {}) =>
    turns.at(-1)!({ type: 'turn.completed', ...event })
  return { adapter, prompts, end, emit: (event: EngineEvent) => turns.at(-1)!(event) }
}

function start(extensions: Extension[] = []) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-retry-')))
  dirs.push(garage)
  const engine = testEngine()
  const core = openCore({ garage, adapters: [engine.adapter], defaultEngine: 'test', machine: sandboxingMachine, extensions })
  cores.push(core)
  const handle = (m: Parameters<Core['handle']>[0]) => core.handle(m, () => {})
  handle({ type: 'engine.setEnabled', engine: 'test', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  for (const extension of extensions) handle({ type: 'extension.setEnabled', extensionId: extension.id, enabled: true })
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  handle({ type: 'chat.create', name: 'Space' })
  const chatId = core.chats().at(-1)!.id
  const chat = () => core.chats().find((c) => c.id === chatId)!
  const users = () => chat().entries.filter((e) => e.type === 'user.message').length
  const failed = () => failedTurn(chat().entries)
  return { core, engine, handle, chatId, chat, users, failed, messages }
}

async function failOnce(t: ReturnType<typeof start>, error = 'API Error: 529 Overloaded') {
  await t.core.refreshEngines()
  t.handle({ type: 'chat.send', chatId: t.chatId, text: 'Fix the build' })
  await until(() => t.chat().status === 'running')
  t.engine.end({ error, errorKind: 'overloaded' })
  await until(() => t.chat().status === 'idle')
}

describe('chat.retry', () => {
  it('runs the failed turn’s message again and keeps the failed attempt, with its errorKind, in the log', async () => {
    const t = start()
    await failOnce(t)
    const failed = t.failed()!
    expect(t.chat().entries[failed.end]).toMatchObject({ type: 'turn.completed', errorKind: 'overloaded' })

    t.handle({ type: 'chat.retry', chatId: t.chatId, entry: failed.end })
    await until(() => t.chat().status === 'running')
    expect(t.engine.prompts).toHaveLength(2)
    expect(t.engine.prompts[1]).toContain('Fix the build')
    expect(t.users()).toBe(2)
    expect(t.chat().entries.some((e) => e.type === 'turn.completed' && e.error)).toBe(true)
  })

  it('never sends it twice: a second click finds the chat busy, then finds the turn no longer the latest', async () => {
    const t = start()
    await failOnce(t)
    const { end } = t.failed()!
    t.handle({ type: 'chat.retry', chatId: t.chatId, entry: end })
    t.handle({ type: 'chat.retry', chatId: t.chatId, entry: end })
    await until(() => t.chat().status === 'running')
    t.engine.end()
    await until(() => t.chat().status === 'idle')
    t.handle({ type: 'chat.retry', chatId: t.chatId, entry: end })
    expect(t.users()).toBe(2)
    expect(t.engine.prompts).toHaveLength(2)
    expect(t.failed()).toBeUndefined()
  })

  it('does nothing for an older failed turn, or while a turn runs', async () => {
    const t = start()
    await failOnce(t)
    const first = t.failed()!.end
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'Something else' })
    await until(() => t.chat().status === 'running')
    t.handle({ type: 'chat.retry', chatId: t.chatId, entry: first })
    t.engine.end({ error: 'fetch failed', errorKind: 'network' })
    await until(() => t.chat().status === 'idle')
    t.handle({ type: 'chat.retry', chatId: t.chatId, entry: first })
    expect(t.users()).toBe(2)
    expect(t.failed()!.end).toBeGreaterThan(first)
  })

  it('does nothing while a message is queued', async () => {
    const t = start()
    await failOnce(t)
    const { end } = t.failed()!
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'Next' })
    await until(() => t.chat().status === 'running')
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'Queued' })
    expect(t.chat().queue).toHaveLength(1)
    t.handle({ type: 'chat.retry', chatId: t.chatId, entry: end })
    expect(t.chat().queue).toHaveLength(1)
    expect(t.users()).toBe(2)
  })

  it('offers Send again after a Stop', async () => {
    const t = start()
    await t.core.refreshEngines()
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'Long job' })
    await until(() => t.chat().status === 'running')
    t.handle({ type: 'chat.interrupt', chatId: t.chatId })
    await until(() => t.chat().status === 'idle')
    const { end } = t.failed()!
    expect(t.chat().entries[end]).toMatchObject({ error: 'Interrupted', errorKind: 'interrupted' })
    t.handle({ type: 'chat.retry', chatId: t.chatId, entry: end })
    await until(() => t.engine.prompts.length === 2)
  })
})

describe('steers', () => {
  it('is sent only while a live session takes steers, so a chat an extension holds after its turn says Queue', async () => {
    // Holds the chat once its turn ends, as the plan's Approve bar does.
    const plan: Extension = {
      id: 'plan-like',
      name: 'Plan',
      description: '',
      enabledByDefault: true,
      onTurnCompleted: (turn, { host }) => host.wait(turn.chat.id, { text: 'Approve the plan?', buttons: [{ id: 'ok', label: 'Approve' }] }),
    }
    const t = start([plan])
    await t.core.refreshEngines()
    const steers = () => t.messages.filter((m) => m.type === 'chat.status').at(-1)
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'Plan it' })
    await until(() => t.chat().status === 'running' && t.chat().steers === true)
    expect(steers()).toMatchObject({ status: 'running', steers: true })

    t.engine.end()
    await until(() => t.chat().status === 'waiting' && t.chat().steers === undefined)
    expect(steers()).toEqual({ type: 'chat.status', chatId: t.chatId, status: 'waiting' })

    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'one more thing', steer: true })
    expect(t.chat().queue.map((q) => q.steering)).toEqual([undefined])
  })
})

describe('failedTurn', () => {
  const at = '2026-11-28T10:00:00.000Z'
  const user = (text: string, midTurn?: true): ChatEntry => ({ at, type: 'user.message', text, ...(midTurn && { midTurn }) })
  const ended = (error?: string): ChatEntry => ({ at, type: 'turn.completed', ...(error && { error }) })

  it('finds the latest turn only when it failed, with the input that started it and its reset time', () => {
    const log: ChatEntry[] = [
      user('go'),
      { at, type: 'turn.started' },
      { at, type: 'limit.reached', message: 'Out', resetsAt: '2026-11-28T18:00:00.000Z' },
      user('steered', true),
      ended('Out of usage'),
    ]
    expect(failedTurn(log)).toEqual({ end: 4, input: 0, resetsAt: '2026-11-28T18:00:00.000Z' })
    expect(failedTurn(log.slice(2), 10)).toBeUndefined()
    expect(failedTurn([...log, user('next')])).toBeUndefined()
    expect(failedTurn([user('go'), ended()])).toBeUndefined()
    expect(failedTurn([user('a'), ended('x'), user('b'), ended('y')])).toEqual({ end: 3, input: 2 })
  })
})

describe('a message the turn ran again with', () => {
  const inputs = (entries: readonly ChatEntry[]) => entries.flatMap((e, at) => (e.type === 'user.message' ? [{ at, text: e.text, again: e.again === true }] : []))
  // Fails twice, then answers: the log holds the message and two copies of it.
  async function failedTwice() {
    const t = start()
    await failOnce(t)
    for (const last of [false, true]) {
      t.handle({ type: 'chat.retry', chatId: t.chatId, entry: t.failed()!.end })
      await until(() => t.chat().status === 'running')
      t.engine.emit({ type: 'text.completed', text: last ? 'Fixed it' : 'Half of it' })
      t.engine.end(last ? {} : { error: 'Overloaded', errorKind: 'overloaded' })
      await until(() => t.chat().status === 'idle')
    }
    return t
  }

  it('is logged as a copy, by Try again and by an extension’s retry, and a new message with the same words isn’t', async () => {
    const t = await failedTwice()
    expect(inputs(t.chat().entries).map((e) => e.again)).toEqual([false, true, true])
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'Fix the build' })
    await until(() => t.chat().status === 'running')
    expect(inputs(t.chat().entries).at(-1)!.again).toBe(false)
  })

  it('is in memory once, with ids where they were, and every try still gets it as its message', async () => {
    const t = await failedTwice()
    const { entries } = t.chat()
    const messages = messagesOf(entries)
    expect(messages.filter((m) => m.text === 'Fix the build')).toHaveLength(1)
    expect(messages.filter((m) => m.text === SENT_AGAIN).map((m) => m.kind)).toEqual(['note', 'note'])
    // As a Kothar from before copies were marked numbers the same log.
    const unmarked = entries.map((e) => (e.type === 'user.message' ? { ...e, again: undefined } : e)) as ChatEntry[]
    expect(messageEntries(entries)).toEqual(messageEntries(unmarked))
    // Two in the last try's prompt: the one in its history and the one it answers. Three before copies were marked.
    expect(t.engine.prompts[2]).toMatch(/New message from the user:\n\nFix the build$/)
    expect(t.engine.prompts[2]!.split('Fix the build')).toHaveLength(3)
  })

  it('is found once, and doesn’t start a page of the chat', async () => {
    const t = await failedTwice()
    const { entries } = t.chat()
    expect(findInChat(entries, 'fix the build').hits).toEqual([{ entry: 0, count: 1 }])
    const last = inputs(entries).at(-1)!.at
    const long: ChatEntry[] = [...entries.slice(0, last + 1), ...Array.from({ length: 95 }, (): ChatEntry => ({ at: entries[last]!.at, type: 'text.completed', text: 'More' }))]
    expect(pageOf(long).from).toBe(0)
  })

  it('goes with the message: deleted, no copy keeps its words on disk', async () => {
    const t = await failedTwice()
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'Thanks' })
    await until(() => t.chat().status === 'running')
    t.engine.end()
    await until(() => t.chat().status === 'idle')
    t.handle({ type: 'chat.deleteMessage', chatId: t.chatId, entry: 0 })
    expect(inputs(t.chat().entries).map((e) => e.text)).toEqual(['Thanks'])
    expect(readFileSync(join(dirs[0]!, 'chats', t.chatId, 'log.jsonl'), 'utf8')).not.toContain('Fix the build')
  })

  it('doesn’t split the reply: deleting it takes what every try said', async () => {
    const t = await failedTwice()
    t.handle({ type: 'chat.deleteMessage', chatId: t.chatId, entry: t.chat().entries.findLastIndex((e) => e.type === 'text.completed') })
    expect(t.chat().entries.some((e) => e.type === 'text.completed')).toBe(false)
    expect(inputs(t.chat().entries)).toHaveLength(3)
  })

  it('edited, it runs once as the new message, with every copy gone', async () => {
    const t = await failedTwice()
    t.handle({ type: 'chat.editMessage', chatId: t.chatId, entry: 0, text: 'Fix the tests' })
    await until(() => t.engine.prompts.length === 4)
    expect(inputs(t.chat().entries).map(({ text, again }) => ({ text, again }))).toEqual([{ text: 'Fix the tests', again: false }])
  })

  it('is still a copy after waiting in the queue while offline', async () => {
    const t = start()
    await failOnce(t)
    const window = () => {}
    t.core.handle({ type: 'connectivity.report', online: false }, window)
    t.handle({ type: 'chat.retry', chatId: t.chatId, entry: t.failed()!.end })
    expect(t.chat().queue).toMatchObject([{ text: 'Fix the build', again: true }])
    expect(JSON.parse(readFileSync(join(dirs[0]!, 'chats', t.chatId, 'queue.json'), 'utf8'))).toMatchObject([{ again: true }])
    t.core.handle({ type: 'connectivity.report', online: true }, window)
    await until(() => t.engine.prompts.length === 2)
    expect(inputs(t.chat().entries).map((e) => e.again)).toEqual([false, true])
  })

  it('shows as a message of its own when the one it copies was deleted while it waited', async () => {
    const t = start()
    await failOnce(t)
    const window = () => {}
    t.core.handle({ type: 'connectivity.report', online: false }, window)
    t.handle({ type: 'chat.retry', chatId: t.chatId, entry: t.failed()!.end })
    t.handle({ type: 'chat.deleteMessage', chatId: t.chatId, entry: 0 })
    t.core.handle({ type: 'connectivity.report', online: true }, window)
    await until(() => t.engine.prompts.length === 2)
    expect(inputs(t.chat().entries)).toMatchObject([{ text: 'Fix the build', again: false }])
  })
})
