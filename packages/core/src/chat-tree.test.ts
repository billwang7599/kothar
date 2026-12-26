import { describe, expect, it } from 'vitest'
import type { Chat } from './chat.ts'
import type { Settings } from './settings-type.ts'
import { openChatTree } from './chat-tree.ts'

const chatOf = (id: string, parentId?: string, more: { engine?: string; status?: string } = {}) =>
  ({ info: { id, ...(parentId !== undefined && { parentId }), engine: more.engine ?? 'fake' }, status: more.status ?? 'idle' }) as unknown as Chat

function treeOf(...list: Chat[]) {
  const chats = new Map(list.map((chat) => [chat.info.id, chat]))
  const settings = { engines: {}, allowAll: true } as unknown as Settings
  return { chats, settings, at: (id: string) => chats.get(id)!, ...openChatTree({ chats, settings }) }
}
const ids = (chats: Chat[]) => chats.map((chat) => chat.info.id)

// Children are listed out of order, as chats load from disk: b's child before b, and a's second child last.
const family = () => treeOf(chatOf('b1', 'b'), chatOf('space'), chatOf('a', 'space'), chatOf('a1', 'a'), chatOf('b', 'space'), chatOf('other'), chatOf('a2', 'a'), chatOf('a1x', 'a1'))

describe('the chat tree', () => {
  it('lists a family parent first, then each child with everything below it before the next child', () => {
    const t = family()
    expect(ids(t.familyOf(t.at('space')))).toEqual(['space', 'a', 'a1', 'a1x', 'a2', 'b', 'b1'])
    expect(ids(t.familyOf(t.at('a')))).toEqual(['a', 'a1', 'a1x', 'a2'])
    expect(ids(t.familyOf(t.at('other')))).toEqual(['other'])
  })

  it('finds direct children only', () => {
    const t = family()
    expect(ids(t.childrenOf(t.at('space')))).toEqual(['a', 'b'])
    expect(t.childrenOf(t.at('a1x'))).toEqual([])
  })

  it('goes up from a chat to its space', () => {
    const t = family()
    expect(ids(t.chainOf(t.at('a1x')))).toEqual(['space', 'a', 'a1', 'a1x'])
    expect(t.spaceChatOf(t.at('a1x'))).toBe(t.at('space'))
    expect(t.spaceChatOf(t.at('space'))).toBe(t.at('space'))
    expect(t.parentOf(t.at('a1x'))).toBe(t.at('a1'))
    expect(t.parentOf(t.at('space'))).toBeUndefined()
  })

  it('takes a chat whose parent is gone as the top of its own chain', () => {
    const t = treeOf(chatOf('orphan', 'gone'))
    expect(t.parentOf(t.at('orphan'))).toBeUndefined()
    expect(ids(t.chainOf(t.at('orphan')))).toEqual(['orphan'])
    expect(t.spaceChatOf(t.at('orphan'))).toBe(t.at('orphan'))
  })

  it("layers permission switches nearest first, the settings' defaults last, read live", () => {
    const t = family()
    const switches = t.switchesOf(t.at('a1'))
    expect(switches).toEqual([t.at('a1').info, t.at('a').info, t.at('space').info, t.settings])
    // The settings themselves, not a copy, so a change to them is seen.
    expect(switches.at(-1)).toBe(t.settings)
  })

  it('follows chats added and removed after it opened', () => {
    const t = family()
    t.chats.set('c', chatOf('c', 'space'))
    t.chats.delete('a')
    expect(ids(t.childrenOf(t.at('space')))).toEqual(['b', 'c'])
  })

  it('counts an engine as busy while any chat on it is not idle', () => {
    const t = treeOf(chatOf('one', undefined, { engine: 'codex' }), chatOf('two', undefined, { engine: 'claude-code', status: 'waiting' }))
    expect(t.engineBusy('claude-code')).toBe(true)
    expect(t.engineBusy('codex')).toBe(false)
    expect(t.engineBusy('unknown')).toBe(false)
  })
})
