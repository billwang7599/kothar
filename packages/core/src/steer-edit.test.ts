// Editing a message steered into the running turn (turn-queue.ts editQueued): it's asked back from the engine first,
// held only once the engine says it dropped it, and goes into the same turn again when the edit closes. Taken in
// first, it counts as sent. Nothing is ever handed over twice.
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineEvent } from '@kothar/extension-api'
import { afterEach, expect, it } from 'vitest'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { createFakeAdapter, type FakeStep } from './adapters/fake.ts'
import { openCore, type Core } from './core.ts'
import { QUEUE_FILE } from './queue-store.ts'
import type { Adapter, CoreMessage, Session } from './shared.ts'
import { until } from './test-wait.ts'

const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close(true)))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/**
 * An engine that answers only when the test says. has: the messages it holds and hasn't taken in, in the order it got
 * them. land takes them in; answer settles what it was asked to give back, as Claude Code does.
 */
function testEngine({ canUnsteer = true } = {}) {
  let emit: (event: EngineEvent) => void = () => {}
  let has: { id: string; text: string }[] = []
  let asked: string[] = []
  const got: string[] = []
  const prompts: string[] = []
  const adapter: Adapter = {
    id: 'steer',
    steering: true,
    detect: async () => ({ installed: true, signedIn: true }),
    start(_machine, _options, sessionEmit) {
      emit = sessionEmit
      const session: Session = {
        prompt(text) {
          has = []
          asked = []
          prompts.push(text)
          emit({ type: 'turn.started' })
        },
        steer(id, text) {
          if (has.some((s) => s.id === id)) throw new Error('steered twice')
          has.push({ id, text })
          got.push(text)
        },
        interrupt: () => emit({ type: 'turn.completed', error: 'Interrupted', errorKind: 'interrupted' }),
        respond() {},
        close() {},
      }
      if (canUnsteer) session.unsteer = (id) => void asked.push(id)
      return session
    },
  }
  const land = () => {
    for (const { id } of has.splice(0)) emit({ type: 'steer.landed', id })
  }
  const answer = () => {
    for (const id of asked.splice(0)) {
      if (!has.some((s) => s.id === id)) continue
      has = has.filter((s) => s.id !== id)
      emit({ type: 'steer.returned', id })
    }
  }
  return { adapter, land, answer, end: () => emit({ type: 'turn.completed' }), has: () => has.map((s) => s.text), got, prompts, asked: () => asked }
}

async function start(adapter: Adapter, garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-steer-edit-')))) {
  const again = dirs.includes(garage)
  if (!again) dirs.push(garage)
  const core = openCore({ garage, adapters: [adapter], defaultEngine: adapter.id, machine: sandboxingMachine })
  cores.push(core)
  // Two windows: two connections to the same core.
  const heard: CoreMessage[][] = [[], []]
  const handle = (m: Parameters<Core['handle']>[0], window = 0) => core.handle(m, (reply) => void heard[window]!.push(reply))
  handle({ type: 'engine.setEnabled', engine: adapter.id, enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  await core.refreshEngines()
  if (!again) handle({ type: 'chat.create', name: 'Space' })
  const chatId = core.chats().find((c) => c.name === 'Space')!.id
  const chat = () => core.chats().find((c) => c.id === chatId)!
  const users = () => chat().entries.flatMap((e) => (e.type === 'user.message' ? [e.text] : []))
  const send = (text: string, steer = false, attachments?: { name: string; mimeType: string; base64: string }[]) =>
    handle({ type: 'chat.send', chatId, text, steer, ...(attachments && { attachments }) })
  const queued = (text: string) => chat().queue.find((q) => q.text === text)!
  const edit = (id: string, more: { text?: string; hold?: boolean }, window = 0) => handle({ type: 'chat.editQueued', chatId, id, ...more }, window)
  return { garage, core, handle, heard, chatId, chat, users, send, queued, edit, texts: () => chat().queue.map((q) => q.text) }
}

const file = { name: 'notes.txt', mimeType: 'text/plain', base64: Buffer.from('n').toString('base64') }

/** A running turn with each text steered into it. */
async function steered(...texts: string[]) {
  const engine = testEngine()
  const t = await start(engine.adapter)
  t.send('first')
  await until(() => t.chat().status === 'running')
  for (const text of texts) t.send(text, true)
  return { ...t, engine }
}

it('is held only once the engine gave it back, and Save puts the new words into the same turn, with its file and place', async () => {
  const t = await steered()
  t.send('later')
  t.send('use x', true, [file])
  const { id } = t.queued('use x')
  t.edit(id, { hold: true })
  // Asked for, not yet given back: still marked as with the engine.
  expect(t.engine.asked()).toEqual([id])
  expect(t.queued('use x')).toMatchObject({ steering: true, editing: true })
  t.engine.answer()
  const held = t.queued('use x')
  expect(held).toMatchObject({ id, editing: true, resteer: true, attachments: [{ name: 'notes.txt' }] })
  expect(held.steering).toBeUndefined()
  expect(held.takeBack).toBeUndefined()
  // The agent goes on without it.
  t.engine.land()
  expect(t.users()).toEqual(['first'])
  t.edit(id, { text: 'use y' })
  expect(t.heard[0]).toContainEqual({ type: 'chat.queueEdited', chatId: t.chatId, id })
  expect(t.queued('use y')).toMatchObject({ id, steering: true, takeBack: true, attachments: [{ name: 'notes.txt' }] })
  expect(t.queued('use y').editing).toBeUndefined()
  expect(t.texts()).toEqual(['use y', 'later'])
  expect(t.engine.has()).toEqual([expect.stringMatching(/use y[\s\S]*notes\.txt/)])
  t.engine.land()
  expect(t.users()).toEqual(['first', 'use y'])
  expect(t.engine.prompts).toHaveLength(1)
})

it('Cancel puts the original into the turn again, also when it comes before the engine answered', async () => {
  const t = await steered('use x')
  const { id } = t.queued('use x')
  t.edit(id, { hold: true })
  t.engine.answer()
  t.edit(id, {})
  expect(t.engine.has()).toEqual(['use x'])
  expect(t.queued('use x')).toMatchObject({ id, steering: true, takeBack: true })

  t.edit(id, { hold: true })
  t.edit(id, {})
  expect(t.engine.got).toEqual(['use x', 'use x'])
  t.engine.answer()
  expect(t.engine.has()).toEqual(['use x'])
  expect(t.queued('use x').resteer).toBeUndefined()
  t.engine.land()
  expect(t.users()).toEqual(['first', 'use x'])
})

it('keeps its place: the steers after it follow it into the turn', async () => {
  const t = await steered('one', 'two', 'three')
  const { id } = t.queued('one')
  t.edit(id, { hold: true })
  t.engine.answer()
  expect(t.engine.has()).toEqual(['two', 'three'])
  t.edit(id, { text: 'one, edited' })
  t.engine.answer()
  expect(t.engine.has()).toEqual(['one, edited', 'two', 'three'])
  expect(t.texts()).toEqual(['one, edited', 'two', 'three'])
  expect(t.chat().queue.every((q) => q.steering && q.takeBack && !q.resteer)).toBe(true)
  t.engine.land()
  expect(t.users()).toEqual(['first', 'one, edited', 'two', 'three'])
})

it('a steer the engine took in while the ones after an edit were asked back stays in, once', async () => {
  const t = await steered('one', 'two')
  const { id } = t.queued('one')
  t.edit(id, { hold: true })
  t.engine.answer()
  t.edit(id, { text: 'one, edited' })
  t.engine.land()
  t.engine.answer()
  expect(t.users()).toEqual(['first', 'two', 'one, edited'])
  expect(t.chat().queue).toEqual([])
  expect(t.engine.has()).toEqual([])
})

it('the engine took it in first: it counts as sent as it was, and the edit is refused', async () => {
  const t = await steered('use x')
  const { id } = t.queued('use x')
  t.edit(id, { hold: true })
  t.engine.land()
  t.engine.answer()
  expect(t.chat().queue).toEqual([])
  t.edit(id, { text: 'use y' })
  expect(t.heard[0]).toContainEqual({ type: 'chat.queueEdited', chatId: t.chatId, id, error: 'That message was already sent or removed' })
  t.engine.end()
  await until(() => t.chat().status === 'idle')
  expect(t.users()).toEqual(['first', 'use x'])
  expect(t.engine.got).toEqual(['use x'])
  expect(t.engine.prompts).toHaveLength(1)
})

it.each([
  ['ends', true],
  ['ends', false],
  ['is stopped', true],
  ['is stopped', false],
] as const)('the turn %s mid-edit (given back: %s): it stays held with the rest, in order, and Save sends them as the queue does', async (how, answered) => {
  const t = await steered('one', 'two')
  t.send('later')
  const { id } = t.queued('one')
  t.edit(id, { hold: true })
  if (answered) t.engine.answer()
  if (how === 'ends') t.engine.end()
  else t.handle({ type: 'chat.interrupt', chatId: t.chatId })
  await until(() => t.chat().status === 'idle')
  expect(t.engine.prompts).toHaveLength(1)
  expect(t.texts()).toEqual(['one', 'two', 'later'])
  expect(t.chat().queue.some((q) => q.steering || q.resteer || q.takeBack)).toBe(false)
  expect(t.queued('one').editing).toBe(true)
  t.edit(id, { text: 'one, edited' })
  await until(() => t.engine.prompts.length === 2)
  expect(t.users()).toEqual(['first', 'one, edited', 'two', 'later'])
  expect(t.chat().queue).toEqual([])
})

it('saved while the turn is stopping, it waits for it and goes as the queue does', async () => {
  const engine = testEngine()
  const start_ = engine.adapter.start
  // Stop asked, not yet done.
  engine.adapter.start = (...args) => ({ ...start_(...args), interrupt() {} })
  const t = await start(engine.adapter)
  t.send('first')
  await until(() => t.chat().status === 'running')
  t.send('use x', true)
  const { id } = t.queued('use x')
  t.edit(id, { hold: true })
  engine.answer()
  t.handle({ type: 'chat.interrupt', chatId: t.chatId })
  expect(t.chat().status).toBe('stopping')
  t.edit(id, { text: 'use y' })
  expect(engine.has()).toEqual([])
  expect(t.chat().queue).toEqual([{ id, text: 'use y', byUser: true, typedAt: expect.any(String) }])
  engine.end()
  await until(() => engine.prompts.length === 2)
  expect(t.users()).toEqual(['first', 'use y'])
})

it.each([true, false])('a restart mid-edit (given back: %s) keeps it held, and Save then sends the new words once', async (answered) => {
  const t = await steered('use x')
  const { id } = t.queued('use x')
  t.edit(id, { hold: true })
  if (answered) t.engine.answer()
  expect(JSON.parse(readFileSync(join(t.garage, 'chats', t.chatId, QUEUE_FILE), 'utf8'))).toMatchObject([{ id, editing: true }])
  await t.core.close(true)
  cores.splice(cores.indexOf(t.core), 1)

  const engine = testEngine()
  const again = await start(engine.adapter, t.garage)
  again.core.resume()
  await until(() => again.chat().status === 'idle')
  expect(engine.prompts).toHaveLength(0)
  expect(again.chat().queue).toEqual([{ id, text: 'use x', byUser: true, typedAt: expect.any(String), editing: true }])
  again.edit(id, { text: 'use y' })
  await until(() => engine.prompts.length === 1)
  expect(again.users().slice(-1)).toEqual(['use y'])
})

it('two windows: a second one opening it asks nothing more, the first save goes in, and a stale save is refused', async () => {
  const t = await steered('use x')
  const { id } = t.queued('use x')
  t.edit(id, { hold: true }, 0)
  t.engine.answer()
  t.edit(id, { hold: true }, 1)
  expect(t.engine.asked()).toEqual([])
  t.edit(id, { text: 'from window one' }, 0)
  t.edit(id, { text: 'from window two' }, 1)
  expect(t.heard[0]).toContainEqual({ type: 'chat.queueEdited', chatId: t.chatId, id })
  expect(t.heard[1]).toContainEqual(expect.objectContaining({ type: 'chat.queueEdited', id, error: expect.stringMatching(/with the engine/) }))
  expect(t.engine.has()).toEqual(['from window one'])
})

it('× drops it, file and all, while it is held and while it is being given back', async () => {
  const t = await steered()
  t.send('use x', true, [file])
  const held = t.queued('use x')
  t.edit(held.id, { hold: true })
  t.engine.answer()
  t.handle({ type: 'chat.unqueue', chatId: t.chatId, id: held.id, confirms: true })
  expect(t.chat().queue).toEqual([])
  t.handle({ type: 'chat.handedBack', chatId: t.chatId, id: held.id, saved: true })
  expect(existsSync(held.attachments![0]!.path)).toBe(false)

  t.send('use z', true)
  const { id } = t.queued('use z')
  t.edit(id, { hold: true })
  t.handle({ type: 'chat.unqueue', chatId: t.chatId, id })
  t.engine.answer()
  expect(t.chat().queue).toEqual([])
  t.engine.end()
  await until(() => t.chat().status === 'idle')
  expect(t.users()).toEqual(['first'])
  expect(t.engine.prompts).toHaveLength(1)
})

it('steers sent while one is open go straight in, after it once it’s saved', async () => {
  const t = await steered('one')
  const { id } = t.queued('one')
  t.edit(id, { hold: true })
  t.engine.answer()
  t.send('two', true)
  expect(t.engine.has()).toEqual(['two'])
  expect(t.texts()).toEqual(['one', 'two'])
  t.edit(id, { text: 'one, edited' })
  t.engine.answer()
  expect(t.engine.has()).toEqual(['one, edited', 'two'])
})

it('an engine that can’t give one back refuses the edit and nothing changes', async () => {
  const engine = testEngine({ canUnsteer: false })
  const t = await start(engine.adapter)
  t.send('first')
  await until(() => t.chat().status === 'running')
  t.send('use x', true)
  const before = t.chat().queue
  t.edit(before[0]!.id, { hold: true })
  expect(t.heard[0]).toContainEqual(expect.objectContaining({ type: 'chat.queueEdited', error: expect.stringMatching(/already with the engine/) }))
  expect(t.chat().queue).toEqual(before)
})

it('works on the fake engine, which gives it back at once', async () => {
  const bash = { toolId: 't1', name: 'Bash', kind: 'shell', summary: 'ls', input: { command: 'ls' } } as const
  const script: FakeStep[] = [{ type: 'tool.started', ...bash }, { type: 'permission', ...bash, output: 'a' }, { type: 'text.completed', text: 'Done' }]
  const t = await start(createFakeAdapter(script, 0, { steering: true }))
  t.send('first')
  await until(() => t.chat().status === 'waiting')
  t.send('use x', true)
  const { id } = t.queued('use x')
  t.edit(id, { hold: true })
  expect(t.queued('use x')).toMatchObject({ editing: true, resteer: true })
  t.edit(id, { text: 'use y' })
  const request = t.chat().entries.find((e) => e.type === 'permission.requested')
  if (request?.type !== 'permission.requested') throw new Error('no request')
  t.handle({ type: 'permission.respond', chatId: t.chatId, requestId: request.requestId, allow: true })
  await until(() => t.chat().status === 'idle')
  expect(t.users()).toEqual(['first', 'use y'])
})
