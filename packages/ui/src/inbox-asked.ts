// What the user asked from the Inbox's message box and hasn't had an answer to yet: each space's latest, so the Inbox can
// say it's being worked on where its answer will be. Launch code, as what happens to it is heard whatever the window
// shows; the row is inbox-reply.tsx's.
import { useMemo, useSyncExternalStore } from 'react'
import { isUnread, type ClientMessage, type CoreMessage } from '@kothar/core/shared'
import { outbox, type Held } from './chat/outbox.ts'
import { computerKey } from './computer-key.ts'
import { busyBelow, clearReply, goingOn } from './inbox.ts'
import { goesOnByItself, type ChatView, type Shown } from './state.ts'

/**
 * id: the message's, as it was sent. text: its start, as the row shows it. before: the space's doneAt when the message
 * went, or once it was taken in: a later one is its answer's. taken: it's in the chat's log. answers: it answers the
 * space's reply (doneAt), which is read only once Kothar has the message: refused, that reply's row is as it was. here:
 * from the reply's own row, which goes then; else from the message box, and the row goes on to the next answer.
 */
export type Asked = { id: string; text: string; at: string; before?: string; taken?: true; answers?: string; here?: true }

/** What's happening to it, for its row's end. sending: a reply on its way, which Kothar hasn't answered for yet. */
export type Asking = { text: string; at: string; state: 'working' | 'queued' | 'unsent' | 'paused' | 'sending' }

const TEXT_CHARS = 300
const KEY = computerKey('kothar.inboxAsked')
type All = Readonly<Record<string, Asked>>

// Kept as long as the window is, so a reload shows it again.
function saved(): All {
  try {
    const all: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? '{}')
    return typeof all === 'object' && all ? (all as All) : {}
  } catch {
    return {}
  }
}
let all = saved()
// Those a page before this one sent.
const older = new Set(Object.values(all).map((one) => one.id))
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener))

function set(spaceId: string, asked?: Asked) {
  if (!asked && !all[spaceId]) return
  const { [spaceId]: _, ...others } = all
  all = asked ? { ...others, [spaceId]: asked } : others
  try {
    sessionStorage.setItem(KEY, JSON.stringify(all))
  } catch {
    // No room: it's known while the window is open.
  }
  listeners.forEach((listener) => listener())
}

/**
 * A message goes to the space from the Inbox. It takes the place of one asked before. reply: to what the space finished,
 * from that row (here), or from the message box (there).
 */
export const asked = (space: ChatView, id: string, text: string, reply?: 'here' | 'there') =>
  set(space.id, { id, text: text.trim().slice(0, TEXT_CHARS), at: new Date().toISOString(), before: space.doneAt, ...(reply && { answers: space.doneAt ?? '' }), ...(reply === 'here' && { here: true }) })

/** Kothar has the message with this id. What it replied to is read, unless there's more since, and a reply from there goes. */
export function askedTaken(id: string, chats: ChatView[], send: (m: ClientMessage) => void) {
  for (const [spaceId, one] of Object.entries(all)) {
    if (one.id !== id || one.answers === undefined) continue
    const chat = chats.find((c) => c.id === spaceId)
    if (chat?.doneAt === one.answers) clearReply(chat, send)
    if (one.here) set(spaceId)
  }
}

/** The user is done with the space's answer, or its message is gone. */
export const forgetAsked = (spaceId: string) => set(spaceId)

/** The message with this id didn't go after all: refused, or taken back before it went. */
export function askedNotSent(id: string) {
  for (const [spaceId, one] of Object.entries(all)) if (one.id === id) set(spaceId)
}

const isIts = (entry: Shown, one: Asked) =>
  // An older core logs no id.
  entry.type === 'user.message' && (entry.sent === undefined ? entry.text.trim().slice(0, TEXT_CHARS) === one.text : entry.sent === one.id)

const held = (one: Asked) => outbox.all().some((h) => h.id === one.id)
/** Still to be taken in: this window holds it, or it waits in the space's queue. */
const waits = (one: Asked, chat: ChatView) => held(one) || chat.queue.some((q) => q.sent === one.id)

/** What came from the core, once the window's chats have it: keeps what was asked in step with its space. */
export function askedHears(message: { type: string }, chatsNow: () => ChatView[], send: (m: ClientMessage) => void) {
  // Nearly always: this runs for every step of every reply.
  if (!Object.keys(all).length) return
  const action = message as CoreMessage
  const over = (one: Asked, chat: ChatView, chats: ChatView[]) =>
    !goingOn(chat) && !busyBelow(chats).has(chat.id) && !waits(one, chat) && chat.doneAt !== one.before && (!isUnread(chat) || !!chat.lastTurn?.stopped)
  switch (action.type) {
    case 'chat.entry': {
      const one = all[action.chatId]
      if (!one || action.entry.type !== 'user.message' || action.entry.from !== undefined) return
      const chat = chatsNow().find((c) => c.id === action.chatId)
      if (isIts(action.entry, one) && one.here) askedTaken(one.id, chatsNow(), send)
      else if (isIts(action.entry, one)) set(action.chatId, { ...one, taken: true, before: chat?.doneAt })
      // The user went on in the chat itself: what comes back answers that.
      else if (one.taken) set(action.chatId)
      return
    }
    case 'chat.updated': {
      const one = all[action.chat.id]
      if (!one) return
      const chats = chatsNow()
      const chat = chats.find((c) => c.id === action.chat.id)
      if (!chat || chat.archived || over(one, chat, chats)) set(action.chat.id)
      return
    }
    case 'chat.takenBack': {
      // Said just before it leaves the queue.
      const queued = chatsNow().find((c) => c.id === action.chatId)?.queue.find((q) => q.id === action.id)
      if (queued?.sent) askedNotSent(queued.sent)
      return
    }
    case 'chat.accepted':
      return askedTaken(action.id, chatsNow(), send)
    case 'chat.refused':
      return void (action.id && askedNotSent(action.id))
    case 'chat.undone':
    case 'chat.removed':
      return set(action.chatId)
    case 'snapshot': {
      const chats = chatsNow()
      for (const [spaceId, one] of Object.entries(all)) {
        const chat = chats.find((c) => c.id === spaceId)
        if (!chat || chat.archived || over(one, chat, chats)) set(spaceId)
        // A reply on its way is answered for next, unless that was to a page that's gone.
        else if (one.here) {
          if (chat.entries?.some((e) => isIts(e, one))) askedTaken(one.id, chats, send)
          else if (older.has(one.id) && !held(one)) set(spaceId)
        }
        else if (!waits(one, chat) && !goingOn(chat) && !busyBelow(chats).has(spaceId) && chat.doneAt === one.before) {
          // Kothar quit while it worked, or never had it: nothing will come.
          set(spaceId)
        } else if (chat.entries?.some((e) => isIts(e, one))) set(spaceId, { ...one, taken: true })
      }
    }
  }
}

function stateOf(one: Asked, chat: ChatView, busy: boolean, held: readonly Held[]): Asking['state'] | undefined {
  const here = held.find((h) => h.id === one.id)
  if (here && !here.flying) return 'unsent'
  if (one.here) return 'sending'
  const queued = chat.queue.find((q) => q.sent === one.id)
  if (queued && !queued.steering) return 'queued'
  if (chat.waits?.some(goesOnByItself)) return 'paused'
  // Neither going nor done yet: between two steps, such as sent and not started.
  return here || queued || busy || goingOn(chat) || chat.doneAt === one.before ? 'working' : undefined
}

const NONE: ReadonlyMap<string, Asking> = new Map()

/** What each space was asked from the Inbox and hasn't answered yet, or a closed window left unsent, by the space's id. */
export function askingOf(chats: ChatView[], every: All, held: readonly Held[]): ReadonlyMap<string, Asking> {
  if (!Object.keys(every).length && !held.length) return NONE
  const asking = new Map<string, Asking>()
  const busy = busyBelow(chats)
  for (const chat of chats) {
    const one = every[chat.id]
    const state = one && !chat.archived && stateOf(one, chat, busy.has(chat.id), held)
    if (state) asking.set(chat.id, { text: one.text, at: one.at, state })
    // A closed window left one unsent (chat/outbox.ts): nothing else here would say so. Not over an answer still unread,
    // unless it was sent after that came: a reply to it.
    const after = isUnread(chat) ? Date.parse(chat.doneAt!) : 0
    const left = state || chat.archived ? undefined : held.find((h) => h.message.chatId === chat.id && h.back && !h.flying && (h.at ?? 0) >= after)
    if (left) asking.set(chat.id, { text: left.message.text.trim().slice(0, TEXT_CHARS), at: new Date(left.at ?? 0).toISOString(), state: 'unsent' })
  }
  return asking
}

/** askingOf, kept current; and when each answer that's in was asked for, which is its row's place. */
export function useAsked(chats: ChatView[]) {
  const every = useSyncExternalStore(subscribe, () => all)
  const held = useSyncExternalStore(outbox.subscribe, outbox.all)
  return useMemo(() => ({ asking: askingOf(chats, every, held), askedAt: (spaceId: string) => every[spaceId]?.at }), [chats, every, held])
}
