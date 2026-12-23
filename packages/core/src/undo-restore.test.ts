import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { Chat } from './chat.ts'
import { openContext } from './context.ts'
import { openGroupActions, openGroups } from './groups.ts'
import { openProtocol, type ProtocolDeps } from './protocol.ts'
import type { ChatInfo, ClientMessage } from './shared.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-undo-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const chatOf = (info: Partial<ChatInfo>, parent?: Chat) =>
  ({
    info: { id: 'c', name: 'C', folders: [], files: [], createdAt: '2026-01-01T00:00:00.000Z', engine: 'fake', ...info },
    dir: join(root, info.id ?? 'c'),
    parent,
  }) as unknown as Chat & { parent?: Chat }

function contextFor() {
  const chainOf = (c: Chat & { parent?: Chat }): Chat[] => [...(c.parent ? chainOf(c.parent) : []), c]
  return openContext({
    garage: join(root, 'garage'),
    home: root,
    settings: {},
    saveSettings: () => {},
    broadcast: () => {},
    chainOf,
    familyOf: (c: Chat) => [c],
    checkActive: () => {},
    updateChat: (c: Chat, change: Partial<ChatInfo>) => Object.assign(c.info, change),
    extensionsOf: () => ({ type: 'extensions.updated', extensions: [] }),
    copies: { savedCopy: () => undefined },
  } as unknown as Parameters<typeof openContext>[0])
}

describe('context.add with restore', () => {
  const one = join(root, 'one')
  const two = join(root, 'two')
  const three = join(root, 'three')
  for (const dir of [one, two, three]) mkdirSync(dir, { recursive: true })

  it('puts a removed folder back at its place with its mode', () => {
    const chat = chatOf({ id: 's1', folders: [one, two, three], folderModes: { [two]: 'readOnly' } })
    const context = contextFor()
    context.removeContext(chat, 'folders', two)
    expect(chat.info.folders).toEqual([one, three])
    expect(chat.info.folderModes).toEqual({})
    context.addContext(chat, 'folders', two, { index: 1, mode: 'readOnly' })
    expect(chat.info.folders).toEqual([one, two, three])
    expect(chat.info.folderModes).toEqual({ [two]: 'readOnly' })
    const item = context.contextItems(chat).find((i) => i.path === two)!
    expect(item).toMatchObject({ mode: 'readOnly' })
  })

  it('stores no mode of its own when it matches what the chat would take anyway', () => {
    const space = chatOf({ id: 's2', folderModes: { [one]: 'readOnly' } })
    const chat = chatOf({ id: 'w2', folders: [one] }, space)
    const context = contextFor()
    context.removeContext(chat, 'folders', one)
    context.addContext(chat, 'folders', one, { index: 0, mode: 'readOnly' })
    expect(chat.info.folderModes).toBeUndefined()
  })

  it('refuses a mode that isn’t one', () => {
    const chat = chatOf({ id: 's3' })
    expect(() => contextFor().addContext(chat, 'folders', one, { mode: 'everything' as never })).toThrow()
  })

  it('reaches addContext from the protocol', () => {
    const addContext = vi.fn()
    const handle = openProtocol({ chatFor: (id: string) => ({ info: { id } }), addContext, marketplace: {}, accounts: {} } as unknown as ProtocolDeps)
    const restore = { index: 2, enabled: false, mode: 'copy' as const }
    handle({ type: 'context.add', chatId: 'c1', section: 'folders', path: one, restore } satisfies ClientMessage, () => {})
    expect(addContext).toHaveBeenCalledWith({ info: { id: 'c1' } }, 'folders', one, restore)
  })
})

describe('group.create with restore', () => {
  it('brings a deleted group back with its id, place and spaces in order', () => {
    const groups = openGroups({ garage: mkdtempSync(join(root, 'g-')), broadcast: () => {} })
    const work = groups.create('Work')
    const play = groups.create('Play')
    const chats = new Map<string, Chat>(
      [
        chatOf({ id: 'a', group: play.id, order: 0 }),
        chatOf({ id: 'b', group: play.id, order: 1 }),
        chatOf({ id: 'p', group: play.id, pinned: true }),
      ].map((c) => [c.info.id, c]),
    )
    const moved: string[] = []
    const actions = openGroupActions({
      groups,
      chats,
      chatFor: (id) => chats.get(id)!,
      updateChat: (c, change) => Object.assign(c.info, change),
      moveChat: (c, _pinned, _index, group) => {
        moved.push(c.info.id)
        c.info.group = group as string
      },
    })
    actions.remove(play.id)
    expect([...chats.values()].map((c) => c.info.group)).toEqual([undefined, undefined, undefined])
    actions.create('Play', undefined, { id: play.id, index: 0, chatIds: ['b', 'a', 'p', 'nope'] })
    expect(groups.list()).toEqual([play, work])
    expect(moved).toEqual(['b', 'a'])
    expect([...chats.values()].map((c) => c.info.group)).toEqual([play.id, play.id, play.id])
  })

  it('takes a fresh id when the old one is taken again, and goes to the bottom without an index', () => {
    const groups = openGroups({ garage: mkdtempSync(join(root, 'g-')), broadcast: () => {} })
    const work = groups.create('Work')
    const again = groups.create('Again', { id: work.id })
    expect(again.id).not.toBe(work.id)
    expect(groups.list().map((g) => g.name)).toEqual(['Work', 'Again'])
  })

  it('makes one group when Undo is pressed twice', () => {
    const groups = openGroups({ garage: mkdtempSync(join(root, 'g-')), broadcast: () => {} })
    const chats = new Map<string, Chat>([chatOf({ id: 'a', order: 0 })].map((c) => [c.info.id, c]))
    const actions = openGroupActions({ groups, chats, chatFor: (id) => chats.get(id)!, updateChat: (c, change) => Object.assign(c.info, change), moveChat: () => {} })
    const play = actions.create('Play')
    actions.remove(play.id)
    const restore = { id: play.id, index: 0, chatIds: ['a'] }
    expect(actions.create('Play', undefined, restore)).toEqual(play)
    expect(actions.create('Play', undefined, restore)).toEqual(play)
    expect(groups.list()).toEqual([play])
  })
})

describe('group.create twice at once', () => {
  const setup = () => {
    const groups = openGroups({ garage: mkdtempSync(join(root, 'g-')), broadcast: () => {} })
    const chats = new Map<string, Chat>([chatOf({ id: 'a', order: 0 })].map((c) => [c.info.id, c]))
    let clock = 1000
    const actions = openGroupActions({
      groups,
      chats,
      chatFor: (id) => chats.get(id)!,
      updateChat: (c, change) => Object.assign(c.info, change),
      moveChat: (c, _pinned, _index, group) => void (c.info.group = group as string),
      now: () => clock,
    })
    return { groups, chats, actions, wait: (ms: number) => void (clock += ms) }
  }

  it('makes one group when the same space asks twice (two windows)', () => {
    const { groups, chats, actions } = setup()
    const first = actions.create(' G ', 'a')
    expect(actions.create('G', 'a')).toEqual(first)
    expect(groups.list()).toEqual([first])
    expect(chats.get('a')!.info.group).toBe(first.id)
  })

  it('still makes same-named groups on purpose', () => {
    const { groups, actions, wait } = setup()
    actions.create('G')
    actions.create('G')
    actions.create('G', 'a')
    wait(5000)
    actions.create('G', 'a')
    expect(groups.list().map((g) => g.name)).toEqual(['G', 'G', 'G', 'G'])
  })
})
