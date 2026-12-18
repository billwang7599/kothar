// What a transcript row reads from its chat, so a row redraws only when that changes, not on every new item.
import { createContext, type RefObject } from 'react'
import type { ChatView, Item } from '../state.ts'
import { runningFrom } from './message-menu.tsx'

/** Kinds that are messages in the feed: the user's, a subagent's report, a reply. */
export const MESSAGE_KINDS: readonly Item['kind'][] = ['user', 'text', 'report']

/**
 * The chat's fields that change as it runs and that a row never reads itself: the streamed draft, the loaded log and
 * its items (a row reads only the facts below of them), which part is loaded, usage, and its status, which only the
 * items in statusShown draw (a reply's buttons read it as they're clicked, from LiveChat).
 */
const LIVE = new Set<keyof ChatView>(['draft', 'items', 'entries', 'from', 'shift', 'window', 'usage', 'workersUsage', 'status'])

/**
 * The chat as it is now, for what a row does when clicked (a reply's Run sends, steers or queues by the chat's status):
 * a row that didn't redraw for a change it doesn't show still acts on the latest chat.
 */
export const LiveChat = createContext<RefObject<ChatView | null>>({ current: null })

/**
 * The messages being edited in place, by chat id and entry: an edit box goes when its chat starts running. A message's
 * Edit and Undo read the status as its menu opens, so a message not being edited doesn't redraw for it.
 */
export const editing = new Set<string>()
export const editKey = (chatId: string, entry: number) => `${chatId}:${entry}`

/** Whether an item draws differently by its chat's status: a message being edited, a card waiting on the user, a step still running. */
const statusShown = (chat: ChatView, item: Item) =>
  (item.kind === 'user' && item.entry !== undefined && editing.has(editKey(chat.id, item.entry))) ||
  item.kind === 'permission' ||
  item.kind === 'question' ||
  item.kind === 'thinking' ||
  item.kind === 'error' ||
  (item.kind === 'tool' && (item.frame !== undefined || item.permission !== undefined || item.state === 'waiting'))

type Facts = {
  // The newest item, still arriving while the turn runs (thinking, an error).
  last?: Item
  // The newest message, which gets the reply-actions key.
  newest?: Item
  // The chat's last word: its newest reply, with nothing sent after it and its turn over.
  latestReply?: Item
  // The user's last message, the one Undo is offered on.
  lastUser?: number
  // Where the running turn starts (Infinity while idle): a message from there on can't be deleted yet.
  runningFrom: number
  // The last text of each finished reply: the one that draws the reply's Copy and ⋯ row (replyEnds).
  replyEnds: ReadonlySet<Item>
}

/** What separates replies: the user's message or a report, as the core's Delete reads a reply's ends (isInput). */
const isInput = (item: Item) => item.kind === 'user' || item.kind === 'report'

/**
 * The last text of each finished reply. A reply is everything between two inputs; it's finished once an input follows
 * it, or, for the last one, once the chat is idle. A reply still running has none, so its row appears once, at its end.
 */
function replyEndsOf(items: readonly Item[], idle: boolean): Set<Item> {
  const ends = new Set<Item>()
  let last: Item | undefined
  for (const item of items) {
    if (isInput(item)) {
      if (last) ends.add(last)
      last = undefined
    } else if (item.kind === 'text') last = item
  }
  if (last && idle) ends.add(last)
  return ends
}

/**
 * The whole reply's text that item ends: each text from the input before it up to item, joined in order, without tool
 * calls. Read as Copy is pressed, from the chat as it is then.
 */
export function replyText(chat: Pick<ChatView, 'items'>, item: Extract<Item, { kind: 'text' }>): string {
  const { items } = chat
  const entry = item.entry
  let at = items.findLastIndex((i) => i === item || (entry !== undefined && i.kind === 'text' && i.entry === entry))
  if (at < 0) return item.text
  const texts: string[] = []
  for (; at >= 0 && !isInput(items[at]!); at--) {
    const i = items[at]!
    if (i.kind === 'text' && i.text.trim()) texts.unshift(i.text.trim())
  }
  return texts.join('\n\n')
}

const facts = new WeakMap<ChatView, Facts>()

/** What rows read of the chat's items, worked out once per change of the chat however many rows ask. */
export function liveFacts(chat: ChatView): Facts {
  const known = facts.get(chat)
  if (known) return known
  const { items } = chat
  const reply = items.findLastIndex((i) => i.kind === 'text')
  const found: Facts = {
    last: items.at(-1),
    newest: items.findLast((i) => MESSAGE_KINDS.includes(i.kind)),
    ...(chat.status === 'idle' && reply >= 0 && !items.slice(reply + 1).some((i) => i.kind === 'user') && { latestReply: items[reply] }),
    lastUser: items.findLast((i): i is Extract<Item, { kind: 'user' }> => i.kind === 'user' && i.entry !== undefined)?.entry,
    runningFrom: runningFrom(chat),
    replyEnds: replyEndsOf(items, chat.status === 'idle'),
  }
  facts.set(chat, found)
  return found
}

/** One item's standing among the chat's items, as rows draw it. */
function standing(chat: ChatView, item: Item) {
  const f = liveFacts(chat)
  const entry = 'entry' in item ? item.entry : undefined
  return (
    (item === f.last ? 1 : 0) |
    (item === f.newest ? 2 : 0) |
    (item === f.latestReply ? 4 : 0) |
    (entry !== undefined && entry === f.lastUser ? 8 : 0) |
    (entry !== undefined && entry >= f.runningFrom ? 16 : 0) |
    (f.replyEnds.has(item) ? 32 : 0)
  ) + (statusShown(chat, item) ? `:${chat.status}` : '')
}

/** Whether a value is the same, or the same data in a new object (the core sends a chat's info whole each time). */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  return JSON.stringify(a) === JSON.stringify(b)
}

// The last pair of chats compared, since every row of a render compares the same two.
let lastPair: { before?: ChatView; after?: ChatView; same: boolean } = { same: false }

/** Whether two chats are the same to a row, apart from its items: everything but what changes as the chat runs. */
export function sameInfo(before: ChatView, after: ChatView): boolean {
  if (before === after) return true
  if (lastPair.before === before && lastPair.after === after) return lastPair.same
  const keys = Object.keys(after) as (keyof ChatView)[]
  const result =
    keys.length === Object.keys(before).length && keys.every((key) => LIVE.has(key) || same(before[key], after[key]))
  lastPair = { before, after, same: result }
  return result
}

/** Whether the items drew the same in before's chat as in after's: each the same item, standing where it stood. */
export function sameStanding(before: ChatView, after: ChatView, items: readonly Item[]) {
  return before === after || items.every((item) => standing(before, item) === standing(after, item))
}
