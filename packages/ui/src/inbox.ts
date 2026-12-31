import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { isUnread, type ChatWait, type ClientMessage } from '@kothar/core/shared'
import { draftOf } from './drafts.ts'
import { openInbox } from './inbox-shown.ts'
import { goesOnByItself, lineOf, pendingIn, type ChatView, type Item, type Permission } from './state.ts'

/** The Inbox's id among the left sidebar's launchers. */
export const INBOX_ID = 'inbox'
/** What a notification opens to show the Inbox rather than a chat; no chat id has a colon. */
export const INBOX_TARGET = ':inbox'

export type QuestionItem = Extract<Item, { kind: 'question' }>

/** One card that blocks an agent until the user answers it, wherever its chat is. */
export type InboxEntry = {
  key: string
  chat: ChatView
  // The top-level chat it belongs to: the space.
  space: ChatView
  // When it started waiting (epoch ms).
  since: number
} & ({ kind: 'permission'; permission: Permission } | { kind: 'question'; question: QuestionItem } | { kind: 'wait'; wait: ChatWait })

// When each wait was first seen: waits carry no time of their own.
const waitSeen = new Map<string, number>()

const askedAt = (chat: ChatView, type: 'permission.requested' | 'question.asked', requestId: string) => {
  // The last with this id: an engine may start its ids again each session.
  const entry = chat.entries?.findLast((e) => e.type === type && 'requestId' in e && e.requestId === requestId)
  const at = entry && 'at' in entry ? Date.parse(entry.at) : NaN
  return Number.isNaN(at) ? undefined : at
}

// A wait starts during its chat's latest step, so that step's time stands in for a wait first seen after a reload.
const latestAt = (chat: ChatView) => {
  const last = chat.entries?.findLast((e) => 'at' in e)
  const at = last && 'at' in last ? Date.parse(last.at) : NaN
  return Number.isNaN(at) ? undefined : at
}

/** Every card waiting on the user, in every chat that isn't archived, oldest first. */
export function inboxEntries(chats: ChatView[], now = Date.now()): InboxEntry[] {
  const entries: InboxEntry[] = []
  const seen = new Set<string>()
  for (const chat of chats) {
    const line = lineOf(chats, chat)
    const space = line.at(-1)!
    if (line.some((c) => c.archived)) continue
    const base = { chat, space }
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

// Not done yet: at work, waiting on something (the user, a usage limit), or with a message still to go.
export const goingOn = (chat: ChatView) => chat.status !== 'idle' || !!chat.queue.length || !!chat.waits?.length

// Spaces whose subagents are still at work, or about to be: they hear back from those and go on, so they aren't done.
export function busyBelow(chats: ChatView[]) {
  const busy = new Set<string>()
  for (const chat of chats) if (chat.worker && !chat.quiet && goingOn(chat)) busy.add(lineOf(chats, chat).at(-1)!.id)
  return busy
}

// Replies the user is done with here, by chat, as the turn they answered (doneAt): gone at once, and while the core can't
// be told (chat.read is dropped with no connection). A later turn brings the space back.
const cleared = new Map<string, string>()
let clears = 0
const clearListeners = new Set<() => void>()
const onClears = (listener: () => void) => (clearListeners.add(listener), () => void clearListeners.delete(listener))

/** The user is done with the space's reply (sent an answer, Done, Open chat): its row goes, and it's read. */
export function clearReply({ id, doneAt = '' }: ChatView, send: (m: ClientMessage) => void) {
  cleared.set(id, doneAt)
  clears++
  clearListeners.forEach((listener) => listener())
  send({ type: 'chat.read', chatId: id })
}

/**
 * The spaces that finished something the user hasn't seen, newest first. doneAt marks every turn's end, so of the
 * sidebar's unread ones this leaves out any still going (its subagents at work, a message queued, a wait) and any the
 * user stopped, which has no answer to read. One that failed stays, and says so. watched: the chat they're looking at now. kept: the one whose row is open,
 * which stays even if the space starts working again, so a reply being typed isn't pulled away. writes: that one's being
 * answered, so it stays though it was read in another window too; only being done with it here clears it.
 */
export function inboxReplies(chats: ChatView[], watched?: string, kept?: string, writes = false): ChatView[] {
  const unread = (c: ChatView) => isUnread(c) || (writes && c.id === kept && !!c.doneAt)
  const unseen = chats.filter((c) => c.id !== watched && !c.worker && !c.parentId && !c.archived && unread(c) && cleared.get(c.id) !== c.doneAt)
  if (!unseen.length) return unseen
  const busy = busyBelow(chats)
  return unseen
    .filter((c) => c.id === kept || (!goingOn(c) && !busy.has(c.id) && !c.lastTurn?.stopped))
    .sort((a, b) => b.doneAt!.localeCompare(a.doneAt!))
}

/** The user is answering this space from its row: its box holds words, or the cursor. */
const answers = (id: string) => !!draftOf(id) || !!document.activeElement?.matches(`[data-inbox-of="${CSS.escape(id)}"] [data-reply-box]`)

/** inboxReplies, kept current as the user clears them. */
export function useReplies(chats: ChatView[], watched?: string, kept?: string) {
  const count = useSyncExternalStore(onClears, () => clears)
  const writes = !!kept && answers(kept)
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- count: what's cleared is kept outside React
  return useMemo(() => inboxReplies(chats, watched, kept, writes), [chats, watched, kept, writes, count])
}

const newReplies = (n: number) => `${n} new ${n === 1 ? 'reply' : 'replies'}`

/**
 * The icon's accessible name: "Home, 2 waiting, 1 new reply", or "Home" when there's nothing. download: an extension
 * the user hasn't seen the card of needs one.
 */
export const inboxLabel = (count: number, download = false, replies = 0) =>
  ['Home', count && `${count} waiting`, replies && newReplies(replies), download && 'an extension needs a download'].filter(Boolean).join(', ')

/** What the live region says when the count changes: only when it goes up. */
export const inboxAnnouncement = (before: number, after: number) =>
  after > before ? `${after} ${after === 1 ? 'thing needs' : 'things need'} you on Home` : undefined
/** The same for replies. */
export const repliesAnnouncement = (before: number, after: number) => (after > before ? `${newReplies(after)} on Home` : undefined)

/** The current time, every `ms`, for words like "waiting 4 min" that age. */
export function useNow(ms = 30_000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(timer)
  }, [ms])
  return now
}

/** Opens what a clicked notification points at: the Inbox, or a chat. */
export const openNotice = (target: string, openChat: (chatId: string) => void) =>
  target === INBOX_TARGET ? openInbox() : openChat(target)

let waitingNow = { count: 0, download: false, replies: 0 }
const waitingListeners = new Set<() => void>()

/**
 * What the Inbox holds, for its row at the top of the left sidebar (inbox-badge.tsx). count: the cards blocked on the
 * user. download (an extension's card they haven't seen) and replies (spaces that finished) wait on nobody, so they're a
 * quiet mark there and never part of the count.
 */
export function setWaiting(count: number, download = false, replies = 0) {
  if (count === waitingNow.count && download === waitingNow.download && replies === waitingNow.replies) return
  waitingNow = { count, download, replies }
  waitingListeners.forEach((listener) => listener())
}

export const useWaiting = () =>
  useSyncExternalStore(
    (listener) => (waitingListeners.add(listener), () => void waitingListeners.delete(listener)),
    () => waitingNow,
  )
