import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Chat } from './chat.ts'
import type { ChatInfo } from './shared.ts'
import { openStartChild } from './start-child.ts'

afterEach(() => vi.restoreAllMocks())

// A new chat whose send leaves it as `after` says, then throws.
const failing = (after: Partial<Chat>, removeChats: (family: Chat[]) => void = () => {}) => {
  const refused = new Error('Fake is off')
  const chats = new Map<string, Chat>()
  const removed: string[] = []
  const startChild = openStartChild<{ name: string }>({
    createChild: (parentId, { name }) => {
      const info = { id: 'new', name, parentId } as ChatInfo
      chats.set(info.id, { info, status: 'idle', turns: 0, queue: [] } as Partial<Chat> as Chat)
      return info
    },
    chat: (chatId) => chats.get(chatId),
    familyOf: (chat) => [chat],
    removeChats: (family) => {
      removed.push(...family.map((chat) => chat.info.id))
      removeChats(family)
    },
  })
  const start = () =>
    startChild('lead', { name: 'Read' }, (chatId) => {
      Object.assign(chats.get(chatId)!, after)
      throw refused
    })
  const thrown = () => {
    try {
      start()
    } catch (error) {
      return error
    }
  }
  return { refused, removed, thrown }
}

describe('a subagent whose first message throws', () => {
  it('goes again when it never got the message, and the caller hears the error itself', () => {
    const t = failing({})
    expect(t.thrown()).toBe(t.refused)
    expect(t.removed).toEqual(['new'])
  })

  it.each<[string, Partial<Chat>]>([
    ['its turn runs', { status: 'running' }],
    ['its turn began and ended', { turns: 1 }],
    ['the message waits in its queue', { queue: [{ id: 'q', text: 'Go' }] }],
  ])('stays when %s', (_when, after) => {
    const t = failing(after)
    expect(t.thrown()).toBe(t.refused)
    expect(t.removed).toEqual([])
  })

  it('passes on the first error when removing it fails too, and logs that one', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const t = failing({}, () => {
      throw new Error('EACCES')
    })
    expect(t.thrown()).toBe(t.refused)
    expect(logged).toHaveBeenCalledWith('Kothar couldn\'t remove the subagent "Read", which never started: EACCES')
  })
})
