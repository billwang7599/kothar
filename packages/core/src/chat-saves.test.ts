// Saving a chat while its files can't be written: what waits, in which order it lands, and what the user is told.
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Chat } from './chat.ts'
import type { ChatEntry, CoreMessage } from './shared.ts'

// Which of a chat's files can't be written now, and every write that landed, in order.
const disk = vi.hoisted(() => ({ full: new Set<string>(), wrote: [] as string[] }))
const writes = vi.hoisted(() => <A extends unknown[]>(file: string, write: (...args: A) => unknown) => (...args: A) => {
  if (disk.full.has(file)) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
  write(...args)
  disk.wrote.push(file)
})
vi.mock('./chat-store.ts', async (original) => {
  const store = await original<typeof import('./chat-store.ts')>()
  return { ...store, appendEntries: writes('log', store.appendEntries), saveChatFile: writes('info', store.saveChatFile) }
})
vi.mock('./queue-store.ts', async (original) => {
  const store = await original<typeof import('./queue-store.ts')>()
  return { ...store, saveQueue: writes('queue', store.saveQueue) }
})
const { openChatSaves, RETRY_SAVES_MS } = await import('./chat-saves.ts')
const { landSaves } = await import('./safe-save.ts')

const dirs: string[] = []
afterEach(() => {
  vi.useRealTimers()
  landSaves()
  disk.full.clear()
  disk.wrote = []
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

const said = (text: string) => ({ at: '2026-01-01T00:00:00.000Z', type: 'user.message', text }) as ChatEntry

function start() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-saves-')))
  dirs.push(dir)
  const chat = { info: { id: 'c1', name: 'Trip' }, dir, entries: [], queue: [] } as unknown as Chat
  const messages: CoreMessage[] = []
  const chats = new Set([chat])
  const saves = openChatSaves({ broadcast: (message) => messages.push(message), chats: () => chats })
  const errors = () => messages.flatMap((m) => (m.type === 'error' ? [m.message] : []))
  const logged = () =>
    existsSync(join(dir, 'log.jsonl')) ? readFileSync(join(dir, 'log.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line).text) : []
  return { ...saves, chat, chats, dir, messages, errors, logged }
}

describe('append', () => {
  it('keeps the entry in memory, on disk and in every window, and writes nothing else', () => {
    const t = start()
    t.append(t.chat, said('hi'))
    expect(t.chat.entries).toEqual([said('hi')])
    expect(t.logged()).toEqual(['hi'])
    expect(t.messages).toEqual([{ type: 'chat.entry', chatId: 'c1', entry: said('hi') }])
    expect(disk.wrote).toEqual(['log'])
  })

  it('keeps going when the log is full, and the next one that works takes the missed ones first, in one write', () => {
    const t = start()
    disk.full.add('log')
    t.append(t.chat, said('one'))
    t.append(t.chat, said('two'))
    expect(t.logged()).toEqual([])
    expect(t.messages.filter((m) => m.type === 'chat.entry')).toHaveLength(2)
    disk.full.clear()
    t.append(t.chat, said('three'))
    expect(t.logged()).toEqual(['one', 'two', 'three'])
    expect(disk.wrote).toEqual(['log'])
    expect(t.chat.unwritten).toBeUndefined()
  })

  it('writes what is behind in order: the queue, then the log, then chat.json', () => {
    const t = start()
    disk.full = new Set(['log', 'info'])
    t.append(t.chat, said('one'))
    t.saveChat(t.chat)
    t.chat.queueUnsaved = true
    disk.full.clear()
    t.append(t.chat, said('two'))
    expect(disk.wrote).toEqual(['queue', 'log', 'info'])
    expect(t.chat).toMatchObject({ unwritten: undefined, infoUnsaved: undefined, queueUnsaved: undefined })
  })

  it("still writes the log when the queue can't be written, and tries the queue again next time", () => {
    const t = start()
    t.chat.queueUnsaved = true
    disk.full.add('queue')
    t.append(t.chat, said('one'))
    expect(t.logged()).toEqual(['one'])
    expect(t.chat.queueUnsaved).toBe(true)
    disk.full.clear()
    t.append(t.chat, said('two'))
    expect(t.chat.queueUnsaved).toBeUndefined()
  })

  it("throws only when the chat's folder is gone, which stops its turn", () => {
    const t = start()
    rmSync(t.dir, { recursive: true })
    expect(() => t.append(t.chat, said('one'))).toThrow('ENOENT')
    expect(t.errors()).toEqual([])
  })
})

describe('what the user is told', () => {
  it('says it once in plain words, and again only after a save works and a later one fails', () => {
    const t = start()
    disk.full.add('log')
    t.append(t.chat, said('one'))
    t.append(t.chat, said('two'))
    expect(t.errors()).toEqual([
      'Your disk is full, so "Trip" isn\'t saved yet. Free some space before you quit, and Kothar saves it by itself.',
    ])
    disk.full.clear()
    t.append(t.chat, said('three'))
    disk.full.add('log')
    t.append(t.chat, said('four'))
    expect(t.errors()).toHaveLength(2)
  })

  it("doesn't count a log that lands as saved while chat.json still can't be", () => {
    const t = start()
    disk.full.add('info')
    t.saveChat(t.chat)
    t.append(t.chat, said('one'))
    t.append(t.chat, said('two'))
    expect(t.logged()).toEqual(['one', 'two'])
    expect(t.errors()).toHaveLength(1)
  })
})

describe('what windows keep on screen', () => {
  const words = (t: ReturnType<typeof start>) => t.messages.flatMap((m) => (m.type === 'unsaved' ? [m.message] : []))
  const another = (t: ReturnType<typeof start>, id: string, name: string) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-saves-')))
    dirs.push(dir)
    const chat = { info: { id, name }, dir, entries: [], queue: [] } as unknown as Chat
    t.chats.add(chat)
    return chat
  }

  it('one notice for every unsaved chat, until the last is saved by a retry', () => {
    vi.useFakeTimers()
    const t = start()
    const [beans, soil] = [another(t, 'c2', 'Beans'), another(t, 'c3', 'Soil')]
    expect(t.unsaved()).toBeUndefined()
    disk.full.add('log')
    t.append(t.chat, said('one'))
    expect(t.unsaved()).toBe('Your disk is full, so "Trip" isn\'t saved yet. Free some space before you quit, and Kothar saves it by itself.')
    t.append(beans, said('one'))
    expect(t.unsaved()).toBe('Your disk is full, so "Trip" and "Beans" aren\'t saved yet. Free some space before you quit, and Kothar saves them by itself.')
    t.append(soil, said('one'))
    expect(t.unsaved()).toContain('"Trip" and 2 more aren\'t saved yet')
    t.chat.info.name = 'Trip to Rome'
    t.append(t.chat, said('renamed'))
    expect(t.unsaved()).toContain('"Trip to Rome" and 2 more')
    // Nothing is sent again while nothing changes.
    t.append(t.chat, said('two'))
    vi.advanceTimersByTime(RETRY_SAVES_MS * 3)
    expect(words(t)).toHaveLength(4)
    disk.full.clear()
    vi.advanceTimersByTime(RETRY_SAVES_MS)
    expect(t.unsaved()).toBeUndefined()
    expect(t.messages.at(-1)).toEqual({ type: 'unsaved' })
  })

  it('an older window gets an error it can show, marked for a newer one to pass over', () => {
    const t = start()
    disk.full.add('log')
    t.append(t.chat, said('one'))
    expect(t.messages.filter((m) => m.type === 'error')).toEqual([{ type: 'error', message: t.unsaved(), unsaved: true }])
  })

  it('any other reason is said as it is', () => {
    const t = start()
    t.chat.infoUnsaved = true
    t.couldntSave(t.chat, Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES', path: '/k/chat.json' }))
    expect(t.unsaved()).toBe(`Couldn't save "Trip": Kothar doesn't have permission to use /k/chat.json. Keep Kothar open: it saves it by itself once it can.`)
  })

  it('a chat deleted while it waited is no longer named', () => {
    vi.useFakeTimers()
    const t = start()
    disk.full.add('log')
    t.append(t.chat, said('one'))
    t.chats.delete(t.chat)
    vi.advanceTimersByTime(RETRY_SAVES_MS)
    expect(t.unsaved()).toBeUndefined()
  })
})

describe('saveChat', () => {
  it('writes chat.json, or marks it behind', () => {
    const t = start()
    disk.full.add('info')
    t.saveChat(t.chat)
    expect(t.chat.infoUnsaved).toBe(true)
    disk.full.clear()
    t.saveChat(t.chat)
    expect(t.chat.infoUnsaved).toBeUndefined()
    expect(JSON.parse(readFileSync(join(t.dir, 'chat.json'), 'utf8'))).toEqual({ id: 'c1', name: 'Trip' })
  })

  it('throws when the folder is gone', () => {
    const t = start()
    rmSync(t.dir, { recursive: true })
    expect(() => t.saveChat(t.chat)).toThrow('ENOENT')
  })

  it("later: says nothing when the chat's folder goes before it lands", () => {
    const t = start()
    t.saveChat(t.chat, { later: true })
    rmSync(t.dir, { recursive: true })
    expect(() => landSaves()).not.toThrow()
    expect(t.errors()).toEqual([])
    expect(t.chat.infoUnsaved).toBeUndefined()
  })
})

describe('saveBehind', () => {
  it('writes what waits in the same order, and nothing when nothing does', () => {
    const t = start()
    t.saveBehind(t.chat)
    expect(disk.wrote).toEqual([])
    t.chat.unwritten = [said('one')]
    t.chat.infoUnsaved = true
    t.chat.queueUnsaved = true
    // Sent from memory already: the old file must not bring it back.
    writeFileSync(join(t.dir, 'queue.json'), '[{"id":"q","text":"sent"}]')
    t.saveBehind(t.chat)
    expect(disk.wrote).toEqual(['queue', 'log', 'info'])
    expect(existsSync(join(t.dir, 'queue.json'))).toBe(false)
  })

  it('never throws, even when the folder is gone', () => {
    const t = start()
    t.chat.unwritten = [said('one')]
    rmSync(t.dir, { recursive: true })
    expect(() => t.saveBehind(t.chat)).not.toThrow()
  })
})

describe('trying again on its own', () => {
  it('saves everything that waits soon after the disk has room, in order, with no new message and no second word to the user', () => {
    vi.useFakeTimers()
    const t = start()
    disk.full = new Set(['queue', 'log', 'info'])
    t.append(t.chat, said('one'))
    t.saveChat(t.chat)
    t.chat.queueUnsaved = true
    vi.advanceTimersByTime(RETRY_SAVES_MS * 10)
    expect(disk.wrote).toEqual([])
    expect(t.errors()).toHaveLength(1)
    disk.full.clear()
    vi.advanceTimersByTime(RETRY_SAVES_MS)
    expect(disk.wrote).toEqual(['queue', 'log', 'info'])
    expect(t.logged()).toEqual(['one'])
    expect(t.errors()).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('saves a queue that alone was behind', () => {
    vi.useFakeTimers()
    const t = start()
    t.chat.queueUnsaved = true
    t.retryLater()
    vi.advanceTimersByTime(RETRY_SAVES_MS)
    expect(t.chat.queueUnsaved).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('says nothing more when only part of it fits on a nearly full disk', () => {
    vi.useFakeTimers()
    const t = start()
    disk.full = new Set(['log', 'info'])
    t.append(t.chat, said('one'))
    t.saveChat(t.chat)
    disk.full.delete('info')
    vi.advanceTimersByTime(RETRY_SAVES_MS * 5)
    expect(t.chat).toMatchObject({ infoUnsaved: undefined, unwritten: [said('one')] })
    expect(t.errors()).toHaveLength(1)
  })

  it('runs no timer while saves work, for a chat deleted since, for one whose folder is gone, or once Kothar quits', () => {
    vi.useFakeTimers()
    const t = start()
    t.append(t.chat, said('one'))
    t.saveChat(t.chat)
    expect(vi.getTimerCount()).toBe(0)

    disk.full.add('log')
    t.append(t.chat, said('two'))
    t.chats.delete(t.chat)
    vi.advanceTimersByTime(RETRY_SAVES_MS)
    expect(vi.getTimerCount()).toBe(0)

    t.chats.add(t.chat)
    t.append(t.chat, said('three'))
    expect(vi.getTimerCount()).toBe(1)
    t.stopRetrying()
    expect(vi.getTimerCount()).toBe(0)
    t.append(t.chat, said('four'))
    expect(vi.getTimerCount()).toBe(0)

    const gone = start()
    gone.append(gone.chat, said('one'))
    rmSync(gone.dir, { recursive: true })
    vi.advanceTimersByTime(RETRY_SAVES_MS)
    expect(vi.getTimerCount()).toBe(0)
  })
})
