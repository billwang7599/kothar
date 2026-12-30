// A sent message that waits in the queue again (tried again, or edited) and × on it: no words and no file the chat still
// shows are lost. And undoing or editing one steered into a turn, which leaves that turn as finished as it was.
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineEvent } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import type { Adapter, ChatEntry, CoreMessage } from './shared.ts'
import { until } from './test-wait.ts'

const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close(true)))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const picture = { name: 'shot.png', mimeType: 'image/png', base64: Buffer.from('pixels').toString('base64') }

/** One space on an engine whose turns run until the test ends them, and which takes steers in at once. */
async function start(garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-waiting-again-')))) {
  const again = dirs.includes(garage)
  if (!again) dirs.push(garage)
  const turns: ((event: EngineEvent) => void)[] = []
  const adapter: Adapter = {
    id: 'test',
    steering: true,
    detect: async () => ({ installed: true, signedIn: true }),
    start: (_machine, _options, emit) => ({
      prompt() {
        turns.push(emit)
        emit({ type: 'turn.started' })
      },
      steer: (id) => emit({ type: 'steer.landed', id }),
      interrupt: () => emit({ type: 'turn.completed', error: 'Interrupted' }),
      respond() {},
      close() {},
    }),
  }
  const core = openCore({ garage, adapters: [adapter], defaultEngine: 'test', machine: sandboxingMachine })
  cores.push(core)
  const replies: CoreMessage[] = []
  const window = (reply: CoreMessage) => void replies.push(reply)
  const handle = (m: Parameters<Core['handle']>[0]) => core.handle(m, window)
  if (!again) {
    handle({ type: 'engine.setEnabled', engine: 'test', enabled: true })
    handle({ type: 'workFolder.set', path: join(garage, 'work') })
    await core.refreshEngines()
    handle({ type: 'chat.create', name: 'Space' })
  }
  const chatId = core.chats().find((c) => c.name === 'Space')!.id
  const chat = () => core.chats().find((c) => c.id === chatId)!
  const online = (on: boolean) => handle({ type: 'connectivity.report', online: on })
  const running = async (count: number) => until(() => turns.length === count)
  const end = async (event: Partial<Extract<EngineEvent, { type: 'turn.completed' }>> = {}) => {
    turns.at(-1)!({ type: 'text.completed', text: 'a reply' })
    turns.at(-1)!({ type: 'turn.completed', ...event })
    await until(() => chat().status !== 'running')
  }
  const entryOf = (text: string) => chat().entries.findIndex((e) => e.type === 'user.message' && e.text === text)
  const pathOf = (text: string) => (chat().entries[entryOf(text)] as Extract<ChatEntry, { type: 'user.message' }>).attachments![0]!.path
  const cancel = (text: string) => handle({ type: 'chat.unqueue', chatId, id: chat().queue.find((q) => q.text === text)!.id, confirms: true })
  const takenBack = () => replies.filter((r) => r.type === 'chat.takenBack')
  return { garage, core, handle, chatId, chat, online, running, end, entryOf, pathOf, cancel, takenBack }
}

describe('× on a message that waits to be tried again', () => {
  /** A picture whose turn failed, tried again while offline, so a copy of its message waits. */
  async function waitingRetry() {
    const t = await start()
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'What is this?', attachments: [picture] })
    await t.running(1)
    await t.end({ error: 'boom', errorKind: 'other' })
    const path = t.pathOf('What is this?')
    t.online(false)
    t.handle({ type: 'chat.retry', chatId: t.chatId, entry: t.chat().entries.findLastIndex((e) => e.type === 'turn.completed') })
    expect(t.chat().queue).toMatchObject([{ text: 'What is this?', again: true }])
    return { ...t, path }
  }

  it('keeps the picture of the message still in the chat', async () => {
    const t = await waitingRetry()
    t.cancel('What is this?')
    expect(t.chat().queue).toEqual([])
    expect(t.pathOf('What is this?')).toBe(t.path)
    expect(existsSync(t.path)).toBe(true)
  })

  it('deletes the picture once no message in the chat has it either', async () => {
    const t = await waitingRetry()
    t.handle({ type: 'chat.deleteMessage', chatId: t.chatId, entry: t.entryOf('What is this?') })
    expect(existsSync(t.path)).toBe(true)
    t.cancel('What is this?')
    expect(existsSync(t.path)).toBe(false)
  })
})

describe('× on an edited message that waits', () => {
  it('gives its words and picture back', async () => {
    const t = await start()
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'short', attachments: [picture] })
    await t.running(1)
    await t.end()
    t.online(false)
    t.handle({ type: 'chat.editMessage', chatId: t.chatId, entry: t.entryOf('short'), text: 'long carefully edited wording' })
    t.cancel('long carefully edited wording')
    expect(t.takenBack()).toMatchObject([{ text: 'long carefully edited wording', attachments: [picture] }])
    expect(t.chat().queue).toEqual([])
  })

  it('gives back the message sent in one turn with it, which waits again too', async () => {
    const t = await start()
    t.online(false)
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'one', attachments: [picture] })
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'two' })
    t.online(true)
    await t.running(1)
    await t.end()
    t.online(false)
    t.handle({ type: 'chat.editMessage', chatId: t.chatId, entry: t.entryOf('two'), text: 'two, edited' })
    expect(t.chat().queue.map((q) => q.text)).toEqual(['one', 'two, edited'])
    t.cancel('one')
    expect(t.takenBack()).toMatchObject([{ text: 'one', attachments: [picture] }])
  })
})

describe('a message steered into a turn that finished', () => {
  async function steeredIn() {
    const t = await start()
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'build it' })
    await t.running(1)
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'in blue', steer: true })
    await t.end()
    expect(t.chat().entries[t.entryOf('in blue')]).toMatchObject({ midTurn: true })
    return t
  }
  const restarted = async (t: Awaited<ReturnType<typeof start>>) => {
    await t.core.close()
    return start(t.garage)
  }
  const ends = (entries: readonly ChatEntry[]) => entries.filter((e) => e.type === 'turn.completed')

  it('undone, leaves the turn finished after a restart, not cut off', async () => {
    const t = await steeredIn()
    t.handle({ type: 'chat.undoMessage', chatId: t.chatId, entry: t.entryOf('in blue') })
    expect(t.entryOf('in blue')).toBe(-1)
    const again = await restarted(t)
    expect(ends(again.chat().entries)).toEqual([expect.not.objectContaining({ error: expect.anything() })])
  })

  it('undone with a later turn after it, takes that turn whole', async () => {
    const t = await steeredIn()
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'and a logo' })
    await t.running(2)
    await t.end({ error: 'boom', errorKind: 'other' })
    t.handle({ type: 'chat.undoMessage', chatId: t.chatId, entry: t.entryOf('in blue') })
    const again = await restarted(t)
    expect(again.chat().entries.map((e) => e.type).filter((type) => type !== 'entry.removed')).toEqual(['user.message', 'turn.started', 'turn.completed'])
    expect(ends(again.chat().entries)).toEqual([expect.not.objectContaining({ error: expect.anything() })])
  })

  it('edited while offline, leaves the turn finished after a restart, with the edit waiting', async () => {
    const t = await steeredIn()
    t.online(false)
    t.handle({ type: 'chat.editMessage', chatId: t.chatId, entry: t.entryOf('in blue'), text: 'in green' })
    const again = await restarted(t)
    expect(ends(again.chat().entries)).toEqual([expect.not.objectContaining({ error: expect.anything() })])
    expect(again.chat().queue.map((q) => q.text)).toEqual(['in green'])
  })
})
