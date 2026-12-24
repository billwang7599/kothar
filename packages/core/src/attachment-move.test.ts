// Pictures and files sent in a chat still open after the main folder moves (restored on another Mac, copied, renamed):
// they're logged by full path, and are found in the chat's attachments folder as it is now. Only a file the chat sent
// is served, and only from there.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineEvent } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { attachmentHere } from './attachment-paths.ts'
import { openCore, type Core } from './core.ts'
import { readQueue } from './queue-store.ts'
import { startServer } from './server.ts'
import { failedTurn, type Adapter, type Attachment } from './shared.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

// An engine whose turns run until the test ends them; it keeps every prompt.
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
  const end = (event: Omit<Extract<EngineEvent, { type: 'turn.completed' }>, 'type'> = {}) => turns.at(-1)!({ type: 'turn.completed', ...event })
  return { adapter, prompts, end }
}

const parent = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-moved-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function open(garage: string) {
  const engine = testEngine()
  const core = openCore({ garage, adapters: [engine.adapter], defaultEngine: 'test', machine: sandboxingMachine })
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    await core.close(true)
  }
  cleanups.push(close)
  const handle = (m: Parameters<Core['handle']>[0]) => core.handle(m, () => {})
  return { core, engine, handle, close, chat: (id: string) => core.chats().find((c) => c.id === id)! }
}

// The chat's folder, relative to the main folder: the one whose attachments hold the file.
const chatFolderOf = (garage: string, file: string) => {
  const found = readdirSync(garage, { recursive: true, encoding: 'utf8' }).find((path) => path.endsWith(join('attachments', file)))!
  return found.slice(0, -join('attachments', file).length - 1)
}

const upload = (name: string, mimeType: string, text: string) => ({ name, mimeType, base64: Buffer.from(text).toString('base64') })

describe('after the main folder moves', () => {
  it('serves a sent picture again, refuses a file that was never sent, and Try again sends where the file is now', async () => {
    const root = parent()
    const before = join(root, 'Kothar')
    const a = open(before)
    a.handle({ type: 'engine.setEnabled', engine: 'test', enabled: true })
    a.handle({ type: 'workFolder.set', path: join(root, 'work') })
    await a.core.refreshEngines()
    a.handle({ type: 'chat.create', name: 'Space' })
    const id = a.core.chats().at(-1)!.id
    a.handle({ type: 'chat.send', chatId: id, text: 'Look', attachments: [upload('pic.png', 'image/png', 'png bytes'), upload('notes.txt', 'text/plain', 'notes')] })
    await until(() => a.chat(id).status === 'running')
    a.engine.end({ error: 'API Error: 529 Overloaded', errorKind: 'overloaded' })
    await until(() => a.chat(id).status === 'idle')
    const chatDir = chatFolderOf(before, 'pic.png')
    await a.close()

    const after = join(root, 'Kothar moved')
    renameSync(before, after)
    const movedChatDir = join(after, chatDir)
    const files = join(movedChatDir, 'attachments')
    expect(existsSync(join(files, 'pic.png'))).toBe(true)
    // A file in the folder that no message sent.
    writeFileSync(join(files, 'never-sent.txt'), 'private')

    const b = open(after)
    await b.core.refreshEngines()
    const token = 'test-token-0123456789'
    const server = await startServer({ core: b.core, port: 0, uiOrigin: 'http://localhost:4318', token })
    cleanups.push(() => server.close())
    const get = (file: string) => fetch(`http://127.0.0.1:${server.port}/chats/${id}/attachments/${file}?token=${token}`)

    const picture = await get('pic.png')
    expect(picture.status).toBe(200)
    expect(await picture.text()).toBe('png bytes')
    expect((await get('notes.txt')).status).toBe(200)
    expect(b.core.attachment(id, 'pic.png')?.path).toBe(join(files, 'pic.png'))
    for (const file of ['never-sent.txt', '..%2Fchat.json', 'chat.json', 'log.jsonl']) {
      expect((await get(file)).status, file).toBe(404)
    }
    for (const file of ['..', '.', '../chat.json', 'never-sent.txt']) expect(b.core.attachment(id, file), file).toBeUndefined()
    // The log keeps what it said: nothing is rewritten.
    expect(readFileSync(join(movedChatDir, 'log.jsonl'), 'utf8')).toContain(join(before, chatDir, 'attachments', 'pic.png'))

    const failed = failedTurn(b.chat(id).entries)!
    b.handle({ type: 'chat.retry', chatId: id, entry: failed.end })
    await until(() => b.engine.prompts.length === 1)
    // The message sent again names the file where it is now. (The history before it still quotes the log as written.)
    expect(b.engine.prompts[0]!.split('Turn ended early').at(-1)).toContain(`Attached files:\n- ${join(files, 'pic.png')} (image/png)`)
    expect(b.engine.prompts[0]!.split('Turn ended early').at(-1)).not.toContain(`${before}/`)
  })

  it('sends a message queued before the move with its files where they are now, and logs it so', async () => {
    const root = parent()
    const before = join(root, 'Kothar')
    const a = open(before)
    a.handle({ type: 'engine.setEnabled', engine: 'test', enabled: true })
    a.handle({ type: 'workFolder.set', path: join(root, 'work') })
    await a.core.refreshEngines()
    a.handle({ type: 'chat.create', name: 'Space' })
    const id = a.core.chats().at(-1)!.id
    a.handle({ type: 'chat.send', chatId: id, text: 'First' })
    await until(() => a.chat(id).status === 'running')
    a.handle({ type: 'chat.send', chatId: id, text: 'Queued', attachments: [upload('pic.png', 'image/png', 'png bytes')] })
    await until(() => a.chat(id).queue.length === 1)
    const chatDir = chatFolderOf(before, 'pic.png')
    await a.close()

    const after = join(root, 'Elsewhere')
    renameSync(before, after)
    const files = join(after, chatDir, 'attachments')
    const b = open(after)
    await b.core.refreshEngines()
    // Kothar quit with the turn stopped, so the queue waits for the next message and goes with it.
    expect(b.chat(id).queue[0]!.attachments![0]!.path).toBe(join(files, 'pic.png'))
    b.handle({ type: 'chat.send', chatId: id, text: 'Now' })
    await until(() => b.engine.prompts.some((p) => p.includes('Queued')))
    const sent = b.engine.prompts.find((p) => p.includes('Queued'))!
    expect(sent).toContain(join(files, 'pic.png'))
    expect(sent).not.toContain(`${before}/`)
    const logged = b.chat(id).entries.findLast((e) => e.type === 'user.message' && e.text === 'Queued')
    expect(logged).toMatchObject({ attachments: [{ path: join(files, 'pic.png') }] })
  })
})

describe('undo and delete after the main folder moves', () => {
  async function movedWithPicture() {
    const root = parent()
    const before = join(root, 'Kothar')
    const a = open(before)
    a.handle({ type: 'engine.setEnabled', engine: 'test', enabled: true })
    a.handle({ type: 'workFolder.set', path: join(root, 'work') })
    await a.core.refreshEngines()
    a.handle({ type: 'chat.create', name: 'Space' })
    const id = a.core.chats().at(-1)!.id
    a.handle({ type: 'chat.send', chatId: id, text: 'Look', attachments: [upload('pic.png', 'image/png', 'png bytes')] })
    await until(() => a.chat(id).status === 'running')
    a.engine.end()
    await until(() => a.chat(id).status === 'idle')
    const chatDir = chatFolderOf(before, 'pic.png')
    await a.close()
    const after = join(root, 'Moved')
    renameSync(before, after)
    const b = open(after)
    const entry = b.chat(id).entries.findIndex((e) => e.type === 'user.message')
    return { b, id, entry, file: join(after, chatDir, 'attachments', 'pic.png') }
  }

  it('Undo gives the message back with its picture', async () => {
    const { b, id, entry } = await movedWithPicture()
    let reply: unknown
    b.core.handle({ type: 'chat.undoMessage', chatId: id, entry, requestId: 'u1' } as never, (m) => (reply = m))
    expect(reply).toMatchObject({ type: 'chat.undone', text: 'Look', attachments: [{ name: 'pic.png', base64: Buffer.from('png bytes').toString('base64') }] })
  })

  it('deleting the message deletes its file', async () => {
    const { b, id, entry, file } = await movedWithPicture()
    expect(existsSync(file)).toBe(true)
    b.handle({ type: 'chat.deleteMessage', chatId: id, entry })
    expect(existsSync(file)).toBe(false)
  })
})

describe('attachmentHere', () => {
  const file: Attachment = { name: 'pic.png', path: '/old/Kothar/chats/abc/attachments/pic.png', mimeType: 'image/png', size: 9 }

  it("puts a file logged in an old attachments folder in this one, and leaves one already here or elsewhere", () => {
    expect(attachmentHere('/new/chats/abc/attachments', file).path).toBe('/new/chats/abc/attachments/pic.png')
    const here = { ...file, path: '/new/chats/abc/attachments/pic.png' }
    expect(attachmentHere('/new/chats/abc/attachments', here)).toBe(here)
    const other = { ...file, path: '/Users/me/Desktop/pic.png' }
    expect(attachmentHere('/new/chats/abc/attachments', other)).toBe(other)
  })

  it('reads a saved queue with its files where they are now', () => {
    const dir = parent()
    mkdirSync(join(dir, 'attachments'))
    writeFileSync(join(dir, 'queue.json'), JSON.stringify([{ id: 'q1', text: 'Queued', attachments: [file] }, { id: 'q2', text: 'Plain' }]))
    const [first, second] = readQueue(dir)
    expect(first!.attachments![0]!.path).toBe(join(dir, 'attachments', 'pic.png'))
    expect(second).toEqual({ id: 'q2', text: 'Plain' })
  })
})
