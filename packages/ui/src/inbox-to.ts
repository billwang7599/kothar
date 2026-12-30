// Where the Inbox's message box (inbox-compose.tsx) writes to. Apart from it, as launch code notes what the user wrote to,
// hands the box a space made for it, and gives back a message the core refused; the box itself loads with the Inbox.
import { useSyncExternalStore } from 'react'
import { fresh } from './chat/outbox.ts'
import { computerKey } from './computer-key.ts'
import { draftOf } from './drafts.ts'
import { INBOX_TARGET } from './inbox.ts'

/** A space the box is set to. Its name too, to say which one it was should it go. */
type InboxTo = { id: string; name: string }

const TO = computerKey('kothar.inboxTo')
const WROTE = computerKey('kothar.lastWroteTo')
const saved = (key: string) => (typeof localStorage === 'undefined' ? null : localStorage.getItem(key))
function save(key: string, value?: string) {
  try {
    if (value === undefined) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // No room: it's kept while the window is open.
  }
}
function savedTo(): InboxTo | undefined {
  try {
    const to = JSON.parse(saved(TO) ?? 'null') as Partial<InboxTo> | null
    return typeof to?.id === 'string' && typeof to.name === 'string' ? { id: to.id, name: to.name } : undefined
  } catch {
    return undefined
  }
}

let to = savedTo()
let wrote = saved(WROTE)
// The one the last message went to, for its name should that message come back from a space that's gone.
let before: InboxTo | undefined
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener))

/**
 * The space the user picked, or was typing to: it holds until they send or pick another, whatever else happens. None:
 * the box offers the one last written to.
 */
export const useInboxTo = () => useSyncExternalStore(subscribe, () => to)
export function setInboxTo(next?: InboxTo) {
  if (next?.id === to?.id && next?.name === to?.name) return
  before = to ?? before
  to = next
  save(TO, next && JSON.stringify(next))
  listeners.forEach((listener) => listener())
}

/** The user wrote to this chat, from anywhere in the window. */
export function wroteTo(chatId: string) {
  if (chatId !== wrote) save(WROTE, (wrote = chatId))
}
export const lastWroteTo = () => wrote

// A message's id says it came from the box, so one refused finds its way back, after a reload too.
const FROM_INBOX = 'inbox-'
export const inboxSendId = () => FROM_INBOX + fresh()

/**
 * Whose message box a refused message goes back in: the Inbox's, set to that space again, if it came from there. Not
 * over words since typed there for another space: then the chat's own has it.
 */
export function refusedBox({ chatId, id }: { chatId: string; id?: string }) {
  if (!id?.startsWith(FROM_INBOX) || (draftOf(INBOX_TARGET).trim() && to && to.id !== chatId)) return chatId
  if (to?.id !== chatId) setInboxTo(before?.id === chatId ? before : { id: chatId, name: 'That space' })
  return INBOX_TARGET
}
