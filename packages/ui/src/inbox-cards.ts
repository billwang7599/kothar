// What the open Inbox says of what it lists. Apart from inbox.ts, which launch code needs for the count: this loads with
// the list (inbox-view.tsx).
import { agoWords, spanWords } from '@kothar/core/shared'
import type { InboxEntry, QuestionItem } from './inbox.ts'
import type { SphereSpace, SphereState } from './sphere-field.ts'
import { lineOf, type ChatView, type Item } from './state.ts'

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

/** How long ago, at the end of every row: "just now", "5m", "3h", "2d", then the day ("Dec 3"). */
export const rowAgo = (ms: number) => agoWords(new Date(Date.now() - ms))

/** How long a card has waited, in words: "waiting under a minute", "waiting 5m", "waiting 3h", "waiting 2d". */
export const waitedFor = (since: number, now: number): string => `waiting ${spanWords(now - since).replace(/^(\d+h) \d+m$/, '$1')}`

/**
 * Where Open goes: the chat that shows the card. A subagent's permission requests and waits show in its space; its
 * questions only in its own view.
 */
export const openTarget = (entry: InboxEntry) => (entry.kind !== 'question' && entry.chat.worker ? entry.space : entry.chat)

const OUTCOMES = { allowed: 'Approved', denied: 'Denied', answered: 'Answered', skipped: 'Skipped', cancelled: 'Cancelled' }

/**
 * The one line a card folds to once it's gone, only by an outcome that's known: nothing says it was approved or answered
 * when it may not have been, and with nothing to say it just goes. Its turn stopping or over, one still pending can't be
 * answered any more: cancelled, though the core only says so a moment later. pressed: the user answered the wait here, as
 * a wait leaves no outcome.
 */
export function answeredWords(entry: InboxEntry, chats: ChatView[], pressed = false): string | undefined {
  const chat = chats.find((c) => c.id === entry.chat.id)
  const over = chat?.status === 'stopping' || chat?.status === 'idle'
  const said = (outcome?: keyof typeof OUTCOMES | 'pending') => (outcome === 'pending' ? (over ? OUTCOMES.cancelled : undefined) : outcome && OUTCOMES[outcome])
  if (entry.kind === 'wait') return pressed && chat?.status !== 'stopping' && !chat?.lastTurn?.stopped ? OUTCOMES.answered : undefined
  if (entry.kind === 'question')
    return said(chat?.items.findLast((i): i is QuestionItem => i.kind === 'question' && i.requestId === entry.question.requestId)?.outcome)
  const id = entry.permission.requestId
  const asked = chat?.items
    .flatMap((i) => (i.kind === 'permission' ? [i] : i.kind === 'tool' && i.permission ? [i.permission] : []))
    .findLast((p) => p.requestId === id)
  return said(asked?.outcome)
}

export const NOTHING_WAITS = 'Nothing needs you.'

/**
 * Each space as its dot on the sphere shows it, from the very cards and replies the Inbox lists, so dots, rows and
 * `sphereLine` can't disagree. Archived spaces have none, as they have no card. A space works while its own turn or a
 * subagent's runs; an extension's quiet helper isn't its work (inboxReplies).
 */
export function sphereSpaces(chats: ChatView[], entries: InboxEntry[], replies: ChatView[]): SphereSpace[] {
  const needs = new Set(entries.map((e) => e.space.id))
  const replied = new Set(replies.map((r) => r.id))
  const runs = new Set(chats.filter((c) => c.status === 'running' && !c.quiet).map((c) => lineOf(chats, c).at(-1)!.id))
  const stateOf = (id: string): SphereState => (needs.has(id) ? 'needs' : replied.has(id) ? 'reply' : runs.has(id) ? 'running' : 'idle')
  return chats
    .filter((c) => needs.has(c.id) || (!c.worker && !c.parentId && !c.archived))
    .map(({ id, name }) => ({ id, name, state: stateOf(id) }))
}

/** What the sphere shows, as one line of text: "2 running, 1 needs you, 3 replies", or that nothing does. */
export function sphereLine(spaces: readonly Pick<SphereSpace, 'state'>[]): string {
  const count = (state: SphereState) => spaces.filter((s) => s.state === state).length
  const [running, needs, replies] = [count('running'), count('needs'), count('reply')]
  const parts = [
    running && `${running} running`,
    needs && `${needs} ${needs === 1 ? 'needs' : 'need'} you`,
    replies && `${replies} ${replies === 1 ? 'reply' : 'replies'}`,
  ].filter(Boolean)
  if (parts.length) return parts.join(', ')
  return spaces.length ? NOTHING_WAITS : 'No spaces yet'
}
