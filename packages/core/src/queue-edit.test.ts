// Editing a queued message where it waits (protocol.ts chat.editQueued, turn-queue.ts editQueued): its text changes in
// place, its files and place stay, and while a window has it open the queue waits, even once the turn ends or Kothar
// restarts, so it never goes half-edited or in its old wording.
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineEvent, Extension, ExtensionHost } from '@kothar/extension-api'
import { afterEach, expect, it } from 'vitest'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { QUEUE_FILE } from './queue-store.ts'
import type { Adapter, CoreMessage } from './shared.ts'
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
  const end = () => turns.at(-1)!({ type: 'turn.completed' })
  return { adapter, prompts, end }
}

async function start(garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-queue-edit-'))), chatName?: string) {
  if (!dirs.includes(garage)) dirs.push(garage)
  const engine = testEngine()
  let host: ExtensionHost | undefined
  const extension: Extension = { id: 'test', name: 'Test', description: '', enabledByDefault: true, onChatCreated: (_chat, context) => void (host = context.host) }
  const core = openCore({ garage, adapters: [engine.adapter], defaultEngine: 'test', machine: sandboxingMachine, extensions: [extension] })
  cores.push(core)
  // What each window hears back: window 1 and window 2 are two connections to the same core.
  const heard: CoreMessage[][] = [[], []]
  const handle = (m: Parameters<Core['handle']>[0], window = 0) => core.handle(m, (reply) => void heard[window]!.push(reply))
  handle({ type: 'engine.setEnabled', engine: 'test', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  await core.refreshEngines()
  if (!chatName) handle({ type: 'chat.create', name: 'Space' })
  const chatId = core.chats().find((c) => c.name === (chatName ?? 'Space'))!.id
  const chat = () => core.chats().find((c) => c.id === chatId)!
  const users = () => chat().entries.flatMap((e) => (e.type === 'user.message' ? [e] : []))
  const send = (text: string, attachments?: { name: string; mimeType: string; base64: string }[]) =>
    handle({ type: 'chat.send', chatId, text, ...(attachments && { attachments }) })
  const queued = (text: string) => chat().queue.find((q) => q.text === text)!
  const edit = (id: string, more: { text?: string; hold?: boolean }, window = 0) => handle({ type: 'chat.editQueued', chatId, id, ...more }, window)
  return { garage, core, engine, handle, heard, chatId, chat, users, send, queued, edit, host: () => host! }
}

const file = (name: string, text: string) => ({ name, mimeType: 'text/plain', base64: Buffer.from(text).toString('base64') })

/** Sends "first" and queues one, two (with a file) and three while it runs. */
async function queueThree(t: Awaited<ReturnType<typeof start>>) {
  t.send('first')
  await until(() => t.chat().status === 'running')
  t.send('one')
  t.send('two', [file('two.txt', 'II')])
  t.send('three')
  expect(t.chat().queue.map((q) => q.text)).toEqual(['one', 'two', 'three'])
}

it('saves new text in place, keeping its place, its file and its mark as the user’s, and the edit lands in the turn', async () => {
  const t = await start()
  await queueThree(t)
  const two = t.queued('two')
  expect(two.byUser).toBe(true)
  t.edit(two.id, { hold: true })
  t.edit(two.id, { text: 'two, said better' })
  expect(t.chat().queue.map((q) => q.text)).toEqual(['one', 'two, said better', 'three'])
  const saved = t.chat().queue[1]!
  expect(saved).toMatchObject({ id: two.id, byUser: true, attachments: [{ name: 'two.txt' }] })
  expect(saved.editing).toBeUndefined()
  expect(t.heard[0]).toContainEqual({ type: 'chat.queueEdited', chatId: t.chatId, id: two.id })
  t.engine.end()
  await until(() => t.engine.prompts.length === 2)
  expect(t.engine.prompts[1]).toContain('two, said better')
  expect(t.engine.prompts[1]).not.toMatch(/two\n/)
  expect(t.users().map((u) => u.text)).toEqual(['first', 'one', 'two, said better', 'three'])
  expect(t.users()[2]!.attachments?.map((a) => a.name)).toEqual(['two.txt'])
})

it('holds the whole queue while one is open, when the turn ends, and sends the saved wording once it’s saved', async () => {
  const t = await start()
  await queueThree(t)
  const one = t.queued('one')
  t.edit(one.id, { hold: true })
  expect(t.queued('one').editing).toBe(true)
  t.engine.end()
  await until(() => t.chat().status === 'idle')
  // Nothing went: neither the old wording nor the rest without it.
  expect(t.engine.prompts).toHaveLength(1)
  expect(t.chat().queue.map((q) => q.text)).toEqual(['one', 'two', 'three'])
  // A message sent meanwhile waits behind it too, rather than going alone.
  t.send('four')
  expect(t.engine.prompts).toHaveLength(1)
  expect(t.chat().queue.map((q) => q.text)).toEqual(['one', 'two', 'three', 'four'])
  t.edit(one.id, { text: 'one, edited' })
  await until(() => t.engine.prompts.length === 2)
  expect(t.users().map((u) => u.text)).toEqual(['first', 'one, edited', 'two', 'three', 'four'])
  expect(t.chat().queue).toEqual([])
})

it('Cancel lets the held queue go as it was', async () => {
  const t = await start()
  await queueThree(t)
  const two = t.queued('two')
  t.edit(two.id, { hold: true })
  t.engine.end()
  await until(() => t.chat().status === 'idle')
  expect(t.engine.prompts).toHaveLength(1)
  t.edit(two.id, {})
  await until(() => t.engine.prompts.length === 2)
  expect(t.users().map((u) => u.text)).toEqual(['first', 'one', 'two', 'three'])
})

it('removing the message being edited lets the rest go', async () => {
  const t = await start()
  await queueThree(t)
  const two = t.queued('two')
  t.edit(two.id, { hold: true })
  t.engine.end()
  await until(() => t.chat().status === 'idle')
  t.handle({ type: 'chat.unqueue', chatId: t.chatId, id: two.id })
  await until(() => t.engine.prompts.length === 2)
  expect(t.users().map((u) => u.text)).toEqual(['first', 'one', 'three'])
})

it('a save after it was sent (from another window) is refused to the window that made it, and nothing changes', async () => {
  const t = await start()
  await queueThree(t)
  const one = t.queued('one')
  // Window 2 sees it go before window 1's hold lands: the turn ends and the queue runs.
  t.engine.end()
  await until(() => t.engine.prompts.length === 2)
  t.edit(one.id, { text: 'too late' }, 0)
  expect(t.heard[0]).toContainEqual({ type: 'chat.queueEdited', chatId: t.chatId, id: one.id, error: 'That message was already sent or removed' })
  expect(t.heard[1]!.some((m) => m.type === 'chat.queueEdited')).toBe(false)
  expect(t.users().map((u) => u.text)).toEqual(['first', 'one', 'two', 'three'])
  // A cancel that finds it gone has nothing to say.
  const before = t.heard[0]!.length
  t.edit(one.id, {})
  expect(t.heard[0]).toHaveLength(before)
})

it('two windows: both see it held and saved, and the second window’s save wins over the first’s if it comes later', async () => {
  const t = await start()
  await queueThree(t)
  const three = t.queued('three')
  const broadcasts: CoreMessage[] = []
  t.core.onMessage((m) => void broadcasts.push(m))
  t.edit(three.id, { hold: true }, 0)
  t.edit(three.id, { hold: true }, 1)
  t.edit(three.id, { text: 'from window one' }, 0)
  t.edit(three.id, { text: 'from window two' }, 1)
  expect(t.queued('from window two').id).toBe(three.id)
  expect(t.heard[0]).toContainEqual({ type: 'chat.queueEdited', chatId: t.chatId, id: three.id })
  expect(t.heard[1]).toContainEqual({ type: 'chat.queueEdited', chatId: t.chatId, id: three.id })
  // Every window (and the phone) hears it held, then saved.
  const queues = broadcasts.flatMap((m) => (m.type === 'chat.queue' ? [m.queue.find((q) => q.id === three.id)] : []))
  expect(queues.some((q) => q?.editing)).toBe(true)
  expect(queues.at(-1)).toMatchObject({ text: 'from window two' })
  expect(queues.at(-1)?.editing).toBeUndefined()
})

it('refuses empty text on a message without files, but keeps a file-only one', async () => {
  const t = await start()
  await queueThree(t)
  const one = t.queued('one')
  t.edit(one.id, { text: '   ' })
  expect(t.heard[0]).toContainEqual(expect.objectContaining({ type: 'chat.queueEdited', id: one.id, error: expect.stringMatching(/needs words or a file/) }))
  expect(t.queued('one')).toBeDefined()
  const two = t.queued('two')
  t.edit(two.id, { text: '' })
  expect(t.chat().queue[1]).toMatchObject({ id: two.id, text: '', attachments: [{ name: 'two.txt' }] })
})

it('only the user’s own messages can be edited: not an agent’s, a subagent’s report or another space’s', async () => {
  const t = await start()
  await queueThree(t)
  // Such a message waits in the same queue without byUser (here as a quit left it on disk).
  const file = join(t.garage, 'chats', t.chatId, QUEUE_FILE)
  await t.core.close(true)
  cores.splice(cores.indexOf(t.core), 1)
  writeFileSync(file, JSON.stringify([{ id: 'agent1', text: 'from an agent' }, { id: 'mine', text: 'mine', byUser: true }]))
  const again = await start(t.garage, 'Space')
  again.edit('agent1', { text: 'rewritten' })
  expect(again.heard[0]).toContainEqual(expect.objectContaining({ type: 'chat.queueEdited', id: 'agent1', error: 'Only messages you queued can be edited' }))
  again.edit('agent1', { hold: true })
  expect(again.queued('from an agent').editing).toBeUndefined()
  // Holding and saving the user's own one is fine; the idle chat then sends both, in order.
  again.edit('mine', { hold: true })
  again.edit('mine', { text: 'mine, edited' })
  await until(() => again.engine.prompts.length === 1)
  expect(again.engine.prompts[0]).toMatch(/from an agent[\s\S]*mine, edited/)
})

it('a restart mid-edit keeps it held, saved on disk, and Save after the restart sends the new wording', async () => {
  const t = await start()
  await queueThree(t)
  const two = t.queued('two')
  t.edit(two.id, { hold: true })
  const saved = JSON.parse(readFileSync(join(t.garage, 'chats', t.chatId, QUEUE_FILE), 'utf8')) as { id: string; editing?: true }[]
  expect(saved.find((q) => q.id === two.id)?.editing).toBe(true)
  await t.core.close(true)
  cores.splice(cores.indexOf(t.core), 1)

  const again = await start(t.garage, 'Space')
  again.core.resume()
  await until(() => again.chat().queue.length === 3)
  // Nothing went on its own after the restart.
  expect(again.engine.prompts).toHaveLength(0)
  expect(again.queued('two')).toMatchObject({ id: two.id, editing: true, byUser: true })
  again.edit(two.id, { text: 'two, after the restart' })
  await until(() => again.engine.prompts.length === 1)
  expect(again.users().slice(-3).map((u) => u.text)).toEqual(['one', 'two, after the restart', 'three'])
})

it('a quote and the files stay with it through hold, Cancel and Save, and the queue keeps its order', async () => {
  const t = await start()
  t.send('first')
  await until(() => t.chat().status === 'running')
  t.send('one')
  t.send('> an earlier reply\n\nwhy this?', [file('q.txt', 'Q')])
  t.send('three')
  const quoted = t.chat().queue[1]!
  // Cancel: exactly as it was, same place, same file.
  t.edit(quoted.id, { hold: true })
  t.edit(quoted.id, {})
  expect(t.chat().queue[1]).toEqual({ ...quoted })
  // Save: the quote the user kept stays, and so does the file.
  t.edit(quoted.id, { hold: true })
  t.edit(quoted.id, { text: '> an earlier reply\n\nwhy not?' })
  expect(t.chat().queue[1]!.id).toBe(quoted.id)
  expect(t.chat().queue.map((q) => q.text)).toEqual(['one', '> an earlier reply\n\nwhy not?', 'three'])
  expect(t.chat().queue[1]!.attachments).toEqual(quoted.attachments)
  t.engine.end()
  await until(() => t.engine.prompts.length === 2)
  expect(t.users().map((u) => u.text)).toEqual(['first', 'one', '> an earlier reply\n\nwhy not?', 'three'])
  expect(t.users()[2]!.attachments?.map((a) => a.name)).toEqual(['q.txt'])
})

/** Queues three, opens "two" to edit and lets the turn end: an idle chat, held. */
async function heldIdle() {
  const t = await start()
  await queueThree(t)
  const { id } = t.queued('two')
  t.edit(id, { hold: true })
  t.engine.end()
  await until(() => t.chat().status === 'idle')
  expect(t.engine.prompts).toHaveLength(1)
  return { ...t, id }
}

it('a subagent’s report to an idle chat that is held waits behind the edit, and goes with it', async () => {
  const t = await heldIdle()
  t.host().createChat({ parentId: t.chatId, name: 'Helper', task: 'Count' })
  await until(() => t.engine.prompts.length === 2)
  t.engine.end()
  await until(() => t.chat().queue.length === 4)
  expect(t.chat().status).toBe('idle')
  expect(t.chat().queue.at(-1)!.report?.name).toBe('Helper')
  expect(t.queued('two').editing).toBe(true)
  t.edit(t.id, { text: 'two, edited' })
  await until(() => t.engine.prompts.length === 3)
  expect(t.engine.prompts[2]).toContain('two, edited')
  expect(t.chat().queue).toEqual([])
})

it('archived mid-edit it keeps its queue; unarchived it is still held and marked, and Cancel lets it go', async () => {
  const t = await heldIdle()
  t.handle({ type: 'chat.create', name: 'Another' })
  t.handle({ type: 'chat.archive', chatId: t.chatId, archived: true })
  // Saving while it's archived changes the words and starts nothing.
  t.edit(t.id, { text: 'two, edited' })
  expect(t.queued('two, edited').editing).toBeUndefined()
  t.edit(t.id, { hold: true })
  expect(t.engine.prompts).toHaveLength(1)
  t.handle({ type: 'chat.archive', chatId: t.chatId, archived: false })
  expect(t.engine.prompts).toHaveLength(1)
  expect(t.queued('two, edited').editing).toBe(true)
  t.edit(t.id, {})
  await until(() => t.engine.prompts.length === 2)
  expect(t.users().map((u) => u.text)).toEqual(['first', 'one', 'two, edited', 'three'])
})

it('deleted mid-edit, a late Save or Cancel starts nothing', async () => {
  const t = await heldIdle()
  t.handle({ type: 'chat.create', name: 'Another' })
  t.handle({ type: 'chat.delete', chatId: t.chatId })
  expect(t.chat()).toBeUndefined()
  expect(() => t.edit(t.id, { text: 'too late' })).toThrow('Unknown chat')
  expect(() => t.edit(t.id, {})).toThrow('Unknown chat')
  expect(t.engine.prompts).toHaveLength(1)
})

it('Stop mid-edit ends the turn and the queue stays held', async () => {
  const t = await start()
  await queueThree(t)
  const { id } = t.queued('two')
  t.edit(id, { hold: true })
  t.handle({ type: 'chat.interrupt', chatId: t.chatId })
  await until(() => t.chat().status === 'idle')
  expect(t.engine.prompts).toHaveLength(1)
  expect(t.chat().queue.map((q) => q.text)).toEqual(['one', 'two', 'three'])
  t.edit(id, {})
  await until(() => t.engine.prompts.length === 2)
})

it('offline and back mid-edit it stays held; saved while offline, it goes once back', async () => {
  const t = await heldIdle()
  // One window: the core tells its reports apart by its socket's reply.
  const socket = () => {}
  const online = (on: boolean) => t.core.handle({ type: 'connectivity.report', online: on }, socket)
  online(false)
  online(true)
  expect(t.engine.prompts).toHaveLength(1)
  expect(t.queued('two').editing).toBe(true)
  online(false)
  t.edit(t.id, { text: 'two, edited' })
  expect(t.engine.prompts).toHaveLength(1)
  online(true)
  await until(() => t.engine.prompts.length === 2)
  expect(t.engine.prompts[1]).toContain('two, edited')
})
