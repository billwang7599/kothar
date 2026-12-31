// Where the Inbox's message box (inbox-compose.tsx) writes to. Apart from it, as launch code hands the box a space made for
// it, and gives back a message the core refused; the box itself loads with the Inbox.
import { useSyncExternalStore } from 'react'
import { FIRST_SPACE_ID } from '@kothar/core/shared'
import { fresh } from './chat/outbox.ts'
import { computerKey } from './computer-key.ts'
import { draftOf } from './drafts.ts'
import { INBOX_TARGET } from './inbox.ts'

/** A space the box is set to. Its name too, to say which one it was should it go. */
type InboxTo = { id: string; name: string }

const TO = computerKey('kothar.inboxTo')
function save(value?: InboxTo) {
  try {
    if (value) localStorage.setItem(TO, JSON.stringify(value))
    else localStorage.removeItem(TO)
  } catch {
    // No room: it's kept while the window is open.
  }
}
// Only for words still waiting to go to it: an empty box starts on the default.
function savedTo(): InboxTo | undefined {
  try {
    const to = JSON.parse((draftOf(INBOX_TARGET).trim() && localStorage.getItem(TO)) || 'null') as Partial<InboxTo> | null
    return typeof to?.id === 'string' && typeof to.name === 'string' ? { id: to.id, name: to.name } : undefined
  } catch {
    return undefined
  }
}

let to = savedTo()
// The one the last message went to, for its name should that message come back from a space that's gone.
let before: InboxTo | undefined
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener))

/**
 * The space the user picked, or was typing to: it holds until they send or pick another, whatever else happens. None:
 * the box is on its default (defaultSpace).
 */
export const inboxTo = () => to
export const useInboxTo = () => useSyncExternalStore(subscribe, inboxTo)
export function setInboxTo(next?: InboxTo) {
  if (next?.id === to?.id && next?.name === to?.name) return
  before = to ?? before
  to = next
  save(next)
  listeners.forEach((listener) => listener())
}

/**
 * The space a message goes to unless the user says otherwise: the main chat, by its id whatever it's called, else (gone) the
 * first space in the sidebar's order, which `spaces` is in.
 */
export const defaultSpace = <Space extends { id: string }>(spaces: readonly Space[]) => spaces.find((s) => s.id === FIRST_SPACE_ID) ?? spaces[0]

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
