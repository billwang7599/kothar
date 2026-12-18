// Messages sent while this window is offline. The computer saying it's offline doesn't close the window's socket, so a
// message handed to it then could sit unseen in the socket until the network is back: the box cleared, and nothing
// showed it was waiting (sweep2 OF-01). Instead the window holds it here, shows it as a queued row ("You're offline.
// Sends when you're back.", with × to take it back), and sends it once the computer is back online and the window is
// connected to Kothar. Kept in sessionStorage, so a reload doesn't lose it and another window never sends it twice.
import { useMemo, useSyncExternalStore } from 'react'
import type { ClientMessage } from '@kothar/core/shared'

export type HeldSend = Extract<ClientMessage, { type: 'chat.send' }>

/** A message the window holds until it's back online: what to send, and the names of its attachments for its row. */
export type Held = { id: string; message: HeldSend; names?: string[] }

type Storage = { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }

export const OUTBOX_KEY = 'kothar.outbox'
const NONE: Held[] = []

const browserStorage = (): Storage | undefined => (typeof sessionStorage === 'undefined' ? undefined : sessionStorage)

export function createOutbox(storage: () => Storage | undefined = browserStorage) {
  let held: Held[] | undefined
  let count = 0
  const listeners = new Set<() => void>()
  const read = (): Held[] => {
    if (held) return held
    try {
      const saved = JSON.parse(storage()?.getItem(OUTBOX_KEY) ?? '[]')
      held = Array.isArray(saved) ? saved : NONE
    } catch {
      held = NONE
    }
    return held!
  }
  const write = (next: Held[]) => {
    held = next.length ? next : NONE
    try {
      if (next.length) storage()?.setItem(OUTBOX_KEY, JSON.stringify(next))
      else storage()?.removeItem(OUTBOX_KEY)
    } catch {}
    for (const listener of listeners) listener()
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  return {
    /** Every held message, oldest first (the same array until one is held, dropped or sent). */
    all: read,
    subscribe,
    hold(message: HeldSend, names?: string[]) {
      const id = `held-${Date.now().toString(36)}-${(count++).toString(36)}`
      write([...read(), { id, message, ...(names?.length && { names }) }])
    },
    /** Takes a held message back before it's sent (its row's ×). */
    drop(id: string) {
      if (read().some((h) => h.id === id)) write(read().filter((h) => h.id !== id))
    },
    /** Sends every held message, every chat's, in the order they were sent, and forgets them. */
    flush(send: (message: ClientMessage) => void) {
      const out = read()
      if (!out.length) return
      write(NONE)
      for (const h of out) send(h.message)
    },
  }
}

export type Outbox = ReturnType<typeof createOutbox>

export const outbox = createOutbox()

/** The messages this window holds for one chat, kept current. */
export function useHeld(chatId: string, box: Outbox = outbox): Held[] {
  const all = useSyncExternalStore(box.subscribe, box.all, () => NONE)
  return useMemo(() => {
    const mine = all.filter((h) => h.message.chatId === chatId)
    return mine.length ? mine : NONE
  }, [all, chatId])
}
