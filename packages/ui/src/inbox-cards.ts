// What the open Inbox says of what it lists. Apart from inbox.ts, which launch code needs for the count: this loads with
// the popup (inbox-late.tsx).
import { spanWords } from '@kothar/core/shared'
import type { InboxEntry, QuestionItem } from './inbox.ts'
import type { ChatView, Item } from './state.ts'

type InboxGroup = { space: ChatView; entries: InboxEntry[] }

// One line of Markdown as plain words.
const plain = (line: string) =>
  line
    .replace(/^\s*(?:[-*+>#]+\s+|\d+[.)]\s+)+/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    // An underscore inside a name (snake_case) stays.
    .replace(/[*`]|(?<!\w)_|_(?!\w)/g, '')
    .trim()

/** The last line of the agent's latest reply, as one line of plain text. */
export function lastLine(chat: ChatView): string | undefined {
  const text = chat.items.findLast((i): i is Extract<Item, { kind: 'text' }> => i.kind === 'text')?.text
  const line = text
    ?.split('\n')
    .map((l) => l.replace(/^[#>*\-\s]+/, '').replace(/[*_`]/g, '').trim())
    .findLast(Boolean)
  return line || undefined
}

/** A reply as its row's one line: its first words, without Markdown's marks; the row cuts what doesn't fit. */
export const replyWords = (answer: string) =>
  answer
    .split('\n')
    .filter((line) => !/^\s*(?:`{3,}|~{3,}|[-*_|:\s]+$)/.test(line))
    .map((line) => plain(line.replace(/\|/g, ' ')))
    .filter(Boolean)
    .join(' ')

/** The entries by space, the space waiting longest first. */
export function inboxGroups(entries: InboxEntry[]): InboxGroup[] {
  const groups = new Map<string, InboxGroup>()
  for (const entry of entries) {
    const group = groups.get(entry.space.id) ?? { space: entry.space, entries: [] }
    group.entries.push(entry)
    groups.set(entry.space.id, group)
  }
  return [...groups.values()]
}

/** Who the card is from under its space's own heading: a subagent's name, or nothing when it's the space's lead. */
export const fromInSpace = (entry: InboxEntry) => (entry.chat.id === entry.space.id ? undefined : entry.chat.name)

/** "space › subagent" for a card from a chat below its space, else the space's name. */
export const whereFrom = (entry: InboxEntry) =>
  entry.chat.id === entry.space.id ? entry.space.name : `${entry.space.name} › ${entry.chat.name}`

/** How long a card has waited, in words: "waiting under a minute", "waiting 5m", "waiting 3h", "waiting 2d". */
export const waitedFor = (since: number, now: number): string => `waiting ${spanWords(now - since).replace(/^(\d+h) \d+m$/, '$1')}`

/**
 * Where Open goes: the chat that shows the card. A subagent's permission requests and waits show in its space; its
 * questions only in its own view.
 */
export const openTarget = (entry: InboxEntry) => (entry.kind !== 'question' && entry.chat.worker ? entry.space : entry.chat)

/** The one line a card folds to once it's answered, by how it was answered. */
export function answeredWords(entry: InboxEntry, chats: ChatView[]): string {
  if (entry.kind === 'wait') return 'Answered'
  const chat = chats.find((c) => c.id === entry.chat.id)
  if (entry.kind === 'question') {
    const outcome = chat?.items.findLast((i): i is QuestionItem => i.kind === 'question' && i.requestId === entry.question.requestId)?.outcome
    return outcome === 'skipped' ? 'Skipped' : outcome === 'cancelled' ? 'Cancelled' : 'Answered'
  }
  const id = entry.permission.requestId
  const outcome = chat?.items
    .flatMap((i) => (i.kind === 'permission' ? [i] : i.kind === 'tool' && i.permission ? [i.permission] : []))
    .findLast((p) => p.requestId === id)?.outcome
  return outcome === 'denied' ? 'Denied' : outcome === 'cancelled' ? 'Cancelled' : 'Approved'
}

export const NOTHING_WAITS = 'Nothing needs you.'
/** What fills the Inbox, under its empty line. */
export const INBOX_FILLS = 'Approvals, questions and replies from your spaces land here.'
