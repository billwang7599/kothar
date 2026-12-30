import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ChatWait } from '@kothar/core/shared'
import { spanWords } from '@kothar/core/shared'
import { currentPopup, openPopup } from './panel-tab.ts'
import { goesOnByItself, lineOf, pendingIn, type ChatView, type Item, type Permission } from './state.ts'

/** The Inbox's id in the popup slot (it opens from its button in the top bar). */
export const INBOX_ID = 'inbox'
/** What a notification opens to show the Inbox rather than a chat; no chat id has a colon. */
export const INBOX_TARGET = ':inbox'

export type QuestionItem = Extract<Item, { kind: 'question' }>

/** One card that blocks an agent until the user answers it, wherever its chat is. */
export type InboxEntry = {
  key: string
  chat: ChatView
  // The top-level chat it belongs to: the space, or Home.
  space: ChatView
  // When it started waiting (epoch ms).
  since: number
  // The agent's last line of text before it, for context.
  context?: string
} & ({ kind: 'permission'; permission: Permission } | { kind: 'question'; question: QuestionItem } | { kind: 'wait'; wait: ChatWait })

type InboxGroup = { space: ChatView; entries: InboxEntry[] }

// When each wait was first seen: waits carry no time of their own.
const waitSeen = new Map<string, number>()

const askedAt = (chat: ChatView, type: 'permission.requested' | 'question.asked', requestId: string) => {
  const entry = chat.entries?.find((e) => e.type === type && 'requestId' in e && e.requestId === requestId)
  const at = entry && 'at' in entry ? Date.parse(entry.at) : NaN
  return Number.isNaN(at) ? undefined : at
}

// A wait starts during its chat's latest step, so that step's time stands in for a wait first seen after a reload.
const latestAt = (chat: ChatView) => {
  const last = chat.entries?.findLast((e) => 'at' in e)
  const at = last && 'at' in last ? Date.parse(last.at) : NaN
  return Number.isNaN(at) ? undefined : at
}

/** The last line of the agent's latest reply, as one line of plain text. */
export function lastLine(chat: ChatView): string | undefined {
  const text = chat.items.findLast((i): i is Extract<Item, { kind: 'text' }> => i.kind === 'text')?.text
  const line = text
    ?.split('\n')
    .map((l) => l.replace(/^[#>*\-\s]+/, '').replace(/[*_`]/g, '').trim())
    .findLast(Boolean)
  return line || undefined
}

/** Every card waiting on the user, in every chat that isn't archived, oldest first. */
export function inboxEntries(chats: ChatView[], now = Date.now()): InboxEntry[] {
  const entries: InboxEntry[] = []
  const seen = new Set<string>()
  for (const chat of chats) {
    const line = lineOf(chats, chat)
    const space = line.at(-1)!
    if (line.some((c) => c.archived)) continue
    const context = lastLine(chat)
    const base = { chat, space, ...(context && { context }) }
    for (const permission of pendingIn(chat)) {
      const key = `${chat.id}\u0000${permission.requestId}`
      entries.push({ ...base, key, kind: 'permission', permission, since: askedAt(chat, 'permission.requested', permission.requestId) ?? now })
    }
    if (chat.status === 'waiting') {
      for (const item of chat.items) {
        if (item.kind !== 'question' || item.outcome !== 'pending') continue
        const key = `${chat.id}\u0000${item.requestId}`
        entries.push({ ...base, key, kind: 'question', question: item, since: askedAt(chat, 'question.asked', item.requestId) ?? now })
      }
    }
    for (const wait of chat.waits ?? []) {
      // Waiting out a dropped connection or a usage limit continues by itself: nothing for the user to do, so no entry
      // and no badge.
      if (goesOnByItself(wait)) continue
      const key = `${chat.id}\u0000${wait.extension}\u0000${wait.text}`
      seen.add(key)
      if (!waitSeen.has(key)) waitSeen.set(key, latestAt(chat) ?? now)
      entries.push({ ...base, key, kind: 'wait', wait, since: waitSeen.get(key)! })
    }
  }
  for (const key of waitSeen.keys()) if (!seen.has(key)) waitSeen.delete(key)
  return entries.sort((a, b) => a.since - b.since)
}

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

/** The icon's accessible name: "Inbox, 2 waiting", or "Inbox" when nothing waits. mark: it has its quiet mark. */
export const inboxLabel = (count: number, mark = false) =>
  `Inbox${count ? `, ${count} waiting` : ''}${mark ? ', an extension needs a download' : ''}`

/** What the live region says when the count changes: only when it goes up. */
export const inboxAnnouncement = (before: number, after: number) =>
  after > before ? `${after} ${after === 1 ? 'card needs' : 'cards need'} you in the Inbox` : undefined

/** "space › subagent" for a card from a chat below its space, else the space's name. */
/** Who the card is from under its space's own heading: a subagent's name, or nothing when it's the space's lead. */
export const fromInSpace = (entry: InboxEntry) => (entry.chat.id === entry.space.id ? undefined : entry.chat.name)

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
    const outcome = chat?.items.find((i): i is QuestionItem => i.kind === 'question' && i.requestId === entry.question.requestId)?.outcome
    return outcome === 'skipped' ? 'Skipped' : outcome === 'cancelled' ? 'Cancelled' : 'Answered'
  }
  const id = entry.permission.requestId
  const outcome = chat?.items
    .flatMap((i) => (i.kind === 'permission' ? [i] : i.kind === 'tool' && i.permission ? [i.permission] : []))
    .find((p) => p.requestId === id)?.outcome
  return outcome === 'denied' ? 'Denied' : outcome === 'cancelled' ? 'Cancelled' : 'Approved'
}

/** The current time, every `ms`, for words like "waiting 4 min" that age. */
export function useNow(ms = 30_000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(timer)
  }, [ms])
  return now
}

export const openInbox = () => openPopup(INBOX_ID)
export const toggleInbox = () => openPopup(currentPopup() === INBOX_ID ? null : INBOX_ID)

/** Opens what a clicked notification points at: the Inbox, or a chat. */
export const openNotice = (target: string, openChat: (chatId: string) => void) =>
  target === INBOX_TARGET ? openInbox() : openChat(target)

export const NOTHING_WAITS = 'Nothing needs you.'
/** What fills the Inbox, under its empty line. */
export const INBOX_FILLS = 'Approvals and questions from every space land here.'

let waitingNow = { count: 0, mark: false }
const waitingListeners = new Set<() => void>()

/**
 * The Inbox's count, for its row at the top of the left sidebar (inbox-badge.tsx). mark: it holds an extension's card the
 * user hasn't seen, which waits on nobody, so it's a quiet mark and never part of the count.
 */
export function setWaiting(count: number, mark = false) {
  if (count === waitingNow.count && mark === waitingNow.mark) return
  waitingNow = { count, mark }
  waitingListeners.forEach((listener) => listener())
}

export const useWaiting = () =>
  useSyncExternalStore(
    (listener) => (waitingListeners.add(listener), () => void waitingListeners.delete(listener)),
    () => waitingNow,
  )
