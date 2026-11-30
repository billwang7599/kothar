import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineEvent } from '@kothar/extension-api'
import { afterEach, expect, it } from 'vitest'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { pageStart } from './history.ts'
import { messagesOf } from './memory.ts'
import { groupStart, runningFrom } from './message-edits.ts'
import { failedTurn, type Adapter, type ChatEntry } from './shared.ts'
import { until } from './test-wait.ts'

const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close(true)))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** An engine whose turns run until the test ends them, recording each prompt. */
function testEngine() {
  const turns: ((event: EngineEvent) => void)[] = []
  const prompts: string[] = []
  const adapter: Adapter = {
    id: 'test',
    detect: async () => ({ installed: true, signedIn: true }),
    start(_machine, _options, emit) {
      return {
        prompt(text) {
          prompts.push(text)
          turns.push(emit)
          emit({ type: 'turn.started' })
        },
        interrupt: () => emit({ type: 'turn.completed', error: 'Interrupted', errorKind: 'interrupted' }),
        respond() {},
        close() {},
      }
    },
  }
  const end = (error?: string) => turns.at(-1)!({ type: 'turn.completed', ...(error && { error }) })
  return { adapter, prompts, end, emit: (event: EngineEvent) => turns.at(-1)!(event) }
}

async function start() {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-queue-')))
  dirs.push(garage)
  const engine = testEngine()
  const core = openCore({ garage, adapters: [engine.adapter], defaultEngine: 'test', machine: sandboxingMachine })
  cores.push(core)
  const handle = (m: Parameters<Core['handle']>[0]) => core.handle(m, () => {})
  handle({ type: 'engine.setEnabled', engine: 'test', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  await core.refreshEngines()
  handle({ type: 'chat.create', name: 'Space' })
  const chatId = core.chats().at(-1)!.id
  const chat = () => core.chats().find((c) => c.id === chatId)!
  const users = () => chat().entries.flatMap((e) => (e.type === 'user.message' ? [e] : []))
  const send = (text: string, attachments?: { name: string; mimeType: string; base64: string }[]) =>
    handle({ type: 'chat.send', chatId, text, ...(attachments && { attachments }) })
  return { core, engine, handle, chatId, chat, users, send }
}

const file = (name: string, text: string) => ({ name, mimeType: 'text/plain', base64: Buffer.from(text).toString('base64') })

/** Sends "first", queues three messages while it runs, then ends the first turn so the queue runs as one turn. */
async function queueThree(t: Awaited<ReturnType<typeof start>>) {
  t.send('first')
  await until(() => t.chat().status === 'running')
  t.send('one')
  t.send('two', [file('two.txt', 'II')])
  t.send('three')
  expect(t.chat().queue.map((q) => q.text)).toEqual(['one', 'two', 'three'])
  t.engine.end()
  await until(() => t.engine.prompts.length === 2)
}

it('logs each queued message as its own user.message at one time, and the engine gets one prompt with all three', async () => {
  const t = await start()
  await queueThree(t)
  const queued = t.users().slice(1)
  expect(queued.map((m) => m.text)).toEqual(['one', 'two', 'three'])
  expect(new Set(queued.map((m) => m.at)).size).toBe(1)
  expect(queued.map((m) => m.attachments?.map((a) => a.name))).toEqual([undefined, ['two.txt'], undefined])
  expect(queued.some((m) => m.midTurn)).toBe(false)
  const prompt = t.engine.prompts[1]!
  expect(prompt.indexOf('one')).toBeLessThan(prompt.indexOf('two'))
  expect(prompt.indexOf('two')).toBeLessThan(prompt.indexOf('three'))
  expect(t.engine.prompts).toHaveLength(2)
})

it('keeps a lone message as one entry and one prompt', async () => {
  const t = await start()
  t.send('just this', [file('a.txt', 'a')])
  await until(() => t.engine.prompts.length === 1)
  expect(t.users()).toHaveLength(1)
  expect(t.users()[0]).toMatchObject({ text: 'just this', attachments: [{ name: 'a.txt' }] })
})

it('remembers each queued message as its own user line', async () => {
  const t = await start()
  await queueThree(t)
  t.engine.end()
  await until(() => t.chat().status === 'idle')
  const users = messagesOf(t.chat().entries).filter((m) => m.kind === 'user').map((m) => m.text)
  expect(users.slice(1)).toEqual(['one', expect.stringContaining('two'), 'three'])
})

it('runs all three again, in order with their attachments, on Try again', async () => {
  const t = await start()
  await queueThree(t)
  t.engine.end('API Error: 529 Overloaded')
  await until(() => t.chat().status === 'idle')
  const failed = failedTurn(t.chat().entries)!
  expect(t.chat().entries[failed.input]).toMatchObject({ type: 'user.message', text: 'three' })
  t.handle({ type: 'chat.retry', chatId: t.chatId, entry: failed.end })
  await until(() => t.engine.prompts.length === 3)
  const again = t.users().slice(4)
  expect(again.map((m) => m.text)).toEqual(['one', 'two', 'three'])
  expect(again[1]!.attachments?.map((a) => a.name)).toEqual(['two.txt'])
  expect(new Set(again.map((m) => m.at)).size).toBe(1)
  expect(t.engine.prompts[2]).toContain('three')
})

it('editing one message of a queued group runs the group again from its start, up to the edited one', async () => {
  const t = await start()
  await queueThree(t)
  t.engine.end()
  await until(() => t.chat().status === 'idle')
  const two = t.chat().entries.findIndex((e) => e.type === 'user.message' && e.text === 'two')
  t.handle({ type: 'chat.editMessage', chatId: t.chatId, entry: two, text: 'two, better' })
  await until(() => t.engine.prompts.length === 3)
  const live = t.users().map((m) => m.text)
  expect(live).toEqual(['first', 'one', 'two, better'])
  const [, one, edited] = t.users()
  expect(one!.at).toBe(edited!.at)
  expect(edited!.attachments?.map((a) => a.name)).toEqual(['two.txt'])
  expect(t.engine.prompts[2]).toContain('one')
  expect(t.engine.prompts[2]).toContain('two, better')
})

it('counts the whole group as the running turn, so an earlier message of it cannot be deleted mid-turn', async () => {
  const t = await start()
  await queueThree(t)
  const one = t.chat().entries.findIndex((e) => e.type === 'user.message' && e.text === 'one')
  expect(() => t.handle({ type: 'chat.deleteMessage', chatId: t.chatId, entry: one })).toThrow('still running')
})

const user = (at: string, text: string, midTurn?: true): ChatEntry => ({ at, type: 'user.message', text, ...(midTurn && { midTurn }) })
const reply = (at: string): ChatEntry => ({ at, type: 'text.completed', text: 'ok' })

it('finds a group’s start past removed entries, but never past a steered message or a reply', () => {
  const log: ChatEntry[] = [user('t0', 'a'), reply('t0'), user('t1', 'b'), { at: 't1', type: 'entry.removed' }, user('t1', 'c'), user('t1', 'd', true)]
  expect(groupStart(log, 4)).toBe(2)
  expect(groupStart(log, 2)).toBe(2)
  expect(groupStart(log, 5)).toBe(5)
  expect(runningFrom({ entries: log, status: 'running', held: false } as never)).toBe(2)
})

it('keeps a queued group on one history page', () => {
  const filler = Array.from({ length: 150 }, (_, i): ChatEntry => ({ at: `f${i}`, type: 'tool.completed', toolId: `${i}`, output: '', isError: false }))
  const log: ChatEntry[] = [user('t0', 'a'), ...filler.slice(0, 49), user('t1', 'b'), user('t1', 'c'), ...filler.slice(49)]
  const start = pageStart(log, log.length)
  expect(log[start]).toMatchObject({ text: 'b' })
})
