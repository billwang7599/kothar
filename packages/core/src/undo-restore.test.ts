import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { Chat } from './chat.ts'
import { openContext } from './context.ts'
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
