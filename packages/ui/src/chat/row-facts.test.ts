// What rows read of a chat's items covers the window part too: a reply far back (loaded apart from the latest part,
// chat.tsx) keeps its foot's room, and so its height, as it moves from the latest part into the window.
import { describe, expect, test } from 'vitest'
import type { ChatView, Item } from '../state.ts'
import { liveFacts, replyText } from './row-facts.ts'

const user = (entry: number, text = `question ${entry}`) => ({ kind: 'user', text, entry }) as unknown as Item
const text = (entry: number, said = `answer ${entry}`) => ({ kind: 'text', text: said, entry }) as unknown as Item
const chatOf = (items: Item[], window?: Item[]) =>
  ({
    id: 'c1',
    status: 'idle',
    items,
    ...(window && { window: { from: 0, entries: [], items: window, shift: 0 } }),
  }) as unknown as ChatView

describe('a long chat with a window part', () => {
  const window = [user(0), text(1, 'first half'), text(2, 'second half'), user(3), text(4)]
  const items = [user(10), text(11)]

  test("each of the window's replies ends a turn, its last one included, without its Copy and ⋯", () => {
    const facts = liveFacts(chatOf(items, window))
    expect(facts.replyTails.has(window[2]!)).toBe(true)
    // The window ends where a turn starts, so its last reply is finished.
    expect(facts.replyTails.has(window[4]!)).toBe(true)
    // Its foot's room only: no text for a Copy and ⋯ to act on, which cost a long scroll up its frames.
    expect(facts.replyTails.get(window[2]!)).toBeUndefined()
    expect(facts.replyTails.has(window[1]!)).toBe(false)
    // The latest part's as before.
    expect(facts.replyTails.get(items[1]!)).toBe(items[1])
  })

  test("a reply in the window copies its whole text, from the window's items", () => {
    const chat = chatOf(items, window)
    expect(replyText(chat, window[2] as Extract<Item, { kind: 'text' }>)).toBe('first half\n\nsecond half')
  })

  test('without a window, nothing changes', () => {
    const facts = liveFacts(chatOf(items))
    expect([...facts.replyTails.keys()]).toEqual([items[1]])
  })
})
