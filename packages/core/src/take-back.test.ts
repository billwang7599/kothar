// × on the user's own waiting message: the window that asked gets its words and files, only once it's out of the queue.
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { EngineEvent } from '@kothar/extension-api'
import { afterEach, expect, it } from 'vitest'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { DEVICE_WAITING_BYTES } from './device-sockets.ts'
import { INLINE_ATTACHMENT_BYTES, type Adapter, type CoreMessage, type Session } from './shared.ts'
import { until } from './test-wait.ts'

const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close(true)))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A running turn on an engine that answers "drop that steer" only when the test says. */
async function running() {
  let emit: (event: EngineEvent) => void = () => {}
  const asked: string[] = []
  const adapter: Adapter = {
    id: 'steer',
    steering: true,
    detect: async () => ({ installed: true, signedIn: true }),
    start(_machine, _options, sessionEmit) {
      emit = sessionEmit
      const session: Session = {
        prompt: () => emit({ type: 'turn.started' }),
        steer: () => {},
        unsteer: (id) => void asked.push(id),
        interrupt: () => emit({ type: 'turn.completed', error: 'Interrupted' }),
        respond() {},
        close() {},
      }
      return session
    },
  }
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-take-back-')))
  dirs.push(garage)
  const core = openCore({ garage, adapters: [adapter], defaultEngine: adapter.id, machine: sandboxingMachine })
  cores.push(core)
  const replies: CoreMessage[] = []
  const window = { open: true }
  const handle = (m: Parameters<Core['handle']>[0]) => core.handle(m, (r) => (window.open ? replies.push(r) : false))
  handle({ type: 'engine.setEnabled', engine: adapter.id, enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  handle({ type: 'chat.create', name: 'Space' })
  const chatId = core.chats().at(-1)!.id
  const chat = () => core.chats().find((c) => c.id === chatId)!
  handle({ type: 'chat.send', chatId, text: 'one' })
  await until(() => chat().status === 'running')
  const back = () => replies.filter((r) => r.type === 'chat.takenBack')
  return { garage, window, handle, chatId, chat, back, asked, emit: (e: EngineEvent) => emit(e) }
}

const file = { name: 'a.txt', mimeType: 'text/plain', base64: Buffer.from('hello').toString('base64') }

it('gives a queued message back with its files, and deletes the queue’s copies once the window has them', async () => {
  const t = await running()
  t.handle({ type: 'chat.send', chatId: t.chatId, text: 'later', attachments: [file] })
  const [queued] = t.chat().queue
  t.handle({ type: 'chat.unqueue', chatId: t.chatId, id: queued!.id, confirms: true })
  expect(t.back()).toEqual([{ type: 'chat.takenBack', chatId: t.chatId, id: queued!.id, kept: queued!.id, text: 'later', attachments: [file] }])
  expect(t.chat().queue).toEqual([])
  expect(existsSync(queued!.attachments![0]!.path)).toBe(true)
  t.handle({ type: 'chat.handedBack', chatId: t.chatId, id: queued!.id, saved: true })
  expect(existsSync(queued!.attachments![0]!.path)).toBe(false)
})

it('gives a big file back as a staged upload, and names one that is gone', async () => {
  const t = await running()
  const big = Buffer.alloc(INLINE_ATTACHMENT_BYTES + 1)
  t.handle({ type: 'chat.send', chatId: t.chatId, text: 'later', attachments: [{ name: 'big.bin', mimeType: 'application/octet-stream', base64: big.toString('base64') }, file] })
  const [queued] = t.chat().queue
  rmSync(queued!.attachments![1]!.path)
  t.handle({ type: 'chat.unqueue', chatId: t.chatId, id: queued!.id })
  expect(t.back()).toMatchObject([{ attachments: [{ name: 'big.bin', uploadId: expect.any(String), size: big.length }], missing: ['a.txt'] }])
})

it('gives many files back as uploads past what a paired device’s connection can hold, none lost', async () => {
  const t = await running()
  const photos = Array.from({ length: 8 }, (_, i) => ({ name: `${i}.jpg`, mimeType: 'image/jpeg', base64: Buffer.alloc(8_000_000, i).toString('base64') }))
  t.handle({ type: 'chat.send', chatId: t.chatId, text: 'later', attachments: photos })
  t.handle({ type: 'chat.unqueue', chatId: t.chatId, id: t.chat().queue[0]!.id })
  const [answer] = t.back()
  expect(JSON.stringify(answer).length).toBeLessThan(DEVICE_WAITING_BYTES)
  const contents = answer!.attachments.map((a) => ('base64' in a ? Buffer.from(a.base64, 'base64') : readFileSync(join(t.garage, 'uploads', a.uploadId))))
  expect(contents.map((c) => [c.length, c[0]])).toEqual(photos.map((_, i) => [8_000_000, i]))
})

it('gives a steered message back only once the engine says it dropped it', async () => {
  const t = await running()
  t.handle({ type: 'chat.send', chatId: t.chatId, text: 'wrong idea', steer: true, attachments: [file] })
  const id = t.chat().queue[0]!.id
  t.handle({ type: 'chat.unqueue', chatId: t.chatId, id })
  expect(t.asked).toEqual([id])
  expect(t.back()).toEqual([])
  t.emit({ type: 'steer.returned', id })
  expect(t.back()).toEqual([{ type: 'chat.takenBack', chatId: t.chatId, id, text: 'wrong idea', attachments: [file] }])
  t.emit({ type: 'turn.completed' })
  await until(() => t.chat().status === 'idle')
  expect(t.back()).toHaveLength(1)
})

it('gives a steered message back, files and all, when the turn ends before the engine answers', async () => {
  const t = await running()
  t.handle({ type: 'chat.send', chatId: t.chatId, text: 'wrong idea', steer: true, attachments: [file] })
  t.handle({ type: 'chat.unqueue', chatId: t.chatId, id: t.chat().queue[0]!.id })
  t.emit({ type: 'turn.completed' })
  await until(() => t.chat().status === 'idle')
  expect(t.back()).toMatchObject([{ text: 'wrong idea', attachments: [file] }])
  expect(t.chat().entries.flatMap((e) => (e.type === 'user.message' ? [e.text] : []))).toEqual(['one'])
})

it('never gives back one the engine took in first', async () => {
  const t = await running()
  t.handle({ type: 'chat.send', chatId: t.chatId, text: 'use y', steer: true })
  const id = t.chat().queue[0]!.id
  t.handle({ type: 'chat.unqueue', chatId: t.chatId, id })
  t.emit({ type: 'steer.landed', id })
  t.emit({ type: 'turn.completed' })
  await until(() => t.chat().status === 'idle')
  expect(t.back()).toEqual([])
  expect(t.chat().entries.flatMap((e) => (e.type === 'user.message' ? [e.text] : []))).toEqual(['one', 'use y'])
})

const big = { name: 'big.bin', mimeType: 'application/octet-stream', base64: Buffer.alloc(INLINE_ATTACHMENT_BYTES + 1).toString('base64') }

/** A waiting message with a file that can't be staged (no uploads folder can be made) and one that reads fine. */
async function withUnstageable(steer: boolean) {
  const t = await running()
  t.handle({ type: 'chat.send', chatId: t.chatId, text: 'look', attachments: [big, file], ...(steer && { steer }) })
  const { id, attachments } = t.chat().queue[0]!
  rmSync(join(t.garage, 'uploads'), { recursive: true, force: true })
  writeFileSync(join(t.garage, 'uploads'), 'in the way')
  t.handle({ type: 'chat.unqueue', chatId: t.chatId, id, confirms: true })
  return { t, id, kept: attachments![0]!.path, given: attachments![1]!.path }
}

it('a queued message’s file that can’t be staged just now stays on disk, and the window hears where', async () => {
  const { t, id, kept, given } = await withUnstageable(false)
  t.handle({ type: 'chat.handedBack', chatId: t.chatId, id, saved: true })
  expect(existsSync(kept)).toBe(true)
  expect(existsSync(given)).toBe(false)
  expect(t.back()).toMatchObject([{ attachments: [file], unread: [{ name: 'big.bin', path: kept }] }])
  expect(t.back()[0]).not.toHaveProperty('missing')
})

it.each(['answers', 'never answers'])('a steered message’s file that can’t be staged stays on disk after the turn, when the engine %s', async (how) => {
  const { t, id, kept, given } = await withUnstageable(true)
  if (how === 'answers') {
    t.emit({ type: 'steer.returned', id })
    t.handle({ type: 'chat.handedBack', chatId: t.chatId, id, saved: true })
  }
  t.emit({ type: 'turn.completed' })
  await until(() => t.chat().status === 'idle')
  if (how === 'never answers') t.handle({ type: 'chat.handedBack', chatId: t.chatId, id, saved: true })
  expect(existsSync(kept)).toBe(true)
  expect(existsSync(given)).toBe(false)
  expect(t.back()).toMatchObject([{ attachments: [file], unread: [{ name: 'big.bin', path: kept }] }])
})

// Root reads everything.
it.skipIf(process.getuid?.() === 0)('a file that can’t be read just now stays on disk, whole', async () => {
  const t = await running()
  t.handle({ type: 'chat.send', chatId: t.chatId, text: 'look', attachments: [file] })
  const { id, attachments } = t.chat().queue[0]!
  const { path } = attachments![0]!
  chmodSync(path, 0)
  t.handle({ type: 'chat.unqueue', chatId: t.chatId, id })
  expect(t.back()).toMatchObject([{ attachments: [], unread: [{ name: 'a.txt', path }] }])
  chmodSync(path, 0o600)
  expect(readFileSync(path, 'utf8')).toBe('hello')
})

it('a file whose folder is gone, with a file in its place, is gone', async () => {
  const t = await running()
  t.handle({ type: 'chat.send', chatId: t.chatId, text: 'look', attachments: [file] })
  const { id, attachments } = t.chat().queue[0]!
  const folder = dirname(attachments![0]!.path)
  rmSync(folder, { recursive: true })
  writeFileSync(folder, '')
  t.handle({ type: 'chat.unqueue', chatId: t.chatId, id })
  expect(t.back()).toMatchObject([{ attachments: [], missing: ['a.txt'] }])
  expect(t.back()[0]).not.toHaveProperty('unread')
  expect(t.chat().queue).toEqual([])
})

it.each([false, true])('with the window gone before the answer, its files stay on disk (steered: %s)', async (steer) => {
  const t = await running()
  t.handle({ type: 'chat.send', chatId: t.chatId, text: 'look', attachments: [file], ...(steer && { steer }) })
  const { id, attachments } = t.chat().queue[0]!
  t.window.open = false
  t.handle({ type: 'chat.unqueue', chatId: t.chatId, id })
  t.emit({ type: 'turn.completed' })
  await until(() => t.chat().status === 'idle')
  expect(t.chat().queue).toEqual([])
  expect(existsSync(attachments![0]!.path)).toBe(true)
})
