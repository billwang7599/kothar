// Deleting, editing or undoing a message in a long chat doesn't hold up everything else (log-rewrite.ts), and is as
// safe as in a short one: the old log or the new one, every entry once and in order, and never told before it's true.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FakeStep } from './adapters/fake.ts'
import type { ChatEntry, ClientMessage, CoreMessage } from './shared.ts'
import { until } from './test-wait.ts'

// The disk: the flush of a long log waits while held, let go (or failed) by the test. largest: the most text written in
// one go; room: how many more writes to a new log fit before the disk is full.
const disk = vi.hoisted(() => ({ held: false, waiting: [] as ((error?: Error) => void)[], largest: 0, room: Infinity, failRename: false }))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  const full = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
  const fsync = ((fd: number, then: (error: Error | null) => void) => {
    const go = (error?: Error) => (error ? then(error) : fs.fsync(fd, then))
    if (disk.held) disk.waiting.push(go)
    else go()
  }) as typeof fs.fsync
  const writeFileSync = ((file: number | string, text: string, ...rest: unknown[]) => {
    if (typeof file === 'number' && text) {
      if (disk.room-- <= 0) throw full()
      disk.largest = Math.max(disk.largest, text.length)
    }
    return (fs.writeFileSync as (...a: unknown[]) => void)(file, text, ...rest)
  }) as typeof fs.writeFileSync
  const renameSync = ((from: string, to: string) => {
    if (disk.failRename && to.endsWith('log.jsonl')) throw full()
    fs.renameSync(from, to)
  }) as typeof fs.renameSync
  const changed = { fsync, writeFileSync, renameSync }
  return { ...fs, default: { ...fs, ...changed }, ...changed }
})
const { openCore } = await import('./core.ts')
const { createFakeAdapter } = await import('./adapters/fake.ts')
const { sandboxingMachine } = await import('./adapters/test-machine.ts')
const { AT_ONCE_BYTES, PIECE_CHARS } = await import('./log-rewrite.ts')

const FULL = () => Object.assign(new Error('ENOSPC: no space left on device, fsync'), { code: 'ENOSPC' })
const letGo = (error?: Error) => disk.waiting.splice(0).forEach((go) => go(error))
const flushing = () => until(() => disk.waiting.length > 0, { timeoutMs: 5000, what: 'the new log to be flushed' })
const cleanups: (() => void | Promise<void>)[] = []
beforeEach(() => void Object.assign(disk, { held: false, waiting: [], largest: 0, room: Infinity, failRename: false }))
afterEach(async () => {
  Object.assign(disk, { held: false, room: Infinity, failRename: false })
  letGo()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const at = '2026-01-01T00:00:00.000Z'
const PAD = 'x'.repeat(4000)
const ID = 'aaaa0001'

// A chat over AT_ONCE_BYTES: rounds of the user's "ask n" and the reply "answer n", all finished. sharedBy: how many
// messages, from "ask 1", carry the one file.
function longChat({ rounds = Math.ceil((AT_ONCE_BYTES * 2.5) / PAD.length), steps = [{ type: 'text.completed', text: 'new reply' }] as FakeStep[], sharedBy = 1 } = {}) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-long-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  const dir = join(garage, 'chats', ID)
  const file = join(dir, 'attachments', 'notes.txt')
  mkdirSync(join(dir, 'attachments'), { recursive: true })
  writeFileSync(file, 'private')
  writeFileSync(join(dir, 'chat.json'), JSON.stringify({ id: ID, name: 'Long', folders: [], files: [], engine: 'fake', archived: false, createdAt: at }))
  const entries = Array.from({ length: rounds }, (_, n): ChatEntry[] => [
    { at, type: 'user.message', text: `ask ${n}.`, ...(n >= 1 && n <= sharedBy && { attachments: [{ name: 'notes.txt', mimeType: 'text/plain', size: 7, path: file }] }) },
    { at, type: 'turn.started' },
    { at, type: 'text.completed', text: `answer ${n}. ${PAD}` },
    { at, type: 'turn.completed' },
  ]).flat()
  const log = join(dir, 'log.jsonl')
  writeFileSync(log, entries.map((e) => JSON.stringify(e) + '\n').join(''))
  const core = openCore({ garage, adapters: [createFakeAdapter(steps, 0)], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [] })
  cleanups.push(() => core.close(true))
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const replies: CoreMessage[] = []
  const handle = (m: ClientMessage) => core.handle(m, (answer) => replies.push(answer)) as unknown as Promise<void>
  void handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  void handle({ type: 'workFolder.set', path: join(garage, 'work') })
  const state = () => core.chats().find((c) => c.id === ID)!
  const onDisk = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as ChatEntry)
  const temps = () => (existsSync(dir) ? readdirSync(dir).filter((name) => name.startsWith('log.jsonl.') && name.endsWith('.tmp')) : [])
  const logged = () => messages.filter((m) => m.type === 'chat.log')
  const text = (e?: ChatEntry) => (e?.type === 'user.message' ? e.text : e?.type)
  const idle = () => until(() => state().status === 'idle', { timeoutMs: 5000, what: 'the chat to be idle' })
  const send = async (said: string) => {
    await core.refreshEngines()
    void handle({ type: 'chat.send', chatId: ID, text: said })
    await until(() => state().status === 'idle' && onDisk().at(-1)?.type === 'turn.completed' && onDisk().some((e) => text(e) === said), { timeoutMs: 5000 })
  }
  const remove = (entry: number) => handle({ type: 'chat.deleteMessage', chatId: ID, entry })
  const edit = (entry: number, said: string) => handle({ type: 'chat.editMessage', chatId: ID, entry, text: said })
  const undo = (entry: number) => handle({ type: 'chat.undoMessage', chatId: ID, entry })
  return { garage, dir, log, file, entries, core, messages, replies, handle, onDisk, temps, logged, text, idle, send, remove, edit, undo, state }
}

describe('deleting a message from a long chat', () => {
  it('writes the log a piece at a time, letting other work run after each', async () => {
    const t = longChat()
    const size = readFileSync(t.log).length
    let breaths = 0
    let over = false
    const breathe = () => {
      if (over) return
      breaths++
      setImmediate(breathe)
    }
    setImmediate(breathe)

    await t.remove(0)
    over = true

    expect(disk.largest).toBeLessThan(PIECE_CHARS + 2 * PAD.length)
    expect(breaths).toBeGreaterThanOrEqual(Math.floor(size / (PIECE_CHARS + 2 * PAD.length)))
    expect(t.onDisk()).toEqual(t.entries.with(0, { at, type: 'entry.removed' }))
    expect(t.temps()).toEqual([])
  })

  it("says it's gone, and deletes its file, only once the new log is on disk", async () => {
    const t = longChat()
    disk.held = true
    const removed = t.remove(4)
    await flushing()

    expect(t.logged()).toEqual([])
    expect(existsSync(t.file)).toBe(true)
    expect(t.onDisk()).toEqual(t.entries)

    letGo()
    await removed
    expect(readFileSync(t.log, 'utf8')).not.toContain('ask 1.')
    expect(t.logged()).toHaveLength(1)
    expect(existsSync(t.file)).toBe(false)
  })

  it('keeps every entry added meanwhile, once and in order, on disk at each moment', async () => {
    const t = longChat()
    disk.held = true
    const removed = t.remove(0)
    await flushing()
    await t.send('meanwhile')
    // A crash now would leave the old log, with the new turn in it.
    const before = t.onDisk()
    expect(before.map(t.text)).toContain('meanwhile')

    letGo()
    await removed
    expect(t.onDisk()).toEqual(before.with(0, { at, type: 'entry.removed' }))
    disk.held = false
    await t.send('after')
    const after = t.onDisk()
    expect(after.slice(0, before.length)).toEqual(before.with(0, { at, type: 'entry.removed' }))
    expect(after.filter((e) => t.text(e) === 'after')).toHaveLength(1)
  })

  it('runs a second delete after the first, and the same one asked twice once', async () => {
    const t = longChat()
    disk.held = true
    const first = t.remove(0)
    const again = t.remove(0)
    const second = t.remove(4)
    await flushing()
    letGo()
    await first
    await again
    expect(t.onDisk()[0]!.type).toBe('entry.removed')
    expect(t.onDisk()[4]!.type).toBe('user.message')
    await flushing()
    letGo()
    await second
    expect(t.onDisk()).toEqual(t.entries.with(0, { at, type: 'entry.removed' }).with(4, { at, type: 'entry.removed' }))
    expect(t.logged()).toHaveLength(2)
  })

  const failures: [string, (t: ReturnType<typeof longChat>) => Promise<void>][] = [
    ['part way through', async (t) => {
      disk.room = 2
      await expect(t.remove(4)).rejects.toThrow(`Nothing was changed. The disk that holds ${t.dir} is full.`)
    }],
    ['as it is flushed', async (t) => {
      disk.held = true
      const removed = t.remove(4)
      const refused = expect(removed).rejects.toThrow('Nothing was changed.')
      await flushing()
      letGo(FULL())
      await refused
    }],
    ['as it takes the old one’s place', async (t) => {
      disk.failRename = true
      await expect(t.remove(4)).rejects.toThrow('Nothing was changed.')
    }],
  ]
  it.each(failures)('changes nothing when the new log fails %s, and works the next time', async (_when, fail) => {
    const t = longChat()
    await fail(t)
    expect(t.onDisk()).toEqual(t.entries)
    expect(t.temps()).toEqual([])
    expect(existsSync(t.file)).toBe(true)
    expect(t.logged()).toEqual([])

    Object.assign(disk, { held: false, room: Infinity, failRename: false })
    await t.remove(4)
    expect(readFileSync(t.log, 'utf8')).not.toContain('ask 1.')
    expect(existsSync(t.file)).toBe(false)
  })

  it('gives up quietly when the chat is deleted meanwhile', async () => {
    const t = longChat()
    disk.held = true
    const removed = t.remove(0)
    await flushing()
    t.handle({ type: 'chat.create', name: 'Another' })
    void t.handle({ type: 'chat.delete', chatId: ID })
    letGo()
    await removed
    expect(existsSync(t.dir)).toBe(false)
    expect(t.logged()).toEqual([])
    expect(t.messages.filter((m) => m.type === 'error')).toEqual([])
  })

  it('is done before Kothar quits', async () => {
    const t = longChat()
    disk.held = true
    const removed = t.remove(0)
    await flushing()
    const closed = t.core.close()
    letGo()
    disk.held = false
    await closed
    await removed
    expect(readFileSync(t.log, 'utf8')).not.toContain('ask 0.')
    expect(t.temps()).toEqual([])
  })

  it('clears a new log a crash cut off, which may hold what is being deleted', async () => {
    const t = longChat()
    appendFileSync(`${t.log}.123.abc.tmp`, JSON.stringify(t.entries[0]) + '\n')
    await t.remove(0)
    expect(t.temps()).toEqual([])
  })
})

describe('editing and undoing in a long chat', () => {
  it('runs the new text once, after the old messages are gone, however often it is sent', async () => {
    const t = longChat()
    await t.core.refreshEngines()
    disk.held = true
    const entry = t.entries.length - 8
    const edits = [t.edit(entry, 'reworded'), t.edit(entry, 'reworded')]
    await flushing()
    expect(t.state().status).toBe('idle')
    letGo()
    disk.held = false
    await Promise.all(edits)
    await until(() => t.onDisk().at(-1)?.type === 'turn.completed', { timeoutMs: 5000 })

    const kept = t.entries.slice(0, entry)
    const log = t.onDisk()
    expect(log.slice(0, entry)).toEqual(kept)
    expect(log.slice(entry, entry + 8).every((e) => e.type === 'entry.removed')).toBe(true)
    expect(log.slice(entry + 8).map((e) => e.type)).toEqual(['user.message', 'turn.started', 'text.completed', 'turn.completed'])
    expect(t.text(log[entry + 8])).toBe('reworded')
  })

  it.each(['edit', 'undo'] as const)('leaves everything as it was when a new message ran before the %s landed', async (kind) => {
    const t = longChat()
    disk.held = true
    const asked = kind === 'edit' ? t.edit(0, 'reworded') : t.undo(0)
    const refused = expect(asked).rejects.toThrow('Nothing was changed: the chat got a new message meanwhile')
    await flushing()
    await t.send('meanwhile')
    const before = t.onDisk()
    letGo()
    await refused
    expect(t.onDisk()).toEqual(before)
    expect(t.replies.filter((m) => m.type === 'chat.undone')).toEqual([])
    expect(t.temps()).toEqual([])
  })

  it("gives an undone message's text back once it's gone from the disk", async () => {
    const t = longChat()
    disk.held = true
    const entry = t.entries.length - 4
    const undone = t.undo(entry)
    await flushing()
    expect(t.replies).toEqual([])
    letGo()
    await undone
    expect(t.replies).toEqual([{ type: 'chat.undone', chatId: ID, text: t.text(t.entries[entry]), attachments: [] }])
    expect(t.onDisk().slice(entry).every((e) => e.type === 'entry.removed')).toBe(true)
  })

  it.each([true, false])('undo deletes the file only once the window has it (its connection dropped meanwhile: %s)', async (dropped) => {
    const t = longChat()
    const id = 'undo-1234'
    disk.held = true
    const first: CoreMessage[] = []
    const second: CoreMessage[] = []
    const undone = t.core.handle({ type: 'chat.undoMessage', chatId: ID, entry: 4, undo: id }, (answer) => first.push(answer))
    await flushing()
    expect(t.state().handedBack).toEqual([id])
    // Connected again while the undo is on its way: it's answered as that lands, on the new connection alone.
    if (dropped) t.core.handle({ type: 'chat.handedBack', chatId: ID, id, saved: false }, (answer) => second.push(answer))
    expect(second).toEqual([])
    letGo()
    await undone
    const answer = [{ kept: id, text: 'ask 1.', attachments: [{ name: 'notes.txt', base64: Buffer.from('private').toString('base64') }] }]
    expect([first, second]).toMatchObject(dropped ? [[], answer] : [answer, []])
    expect(existsSync(t.file)).toBe(true)
    void t.handle({ type: 'chat.handedBack', chatId: ID, id, saved: true })
    expect(existsSync(t.file)).toBe(false)
  })

  it('undo leaves a file an earlier message still uses', async () => {
    const t = longChat({ sharedBy: 2 })
    await t.undo(8)
    expect(t.replies).toMatchObject([{ text: 'ask 2.', attachments: [{ name: 'notes.txt' }] }])
    expect(existsSync(t.file)).toBe(true)
  })

  it('undo asked for twice while it’s on its way answers once', async () => {
    const t = longChat()
    disk.held = true
    const both = [t.undo(4), t.undo(4)]
    await flushing()
    letGo()
    await Promise.all(both)
    expect(t.replies).toHaveLength(1)
  })

  it('keeps the message when Kothar quits before an edit of it landed', async () => {
    const t = longChat()
    disk.held = true
    const refused = expect(t.edit(0, 'reworded')).rejects.toThrow('Kothar is quitting')
    await flushing()
    const closed = t.core.close()
    letGo()
    await refused
    await closed
    expect(t.onDisk()).toEqual(t.entries)
  })
})
