// What a transcript row reads from its chat, so a row redraws only when that changes, not on every new item.
import { createContext, type RefObject } from 'react'
import { failedStep, type ChatView, type Item } from '../state.ts'
import { kotharToolName } from '../tool-labels.ts'
import { runningFrom } from './message-menu.tsx'

/** Kothar's tools that start a subagent (spawn_worker is its old name, in older chats). */
export const STARTS_SUBAGENT: ReadonlySet<string> = new Set(['spawn_subagent', 'spawn_worker'])

/** Kinds that are messages in the feed: the user's, a subagent's report, a reply. */
export const MESSAGE_KINDS: readonly Item['kind'][] = ['user', 'text', 'report']

/**
 * The chat's fields that change as it runs and that a row never reads itself: the streamed draft (a thought reads only
 * whether it has begun, facts.thinking), the loaded log and its items (a row reads only the facts below of them), which part is loaded, usage, and its status, which only the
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
  item.kind === 'error' ||
  (item.kind === 'tool' && (item.frame !== undefined || item.permission !== undefined || item.state === 'waiting'))

/** Whether the chat's reply is being written: its streamed draft has a word to show. */
export const writing = (chat: Pick<ChatView, 'draft'>) => /\S/.test(chat.draft)

type Facts = {
  // The newest item, still arriving while the turn runs (an error).
  last?: Item
  // The thought still arriving: the running turn's newest item, until the reply after it begins. The reply isn't an
  // item while it's written (chat.draft), so without that the thought looked like it went on under it.
  thinking?: Item
  // The newest message, which gets the reply-actions key.
  newest?: Item
  // The chat's last word: its newest reply, with nothing sent after it and its turn over.
  latestReply?: Item
  // The user's last message, the one Undo is offered on.
  lastUser?: number
  // Where the running turn starts (Infinity while idle): a message from there on can't be deleted yet.
  runningFrom: number
  // The last item of each finished reply, with the reply's last text if it has one: the row that ends the turn (its
  // spacing) and draws the reply's Copy and ⋯ at its foot, after an error, Interrupted or a card that ends it.
  replyTails: ReadonlyMap<Item, Extract<Item, { kind: 'text' }> | undefined>
  // Texts a retry repeated word for word (repeatsOf): drawn as nothing, and left out of Copy.
  repeats: ReadonlySet<Item>
  // The subagents (chat ids) whose report is in the loaded chat: their Started subagent row stops saying the task,
  // which the report's heading says (startedReported).
  reported: ReadonlySet<string>
  // The failed steps the agent didn't get past (stuckOf): only these stay loud.
  stuck: ReadonlySet<Item>
}

/** What separates replies: the user's message or a report, as the core's Delete reads a reply's ends (isInput). */
const isInput = (item: Item) => item.kind === 'user' || item.kind === 'report'

type Text = Extract<Item, { kind: 'text' }>

/**
 * Each finished reply's last item, with its last text. A reply is everything between two inputs; it's finished once an
 * input follows it, or, for the last one, once the chat is idle. A reply still running has none, so its row appears
 * once, at its end. A reply with no text (only steps or an error) maps to undefined: it ends a turn, with nothing to copy.
 */
function replyTailsOf(items: readonly Item[], idle: boolean): Map<Item, Text | undefined> {
  const tails = new Map<Item, Text | undefined>()
  let text: Text | undefined
  let tail: Item | undefined
  for (const item of items) {
    if (isInput(item)) {
      if (tail) tails.set(tail, text)
      text = tail = undefined
      continue
    }
    tail = item
    if (item.kind === 'text') text = item
  }
  if (tail && idle) tails.set(tail, text)
  return tails
}

/**
 * The whole reply's text that item ends: each text from the input before it up to item, joined in order, without tool
 * calls. Read as Copy is pressed, from the chat as it is then.
 */
export function replyText(chat: Pick<ChatView, 'items' | 'window'>, item: Extract<Item, { kind: 'text' }>): string {
  // A reply far back is in the window part, loaded apart from the latest one.
  const items = chat.window?.items.includes(item) ? chat.window.items : chat.items
  const entry = item.entry
  let at = items.findLastIndex((i) => i === item || (entry !== undefined && i.kind === 'text' && i.entry === entry))
  if (at < 0) return item.text
  const texts: string[] = []
  const repeats = repeatsOf(items)
  for (; at >= 0 && !isInput(items[at]!); at--) {
    const i = items[at]!
    if (i.kind === 'text' && i.text.trim() && !repeats.has(i)) texts.unshift(i.text.trim())
  }
  return texts.join('\n\n')
}

/**
 * Texts that repeat their reply's text before an error word for word: a turn continued after the connection dropped
 * (the Reconnect extension) that started its reply over. The reply already says it; the error and its notes between fold
 * into the turn's steps, so the repeat would read as the agent saying the same thing twice around them.
 */
function repeatsOf(items: readonly Item[]): Set<Item> {
  const repeats = new Set<Item>()
  let said: string | undefined
  let failed = false
  for (const item of items) {
    if (isInput(item)) {
      said = undefined
      failed = false
    } else if (item.kind === 'error') failed = true
    else if (item.kind === 'text') {
      // Every row reads this, so a reply saved without its text (a damaged log) must not break them all: it reads as
      // empty, and only its own row shows that it couldn't be drawn.
      const text = (item.text ?? '').trim()
      if (failed && text && text === said) repeats.add(item)
      else said = text
      failed = false
    }
  }
  return repeats
}

/**
 * The failed steps an error ended the turn on: those since the agent's last words before it. The agent got past every
 * other one (it said or finished something after, or the turn ended well), or may yet while it works. Decided by what
 * ended the turn, so it only changes at the reply's foot and nothing further up moves.
 */
function stuckOf(items: readonly Item[]): Set<Item> {
  const stuck = new Set<Item>()
  // Walking back: whether an error ends the turn, and still nothing said before it.
  let ended = false
  let foot = true
  for (const item of items.toReversed()) {
    if (isInput(item)) {
      foot = true
      ended = false
    } else if (item.kind === 'text') foot = ended = false
    else if (item.kind === 'error') ended ||= foot
    else if (item.kind === 'tool') {
      foot = false
      if (ended && failedStep(item)) stuck.add(item)
    }
  }
  return stuck
}

const facts = new WeakMap<ChatView, Facts>()

/** What rows read of the chat's items, worked out once per change of the chat however many rows ask. */
export function liveFacts(chat: ChatView): Facts {
  const known = facts.get(chat)
  if (known) return known
  const { items } = chat
  const last = items.at(-1)
  const reply = items.findLastIndex((i) => i.kind === 'text')
  const found: Facts = {
    last,
    ...(last?.kind === 'thinking' && chat.status === 'running' && !writing(chat) && { thinking: last }),
    newest: items.findLast((i) => MESSAGE_KINDS.includes(i.kind)),
    ...(chat.status === 'idle' && reply >= 0 && !items.slice(reply + 1).some((i) => i.kind === 'user') && { latestReply: items[reply] }),
    lastUser: items.findLast((i): i is Extract<Item, { kind: 'user' }> => i.kind === 'user' && i.entry !== undefined)?.entry,
    runningFrom: runningFrom(chat),
    // The window part's rows too (a reply far back, chat.tsx): each of its replies is finished, since the window ends
    // where a turn starts. Left out, a reply's last row lost its foot as it moved into the window, 26 px shorter than
    // its kept height (chat/row-heights.ts), and shrank just above the view as it scrolled up, pulling the view down.
    // They keep the foot's room but not its Copy and ⋯ (no text): drawing those in every reply far back doubled the
    // style work of a long scroll up (bench scroll.styleMs 1,852 → 3,186 ms, dropped frames 25 → 57).
    replyTails: chat.window
      ? new Map([...[...replyTailsOf(chat.window.items, true).keys()].map((tail) => [tail, undefined] as const), ...replyTailsOf(items, chat.status === 'idle')])
      : replyTailsOf(items, chat.status === 'idle'),
    repeats: chat.window ? new Set([...repeatsOf(chat.window.items), ...repeatsOf(items)]) : repeatsOf(items),
    stuck: chat.window ? new Set([...stuckOf(chat.window.items), ...stuckOf(items)]) : stuckOf(items),
    reported: new Set(
      [...(chat.window?.items ?? []), ...items].flatMap((i) => (i.kind === 'report' && i.from === undefined && !i.space ? [i.chatId] : [])),
    ),
  }
  facts.set(chat, found)
  return found
}

/**
 * Whether item is a Started subagent step whose subagent has reported in this chat. The report card's heading then
 * names the task, so the step says only "Started subagent" rather than the same long task twice, 80 px apart. The
 * call's output holds the new chat's id ({"chatId": …}), as reportTask reads it.
 */
export function startedReported(chat: ChatView, item: Item): boolean {
  // Every row's redraw check asks this for each of its items, so the cheap tests go first.
  if (item.kind !== 'tool') return false
  const { reported } = liveFacts(chat)
  if (!reported.size || !STARTS_SUBAGENT.has(kotharToolName(item.name) ?? '')) return false
  for (const id of reported) if (item.output.includes(id)) return true
  return false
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
    (f.replyTails.has(item) ? 32 : 0) |
    (f.repeats.has(item) ? 64 : 0) |
    (startedReported(chat, item) ? 128 : 0) |
    (item === f.thinking ? 256 : 0) |
    (f.stuck.has(item) ? 512 : 0)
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
