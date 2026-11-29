import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineEvent, Extension } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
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
