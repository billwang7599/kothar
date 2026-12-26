// The core's small saved files when they're damaged or can't be read: nothing in them is written over, and the chat says
// where the old file is when the user would miss what it held.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { HELD_FILE, readHeld, saveHeld } from './held-store.ts'
import { QUEUE_FILE, readQueue, saveQueue } from './queue-store.ts'
import { openRemoteAccess, SEEN_FILE } from './remote-access.ts'
import type { ChatEntry } from './shared.ts'
import { readReplied, saveReplied } from './space-messages.ts'
import { publishedPorts, PUBLISHED_FILE, savePublishedPorts } from './tailscale.ts'

const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(cores.splice(0).map((core) => core.close(true)))
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})
const tempDir = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-stores-')))
  dirs.push(dir)
  return dir
}
const asides = (file: string) =>
  readdirSync(dirname(file)).filter((name) => name.startsWith(`${basename(file)}.damaged-`)).toSorted().map((name) => join(dirname(file), name))
const root = process.getuid?.() === 0

const CUT = '[{"id":"q1","text":"rename the hea'
// Each store by its file: a file of the wrong shape, reading it, and a save after that.
const stores = [
  { file: QUEUE_FILE, wrong: '{"id":"q1"}', read: (dir: string) => readQueue(dir), empty: [], save: (dir: string) => saveQueue(dir, [{ id: 'n', text: 'new' }]) },
  { file: 'space-replies.json', wrong: '{"at":5}', read: readReplied, empty: undefined, save: (dir: string) => saveReplied(dir, { at: 'x', sent: [] }) },
  { file: PUBLISHED_FILE, wrong: '{"corePorts":"4317"}', read: publishedPorts, empty: [], save: (dir: string) => savePublishedPorts(dir, [4317]) },
  { file: HELD_FILE, wrong: '{"waits":[]}', read: (dir: string) => readHeld(dir), empty: undefined, save: (dir: string) => saveHeld(dir, { waits: { r: { text: 't', buttons: [], keep: true } } }) },
]

describe.each(stores)('$file', ({ file: name, wrong, read, empty, save }) => {
  it.each([['cut off', CUT], ['valid JSON of the wrong shape', wrong], ['empty', '']])('%s: moved aside, readable by the user only, before a save takes its place', (_, text) => {
    const dir = tempDir()
    const file = join(dir, name)
    writeFileSync(file, text)
    expect(read(dir)).toEqual(empty)
    save(dir)
    expect(asides(file)).toHaveLength(1)
    expect(readFileSync(asides(file)[0]!, 'utf8')).toBe(text)
    expect(statSync(asides(file)[0]!).mode & 0o777).toBe(0o600)
    expect(read(dir)).not.toEqual(empty)
  })

  it('damaged twice in the same moment: both are kept', () => {
    vi.useFakeTimers({ now: new Date('2026-12-26T00:00:00Z') })
    const dir = tempDir()
    const file = join(dir, name)
    for (const text of ['{one', '{two']) {
      writeFileSync(file, text)
      read(dir)
    }
    expect(asides(file).map((aside) => readFileSync(aside, 'utf8')).toSorted()).toEqual(['{one', '{two'])
  })
})

it.skipIf(root).each(stores.filter((s) => s.file !== HELD_FILE))('$file that can’t be read just now is left alone, not written over or moved', ({ file: name, read, empty, save }) => {
  const dir = tempDir()
  const file = join(dir, name)
  save(dir)
  const was = readFileSync(file, 'utf8')
  chmodSync(file, 0)
  expect(read(dir)).toEqual(empty)
  expect(() => save(dir)).toThrow(`can't read ${file}`)
  if (name === QUEUE_FILE) saveQueue(dir, [])
  if (name === PUBLISHED_FILE) savePublishedPorts(dir, [])
  chmodSync(file, 0o600)
  expect(readFileSync(file, 'utf8')).toBe(was)
  expect(asides(file)).toEqual([])
})

it('keeps the whole messages of a queue with a damaged one in it, and the file as it was', () => {
  const dir = tempDir()
  const file = join(dir, QUEUE_FILE)
  const text = JSON.stringify([{ id: 'a', text: 'fine' }, { id: 'b', words: 'mine' }, { id: 'c', text: 'x', attachments: 'no' }, { id: 'd', text: 'y', report: {} }])
  writeFileSync(file, text)
  const told: string[] = []
  expect(readQueue(dir, (t) => told.push(t))).toEqual([{ id: 'a', text: 'fine' }])
  expect(readFileSync(asides(file)[0]!, 'utf8')).toBe(text)
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([{ id: 'a', text: 'fine' }])
  expect(told).toEqual([expect.stringContaining(asides(file)[0]!)])
})

it('devices-seen.json: a damaged one is moved aside', () => {
  const garage = tempDir()
  const file = join(garage, SEEN_FILE)
  writeFileSync(file, '[1')
  openRemoteAccess({ garage, app: '0', name: 'here' }).issue('Phone')
  expect(asides(file)).toHaveLength(1)
})

describe('a chat', () => {
  const at = '2026-01-01T00:00:00.000Z'
  const start = (garage: string) => {
    const core = openCore({ garage, adapters: [createFakeAdapter([{ type: 'text.completed', text: 'Done' }], 0)], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [] })
    cores.push(core)
    return core
  }
  const space = (garage: string, id: string, more: object = {}) => {
    const dir = join(garage, 'chats', id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'chat.json'), JSON.stringify({ id, name: id, folders: [], files: [], engine: 'fake', archived: false, createdAt: at, ...more }))
    const log = [{ at, type: 'user.message', text: 'hi' }, { at, type: 'text.completed', text: 'Hello' }, { at, type: 'turn.completed' }] as ChatEntry[]
    writeFileSync(join(dir, 'log.jsonl'), log.map((e) => JSON.stringify(e) + '\n').join(''))
    return dir
  }
  const notes = (core: Core, id: string) => core.chats().find((c) => c.id === id)!.entries.flatMap((e) => (e.type === 'extension.note' ? [e.text] : []))

  it('with a damaged queue opens, says where the old file is, once, and leaves the others alone', async () => {
    const garage = tempDir()
    const file = join(space(garage, 'aaaa0001'), QUEUE_FILE)
    space(garage, 'bbbb0002')
    writeFileSync(file, CUT)
    const core = start(garage)
    expect(notes(core, 'aaaa0001')).toEqual([expect.stringContaining(asides(file)[0]!)])
    expect(notes(core, 'bbbb0002')).toEqual([])
    await core.close(true)
    expect(notes(start(garage), 'aaaa0001')).toHaveLength(1)
    expect(readFileSync(asides(file)[0]!, 'utf8')).toBe(CUT)
  })

  it.skipIf(root)('with a queue that can’t be read opens, says so once, and has its messages back at a later start', async () => {
    const garage = tempDir()
    const file = join(space(garage, 'aaaa0001'), QUEUE_FILE)
    writeFileSync(file, JSON.stringify([{ id: 'q1', text: 'mine', byUser: true }]))
    chmodSync(file, 0)
    for (let i = 0; i < 2; i++) {
      const core = start(garage)
      expect(notes(core, 'aaaa0001')).toEqual([expect.stringContaining(file)])
      await core.close(true)
    }
    chmodSync(file, 0o600)
    expect(start(garage).chats().find((c) => c.id === 'aaaa0001')!.queue).toMatchObject([{ text: 'mine' }])
  })

  it('whose saved pause was damaged says it won’t go on by itself', () => {
    const garage = tempDir()
    const file = join(space(garage, 'aaaa0001'), HELD_FILE)
    writeFileSync(file, '{"waits":{"reconnect":{"te')
    const core = start(garage)
    expect(core.chats().find((c) => c.id === 'aaaa0001')!.status).toBe('idle')
    expect(notes(core, 'aaaa0001')).toEqual([expect.stringContaining(asides(file)[0]!)])
  })

  it('damaged usage limits are moved aside without a word', () => {
    const garage = tempDir()
    const file = join(garage, 'accounts', 'fake', 'default', 'usage.json')
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, '{"at":"2026')
    space(garage, 'aaaa0001')
    const core = start(garage)
    expect(asides(file)).toHaveLength(1)
    expect(existsSync(file)).toBe(false)
    expect(notes(core, 'aaaa0001')).toEqual([])
  })
})
