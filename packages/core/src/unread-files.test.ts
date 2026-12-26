// Files only Kothar writes, when they can't be read just now (a permission, a disk error): what they hold is never
// deleted or written over, and Kothar starts all the same. The user's AGENTS.md has unread-instructions.test.ts.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { isUnread, readSavedJson, saveJson } from './damaged-file.ts'
import { GROUPS_FILE, openGroups, RESTORED_GROUP } from './groups.ts'
import type { ChatEntry, ChatInfo } from './shared.ts'
import { STREAMED_FILE } from './streamed-text.ts'
import { openUsage, totalsOf, USAGE_FILE, USAGE_KEPT_DIR, type UsageDeps } from './usage.ts'

const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(cores.splice(0).map((core) => core.close(true)))
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})
const tempDir = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-unread-')))
  dirs.push(dir)
  return dir
}
const root = process.getuid?.() === 0

const at = '2026-01-01T00:00:00.000Z'
const start = (garage: string) => {
  const core = openCore({ garage, adapters: [createFakeAdapter([{ type: 'text.completed', text: 'Done' }], 0)], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [] })
  cores.push(core)
  return core
}
const space = (garage: string, id: string, log: object[], more: object = {}) => {
  const dir = join(garage, 'chats', id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'chat.json'), JSON.stringify({ id, name: id, folders: [], files: [], engine: 'fake', archived: false, createdAt: at, ...more }))
  writeFileSync(join(dir, 'log.jsonl'), log.map((e) => JSON.stringify({ at, ...e }) + '\n').join(''))
  return dir
}

it.skipIf(root)('a saved file in a folder that can’t be looked in is unreadable, not missing, and isn’t written over', () => {
  const dir = join(tempDir(), 'closed')
  mkdirSync(dir)
  const file = join(dir, 'saved.json')
  writeFileSync(file, '{"mine":1}')
  const read = () => readSavedJson(file, (value) => value)
  chmodSync(dir, 0)
  try {
    expect(read()).toEqual({ is: 'unreadable' })
    expect(isUnread(file)).toBe(true)
    expect(() => saveJson(file, {})).toThrow(/can't read/)
  } finally {
    chmodSync(dir, 0o700)
  }
  expect(read()).toEqual({ is: 'read', value: { mine: 1 } })
  // A path through a plain file has no file at its end.
  expect(readSavedJson(join(file, 'under.json'), (value) => value)).toEqual({ is: 'missing' })
})

describe.skipIf(root)('the text of a reply that was cut off', () => {
  const cutOff = [{ type: 'user.message', text: 'hi' }, { type: 'turn.started' }]
  const entries = (core: Core): ChatEntry[] => core.chats().find((c) => c.id === 'aaaa0001')!.entries

  it('is kept, and the chat says where, when it can’t be read; later starts neither add it nor say so again', async () => {
    const garage = tempDir()
    const dir = space(garage, 'aaaa0001', cutOff)
    writeFileSync(join(dir, STREAMED_FILE), 'Half a reply')
    chmodSync(join(dir, STREAMED_FILE), 0)
    const core = start(garage)
    const kept = readdirSync(dir).filter((name) => name.startsWith(`${STREAMED_FILE}.unread-`))
    expect(kept).toHaveLength(1)
    const file = join(dir, kept[0]!)
    chmodSync(file, 0o600)
    expect(readFileSync(file, 'utf8')).toBe('Half a reply')
    expect(entries(core).map((e) => e.type)).toEqual(['user.message', 'turn.started', 'turn.completed', 'extension.note'])
    expect(entries(core).at(-1)).toMatchObject({ text: expect.stringContaining(file) })
    await core.close(true)
    expect(entries(start(garage))).toHaveLength(4)
    expect(readFileSync(file, 'utf8')).toBe('Half a reply')
  })

  it('left behind by a turn that did end is only removed, as its text is in the chat', () => {
    const garage = tempDir()
    const dir = space(garage, 'aaaa0001', [...cutOff, { type: 'text.completed', text: 'All of it' }, { type: 'turn.completed' }])
    writeFileSync(join(dir, STREAMED_FILE), 'All of')
    chmodSync(join(dir, STREAMED_FILE), 0)
    expect(entries(start(garage))).toHaveLength(4)
    expect(readdirSync(dir).filter((name) => name.startsWith(STREAMED_FILE))).toEqual([])
  })
})

describe.skipIf(root)('a removed subagent’s usage', () => {
  type Chat = { dir: string; info: { id: string; parentId?: string } }
  const record = (chatId: string, inputTokens: number) => JSON.stringify({ at, chatId, engine: 'fake', source: 'turn', inputTokens }) + '\n'
  const family = () => {
    const chats = join(tempDir(), 'chats')
    const [lead, sub] = ['lead', 'sub'].map((id): Chat => {
      const dir = join(chats, id)
      mkdirSync(dir, { recursive: true })
      return { dir, info: { id, ...(id === 'sub' && { parentId: 'lead' }) } }
    }) as [Chat, Chat]
    writeFileSync(join(lead.dir, USAGE_FILE), record('lead', 100))
    writeFileSync(join(sub.dir, USAGE_FILE), record('sub', 7))
    const parentOf = (chat: Chat) => (chat.info.parentId ? lead : undefined)
    const usage = openUsage<Chat>({ parentOf, broadcast: () => {} } as unknown as UsageDeps<Chat>)
    // As removeChats does: its usage is kept, then its folder goes.
    const remove = () => {
      usage.keepUsage([sub])
      rmSync(sub.dir, { recursive: true, force: true })
    }
    return { lead, sub, remove, usage }
  }

  it('that can’t be read moves to its lead whole, and counts once it reads', () => {
    const { lead, sub, remove } = family()
    chmodSync(join(sub.dir, USAGE_FILE), 0)
    remove()
    expect(existsSync(sub.dir)).toBe(false)
    expect(totalsOf(lead.dir, 'lead').carried.inputTokens).toBe(0)
    const kept = readdirSync(lead.dir).filter((name) => name !== USAGE_FILE)
    expect(kept).toHaveLength(1)
    chmodSync(join(lead.dir, kept[0]!, 'sub.jsonl'), 0o600)
    expect(totalsOf(lead.dir, 'lead')).toMatchObject({ own: { inputTokens: 100 }, carried: { inputTokens: 7 } })
  })

  it('that can’t be added to its lead’s file isn’t lost either, and counts at once', () => {
    const { lead, remove, usage } = family()
    chmodSync(join(lead.dir, USAGE_FILE), 0o400)
    remove()
    expect(usage.usageOf(lead).carried.inputTokens).toBe(7)
    expect(totalsOf(lead.dir, 'lead').carried.inputTokens).toBe(7)
  })

  it('that can’t be kept at all doesn’t stop the subagent from going', () => {
    const { lead, sub, remove } = family()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    chmodSync(join(sub.dir, USAGE_FILE), 0)
    chmodSync(lead.dir, 0o500)
    try {
      expect(remove).not.toThrow()
      expect(existsSync(sub.dir)).toBe(false)
    } finally {
      chmodSync(lead.dir, 0o700)
    }
  })

  // Usage kept from subagents removed earlier, in chat's folder.
  const keep = (chat: Chat, tokens: Record<string, number>) => {
    const dir = join(chat.dir, USAGE_KEPT_DIR)
    mkdirSync(dir)
    for (const [id, n] of Object.entries(tokens)) writeFileSync(join(dir, `${id}.jsonl`), record(id, n))
    return dir
  }

  it('kept in a folder that can’t be listed leaves the rest counting, and the subagent still moves its own', () => {
    const { lead, remove, usage } = family()
    const kept = keep(lead, { old: 20 })
    chmodSync(kept, 0)
    try {
      expect(usage.usageOf(lead)).toMatchObject({ own: { inputTokens: 100 }, carried: { inputTokens: 0 } })
      remove()
      expect(usage.usageOf(lead).carried.inputTokens).toBe(7)
    } finally {
      chmodSync(kept, 0o700)
    }
    expect(totalsOf(lead.dir, 'lead').carried.inputTokens).toBe(27)
  })

  it('a removed subagent’s own kept folder that can’t be listed moves whole, and counts once it can be', () => {
    const { lead, sub, remove, usage } = family()
    // Listing is refused; moving a folder needs the right to write in it.
    chmodSync(keep(sub, { below: 20 }), 0o300)
    remove()
    expect(existsSync(sub.dir)).toBe(false)
    expect(usage.usageOf(lead).carried.inputTokens).toBe(7)
    const moved = join(lead.dir, USAGE_KEPT_DIR, 'sub')
    chmodSync(moved, 0o700)
    expect(totalsOf(lead.dir, 'lead').carried.inputTokens).toBe(27)
  })

  it('one kept file that can’t be read loses none of the others', () => {
    const { lead, sub, remove, usage } = family()
    const kept = keep(sub, { a: 1, b: 2, c: 4 })
    chmodSync(join(kept, 'b.jsonl'), 0)
    expect(totalsOf(sub.dir, 'sub').carried.inputTokens).toBe(5)
    remove()
    expect(usage.usageOf(lead).carried.inputTokens).toBe(12)
    chmodSync(join(lead.dir, USAGE_KEPT_DIR, 'b.jsonl'), 0o600)
    expect(totalsOf(lead.dir, 'lead').carried.inputTokens).toBe(14)
  })
})

describe('groups.json', () => {
  const GROUPS = JSON.stringify({ groups: [{ id: 'a1', name: 'Work' }, { id: 'b2', name: 'Play' }] })
  const turn = [{ type: 'user.message', text: 'hi' }, { type: 'text.completed', text: 'Hello' }, { type: 'turn.completed' }]

  it.skipIf(root)('that can’t be read doesn’t stop Kothar from starting, and is never written over; its spaces stay together', async () => {
    const garage = tempDir()
    const file = join(garage, GROUPS_FILE)
    space(garage, 'aaaa0001', turn, { group: 'a1' })
    writeFileSync(file, GROUPS)
    chmodSync(file, 0)
    const core = start(garage)
    expect(core.groups()).toEqual([{ id: 'a1', name: RESTORED_GROUP }])
    expect(core.startupProblems()).toEqual([expect.stringContaining(file)])
    for (const change of [{ type: 'group.rename', groupId: 'a1', name: 'New' }, { type: 'group.delete', groupId: 'a1' }, { type: 'group.create', name: 'New' }]) {
      expect(() => core.handle(change as never, () => {})).toThrow(/can't read/)
    }
    await core.close(true)
    chmodSync(file, 0o600)
    expect(readFileSync(file, 'utf8')).toBe(GROUPS)
    expect(readdirSync(garage).filter((name) => name.startsWith(GROUPS_FILE))).toEqual([GROUPS_FILE])
    const again = start(garage)
    expect(again.groups()).toEqual([{ id: 'a1', name: 'Work' }, { id: 'b2', name: 'Play' }])
    expect(again.chats().find((c) => c.id === 'aaaa0001')!.group).toBe('a1')
    expect(again.startupProblems()).toEqual([])
  })

  it('with a bad entry among good ones is copied aside before a save leaves it out, once', () => {
    const garage = tempDir()
    const file = join(garage, GROUPS_FILE)
    const text = '{"groups":[{"id":"a1","name":"Work"},{"id":"b2","title":"Play"}]}'
    writeFileSync(file, text)
    const copies = () => readdirSync(garage).filter((name) => name.startsWith(`${GROUPS_FILE}.damaged-`))
    // Reading alone changes nothing, however many starts.
    openGroups({ garage, broadcast: () => {} }).rebuild([])
    expect(readFileSync(file, 'utf8')).toBe(text)
    expect(copies()).toEqual([])
    const groups = openGroups({ garage, broadcast: () => {} })
    groups.rebuild([{ id: 's1', name: 'S', order: 0, group: 'b2' } as ChatInfo])
    expect(groups.list()).toEqual([{ id: 'a1', name: 'Work' }, { id: 'b2', name: RESTORED_GROUP }])
    groups.rename('b2', 'Play')
    expect(copies()).toHaveLength(1)
    expect(readFileSync(join(garage, copies()[0]!), 'utf8')).toBe(text)
    expect(statSync(join(garage, copies()[0]!)).mode & 0o777).toBe(0o600)
  })
})
