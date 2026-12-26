// What was given back to a window (× on a waiting message, Undo) stays with the core until the window says it has it: a
// connection that drops halfway, or a restart in between, neither loses it nor brings it back twice.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineEvent } from '@kothar/extension-api'
import { afterEach, expect, it } from 'vitest'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { INLINE_ATTACHMENT_BYTES, type Adapter, type ClientMessage, type CoreMessage, type Session } from './shared.ts'
import { until } from './test-wait.ts'

const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close(true)))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

type Reply = (message: CoreMessage) => unknown
const file = { name: 'a.txt', mimeType: 'text/plain', base64: Buffer.from('hello').toString('base64') }
const DAY = 24 * 60 * 60 * 1000

/** A chat whose first turn runs until `end`, on a Kothar that can restart. */
async function open() {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-hand-backs-')))
  dirs.push(garage)
  let emit: (event: EngineEvent) => void = () => {}
  const adapter: Adapter = {
    id: 'steer',
    steering: true,
    detect: async () => ({ installed: true, signedIn: true }),
    start(_machine, _options, sessionEmit) {
      emit = sessionEmit
      const session: Session = {
        prompt: () => emit({ type: 'turn.started' }),
        steer: () => {},
        unsteer: () => {},
        interrupt: () => emit({ type: 'turn.completed', error: 'Interrupted' }),
        respond() {},
        close() {},
      }
      return session
    },
  }
  let days = 0
  const start = () => {
    const core = openCore({ garage, adapters: [adapter], defaultEngine: adapter.id, machine: sandboxingMachine, now: () => new Date(Date.now() + days * DAY) })
    cores.push(core)
    return core
  }
  let core = start()
  const heard: CoreMessage[] = []
  // Bytes on their way, which the socket took and a window may never get.
  const window: Reply = (message) => heard.push(message)
  const handle = (message: ClientMessage, to: Reply = window) => core.handle(message, to)
  handle({ type: 'engine.setEnabled', engine: adapter.id, enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  handle({ type: 'chat.create', name: 'Space' })
  const chatId = core.chats().at(-1)!.id
  const chat = () => core.chats().find((c) => c.id === chatId)!
  handle({ type: 'chat.send', chatId, text: 'one', attachments: [file] })
  await until(() => chat().status === 'running')
  const end = async () => {
    emit({ type: 'turn.completed' })
    await until(() => chat().status === 'idle')
  }
  return {
    garage, chatId, chat, heard, handle, end,
    emit: (event: EngineEvent) => emit(event),
    kept: () => join(garage, 'chats', chatId, 'handed-back.json'),
    back: () => heard.filter((m) => m.type === 'chat.takenBack' || m.type === 'chat.undone'),
    say: (id: string, saved: boolean, to?: Reply) => handle({ type: 'chat.handedBack', chatId, id, saved }, to),
    async restart(later = 0) {
      await core.close(true)
      cores.splice(cores.indexOf(core), 1)
      days += later
      core = start()
    },
  }
}
type Kothar = Awaited<ReturnType<typeof open>>

const UNDO = 'undo-1234'
/** Takes a message with a file back either way. confirms: as this Kothar's window does, or as an older one's. */
const WAYS = {
  async '×'(t: Kothar, confirms = true, to?: Reply) {
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'look', attachments: [file] })
    const { id, attachments } = t.chat().queue[0]!
    t.handle({ type: 'chat.unqueue', chatId: t.chatId, id, ...(confirms && { confirms }) }, to)
    await t.end()
    return { id, path: attachments![0]!.path, text: 'look' }
  },
  async Undo(t: Kothar, confirms = true, to?: Reply) {
    await t.end()
    const entry = t.chat().entries.findIndex((e) => e.type === 'user.message')
    const sent = t.chat().entries[entry] as { attachments: { path: string }[] }
    t.handle({ type: 'chat.undoMessage', chatId: t.chatId, entry, ...(confirms && { undo: UNDO }) }, to)
    return { id: UNDO, path: sent.attachments[0]!.path, text: 'one' }
  },
}
const each = it.each(Object.entries(WAYS))

each('%s: a connection that drops before the window has the file gets it again, whole, and then the copy goes', async (_way, take) => {
  const t = await open()
  const { id, path, text } = await take(t)
  expect(existsSync(path)).toBe(true)
  expect(t.chat().handedBack).toEqual([id])
  t.heard.length = 0
  t.say(id, false)
  expect(t.back()).toMatchObject([{ kept: id, text, attachments: [file] }])
  t.say(id, true)
  expect([existsSync(path), existsSync(t.kept())]).toEqual([false, false])
  expect(t.chat().handedBack).toBeUndefined()
  t.say(id, false)
  expect(t.back()).toHaveLength(1)
})

each('%s: a restart before the window has it loses nothing, and it comes back once', async (_way, take) => {
  const t = await open()
  const { id, path, text } = await take(t)
  await t.restart()
  expect(t.chat().handedBack).toEqual([id])
  expect(t.chat().queue).toEqual([])
  t.heard.length = 0
  t.say(id, false)
  expect(t.back()).toMatchObject([{ kept: id, text, attachments: [file] }])
  t.say(id, true)
  await t.restart()
  expect(t.chat().handedBack).toBeUndefined()
  expect(existsSync(path)).toBe(false)
})

each('%s: with the word that it’s saved lost on the way, a second one after a restart still lets the copy go', async (_way, take) => {
  const t = await open()
  const { id, path } = await take(t)
  await t.restart()
  t.say(id, true)
  expect([existsSync(path), t.back().length]).toEqual([false, 1])
})

each('%s: an older window, which never says it has the file, leaves it for 30 days, and none of the words', async (_way, take) => {
  const t = await open()
  const { path } = await take(t, false)
  expect(t.back()).toMatchObject([{ attachments: [file] }])
  expect(t.back()[0]).not.toHaveProperty('kept')
  expect(t.chat().handedBack).toBeUndefined()
  expect(JSON.parse(readFileSync(t.kept(), 'utf8'))).toEqual([{ id: expect.any(String), at: expect.any(String), files: [expect.objectContaining({ path })], ...(_way === 'Undo' && { entry: expect.any(Number) }) }])
  await t.restart(29)
  expect(existsSync(path)).toBe(true)
  await t.restart(2)
  expect([existsSync(path), existsSync(t.kept())]).toEqual([false, false])
})

each('%s: only the window that asked hears it, also the second time', async (_way, take) => {
  const t = await open()
  const asker: CoreMessage[] = []
  const again: CoreMessage[] = []
  const { id } = await take(t, true, (m) => asker.push(m))
  expect([asker.length, t.back().length]).toEqual([1, 0])
  t.say(id, false, (m) => again.push(m))
  expect([asker.length, again.length, t.back().length]).toEqual([1, 1, 0])
})

it('a big file is staged anew each time it’s asked for, from the core’s own copy', async () => {
  const t = await open()
  const big = { name: 'big.bin', mimeType: 'application/octet-stream', base64: Buffer.alloc(INLINE_ATTACHMENT_BYTES + 1, 7).toString('base64') }
  t.handle({ type: 'chat.send', chatId: t.chatId, text: 'look', attachments: [big] })
  const { id } = t.chat().queue[0]!
  t.handle({ type: 'chat.unqueue', chatId: t.chatId, id, confirms: true })
  t.say(id, false)
  t.say(id, true)
  const staged = t.back().flatMap((m) => ('attachments' in m ? m.attachments : [])) as { uploadId: string }[]
  expect(staged).toHaveLength(2)
  for (const { uploadId } of staged) expect(statSync(join(t.garage, 'uploads', uploadId)).size).toBe(INLINE_ATTACHMENT_BYTES + 1)
})

it('a steered message’s file waits for the turn to end, though the window has it: the turn may still say it took it in', async () => {
  const t = await open()
  const steer = () => {
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'use y', steer: true, attachments: [file] })
    const { id, attachments } = t.chat().queue[0]!
    t.handle({ type: 'chat.unqueue', chatId: t.chatId, id, confirms: true })
    t.emit({ type: 'steer.returned', id })
    t.say(id, true)
    return { id, path: attachments![0]!.path }
  }
  const [dropped, landed] = [steer(), steer()]
  expect(t.chat().handedBack).toBeUndefined()
  expect([dropped, landed].map(({ path }) => existsSync(path))).toEqual([true, true])
  t.emit({ type: 'steer.landed', id: landed.id })
  await t.end()
  expect([dropped, landed].map(({ path }) => existsSync(path))).toEqual([false, true])
  expect(existsSync(t.kept())).toBe(false)
})

it.each(['queue', 'log'])('Kothar stopping before the message left the %s leaves it there, files and all, and gives nothing back', async (where) => {
  const t = await open()
  t.handle({ type: 'chat.send', chatId: t.chatId, text: 'look', attachments: [file] })
  const queued = t.chat().queue[0]!
  const entry = t.chat().entries.findIndex((e) => e.type === 'user.message')
  const sent = t.chat().entries[entry] as { attachments: { path: string }[] }
  const files = where === 'queue' ? queued.attachments! : sent.attachments
  // As it is on disk right after hand-backs.ts keep, before the queue or the log is written.
  t.handle({ type: 'chat.editQueued', chatId: t.chatId, id: queued.id, hold: true })
  await t.end()
  const saved = { id: where === 'queue' ? queued.id : UNDO, at: new Date().toISOString(), files, text: 'look', ...(where === 'log' && { entry }) }
  writeFileSync(t.kept(), JSON.stringify([saved]))
  await t.restart(31)
  expect(t.chat().handedBack).toBeUndefined()
  expect(t.chat().queue).toHaveLength(1)
  expect(existsSync(files[0]!.path)).toBe(true)
  expect(existsSync(t.kept())).toBe(false)
})

it('a damaged record is moved aside, and the chat loads', async () => {
  const t = await open()
  await WAYS.Undo(t)
  await t.restart()
  writeFileSync(t.kept(), '{ not json')
  await t.restart()
  expect(t.chat().handedBack).toBeUndefined()
  expect(existsSync(t.kept())).toBe(false)
})

it('an undo whose words can’t be kept changes nothing, and says so', async () => {
  const t = await open()
  await t.end()
  const entry = t.chat().entries.findIndex((e) => e.type === 'user.message')
  // Nothing can be written in its place.
  mkdirSync(join(t.kept(), 'in the way'), { recursive: true })
  expect(() => t.handle({ type: 'chat.undoMessage', chatId: t.chatId, entry, undo: UNDO })).toThrow()
  expect(t.chat().entries[entry]).toMatchObject({ type: 'user.message', text: 'one' })
  expect(t.chat().handedBack).toBeUndefined()
  expect(t.back()).toEqual([])
})
