// Messages sent while this window is offline. The computer saying it's offline doesn't close the window's socket, so a
// message handed to it then could sit unseen in the socket until the network is back: the box cleared, and nothing
// showed it was waiting (sweep2 OF-01). Instead the window holds it here, shows it as a queued row ("You're offline.
// Sends when you're back.", with × to take it back), and sends it once the computer is back online and the window is
// connected to Kothar. Kept in sessionStorage, so a reload doesn't lose it and another window never sends it twice.
//
// sessionStorage holds about 5 MB, and a pasted picture rides a message inline (up to 10 MB), so a held message may not
// fit. Then its inline files are parked in IndexedDB under the held message's id, and sessionStorage keeps the rest
// (parked: true); after a reload they're read back before anything is sent, so the order holds. If even that fails,
// hold says so and the user is told (NOT_KEPT): the message still goes while the window stays open. A parked file gone
// by the time it's read back (storage cleared) leaves its message held and marked lost, never sent without it, and its
// row says so (LOST_IN_RELOAD) until the user takes it back.
//
// Duplicating a tab copies its sessionStorage (MDN, Window.sessionStorage), so the copy would restore the same held
// messages and both tabs would send them. What a window holds is saved with a random id of its own (OUTBOX_TAB_KEY).
// A window that restores held messages first asks the window's other tabs (a BroadcastChannel) whether one still holds
// that id; the tab it was copied from answers, and the copy lets them go (never their parked files, which are shared)
// and takes an id of its own. A reload finds nobody to answer and keeps them. Two tabs restoring the same id at once
// (both reopened) answer each other, and the one with the lower load id keeps it. Nothing is sent until that's settled.
import { useMemo, useSyncExternalStore } from 'react'
import type { ClientMessage, Upload } from '@kothar/core/shared'
import { computerKey } from '../computer-key.ts'

export type HeldSend = Extract<ClientMessage, { type: 'chat.send' }>

/**
 * A message the window holds until it's back online: what to send, and the names of its attachments for its row.
 * parked: its inline files wait in IndexedDB (they didn't fit in sessionStorage). lost: they were gone after a reload.
 */
export type Held = { id: string; message: HeldSend; names?: string[]; parked?: true; lost?: true }

type Storage = { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }

/** Where a held message's inline files wait when they don't fit in sessionStorage, by the held message's id. */
type Parked = {
  put(id: string, attachments: Upload[]): Promise<void>
  get(id: string): Promise<Upload[] | undefined>
  drop(id: string): void
}

export const OUTBOX_KEY = 'kothar.outbox'
/** The id of what this tab holds, saved beside it, so a duplicated tab's copy can be told from a reload. */
const OUTBOX_TAB_KEY = 'kothar.outbox.tab'
/** How long a restoring window waits for another tab to say it holds the same messages. */
export const CLAIM_MS = 150

/** The window's other tabs on the same origin (a BroadcastChannel). */
export type Tabs = { postMessage(message: unknown): void; addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void }
type Claim = { kind: 'ask'; tab: string; from: string } | { kind: 'have'; tab: string; to: string }
/** Told when a message sent offline can't be kept if the window reloads (no room for it). */
export const NOT_KEPT = "This message is too big to keep if the window reloads. Keep it open, and it sends when you're back online."
/** On a held message's row whose files were lost in a reload. */
export const LOST_IN_RELOAD = "Lost in a reload, so it won't send. Take it back and attach again:"
const NONE: Held[] = []

const browserStorage = (): Storage | undefined => (typeof sessionStorage === 'undefined' ? undefined : sessionStorage)

const inline = (h: Held) => h.message.attachments?.some((a) => 'base64' in a) === true

// Not crypto.randomUUID: made as the window loads, and that's missing outside a secure context (a page over plain http).
const fresh = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`

/** tabs: the window's other tabs, to tell a duplicated tab's copy of held messages from a reload (none: not checked). */
export function createOutbox(storage: () => Storage | undefined = browserStorage, parked: Parked | undefined = browserParked(), tabs?: Tabs) {
  // Held for the computer this window shows (computer-key.ts): a switch reloads the window, and another computer's held
  // messages are never read here, so never sent here.
  const heldKey = computerKey(OUTBOX_KEY)
  const tabKey = computerKey(OUTBOX_TAB_KEY)
  let held: Held[] | undefined
  // This window load, and the id of what it holds (inherited from storage while its restored messages are claimed).
  const load = fresh()
  let tab = fresh()
  // Restored messages still being claimed: whether another tab said it holds them (this one is its copy).
  let claiming: { copy: boolean } | undefined
  // Held messages whose inline files are parked: saved without them.
  const parkedIds = new Set<string>()
  // Reading back the files parked before a reload; nothing is sent until it's done.
  let restoring: Promise<void> | undefined
  const listeners = new Set<() => void>()
  const changed = () => {
    for (const listener of listeners) listener()
  }
  const read = (): Held[] => {
    if (held) return held
    try {
      const saved = JSON.parse(storage()?.getItem(heldKey) ?? '[]')
      held = Array.isArray(saved) && saved.length ? saved : NONE
    } catch {
      held = NONE
    }
    const waiting = held!.filter((h) => h.parked && !h.lost)
    for (const h of held!) if (h.parked) parkedIds.add(h.id)
    if (held!.length && tabs) restoring = claim(held!, waiting)
    else if (waiting.length) restoring = restore(waiting)
    return held!
  }
  // Asks the other tabs whether one holds what this window restored; if one does, this is a duplicated tab's copy,
  // which lets those messages go (anything held since stays) and takes an id of its own.
  const claim = async (restored: Held[], waiting: Held[]) => {
    tab = storage()?.getItem(tabKey) ?? tab
    const asking = (claiming = { copy: false })
    tabs!.postMessage({ kind: 'ask', tab, from: load } satisfies Claim)
    await new Promise((done) => setTimeout(done, CLAIM_MS))
    claiming = undefined
    if (!asking.copy) return waiting.length ? restore(waiting) : void (restoring = undefined)
    restoring = undefined
    const copied = new Set(restored.map((h) => h.id))
    // Their parked files are the other tab's too (IndexedDB is shared): forgotten here, never dropped.
    for (const id of copied) parkedIds.delete(id)
    tab = fresh()
    write(read().filter((h) => !copied.has(h.id)))
  }
  tabs?.addEventListener('message', ({ data }) => {
    const claim = data as Claim
    if (claim?.kind === 'have' && claim.to === load && claiming) claiming.copy = true
    // Holding that id: answer, unless this tab is restoring it too and the asker's load id is lower.
    if (claim?.kind === 'ask' && claim.from !== load && claim.tab === tab && held?.length && !(claiming && claim.from < load)) {
      tabs.postMessage({ kind: 'have', tab, to: claim.from } satisfies Claim)
    }
  })
  const restore = async (waiting: Held[]) => {
    const found = await Promise.all(waiting.map((h) => (parked ? parked.get(h.id).catch(() => undefined) : undefined)))
    const back = new Map(waiting.map((h, i) => [h.id, found[i]]))
    restoring = undefined
    write(
      read().map((h) => {
        if (!back.has(h.id)) return h
        const attachments = back.get(h.id)
        return attachments ? { ...h, message: { ...h.message, attachments } } : { ...h, lost: true as const }
      }),
    )
  }
  // As saved: a parked message without its inline files.
  const stored = (h: Held): Held => {
    if (!parkedIds.has(h.id)) return h
    const message = { ...h.message }
    delete message.attachments
    return { ...h, message, parked: true }
  }
  // Saves what's held; false if it didn't fit.
  const save = (next: Held[]) => {
    try {
      if (next.length) {
        storage()?.setItem(heldKey, JSON.stringify(next.map(stored)))
        storage()?.setItem(tabKey, tab)
      } else {
        storage()?.removeItem(heldKey)
        storage()?.removeItem(tabKey)
      }
      return true
    } catch {
      return false
    }
  }
  const write = (next: Held[]) => {
    held = next.length ? next : NONE
    const saved = save(held)
    changed()
    return saved
  }
  const letGo = (ids: Iterable<string>) => {
    for (const id of ids) if (parkedIds.delete(id)) parked?.drop(id)
  }
  // Didn't fit: parks the inline files of what's held and saves the rest. Whether it's all kept now.
  const park = async () => {
    if (!parked) return false
    const toPark = read().filter((h) => inline(h) && !parkedIds.has(h.id))
    try {
      for (const h of toPark) await parked.put(h.id, h.message.attachments!)
    } catch {
      return false
    }
    // Any taken back or sent meanwhile isn't parked after all.
    const still = new Set(read().map((h) => h.id))
    for (const h of toPark) {
      if (still.has(h.id)) parkedIds.add(h.id)
      else parked.drop(h.id)
    }
    return toPark.length > 0 && save(read())
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  const flush = (send: (message: ClientMessage) => unknown) => {
    const out = read()
    if (restoring) {
      // After the parked files are back; the window may have gone offline or lost its socket meanwhile, and the
      // caller's send then says it couldn't (false), which keeps them.
      void restoring.then(() => flush(send))
      return
    }
    if (!out.some((h) => !h.lost)) return
    // Sent in order; a lost one stays (its row says so), and whatever the socket couldn't take stays too.
    const sent = new Set<string>()
    for (const h of out) {
      if (h.lost) continue
      if (send(h.message) === false) break
      sent.add(h.id)
    }
    if (!sent.size) return
    write(read().filter((h) => !sent.has(h.id)))
    letGo(sent)
  }
  return {
    /** Every held message, oldest first (the same array until one is held, dropped or sent). */
    all: read,
    subscribe,
    /**
     * Holds a message, shown at once. Whether it's kept if the window reloads: false when there's no room for it even
     * with its files parked (the caller tells the user, NOT_KEPT); it still sends while the window stays open.
     */
    hold(message: HeldSend, names?: string[]): Promise<boolean> {
      // Unique across reloads too: a parked file is found by it.
      const id = `held-${crypto.randomUUID()}`
      if (write([...read(), { id, message, ...(names?.length && { names }) }])) return Promise.resolve(true)
      return park()
    },
    /** Takes a held message back before it's sent (its row's ×); false when it's gone already. */
    drop(id: string) {
      if (!read().some((h) => h.id === id)) return false
      write(read().filter((h) => h.id !== id))
      letGo([id])
      return true
    },
    /**
     * Sends every held message, every chat's, in the order they were sent, and forgets them. send returns false when
     * it couldn't (the socket closed), which keeps that one and the ones after it held.
     */
    flush,
  }
}

type Outbox = ReturnType<typeof createOutbox>

/** The window's parked files, in IndexedDB, which holds far more than sessionStorage; none where it's missing. */
function browserParked(): Parked | undefined {
  if (typeof indexedDB === 'undefined') return undefined
  const STORE = 'held'
  let opening: Promise<IDBDatabase> | undefined
  const database = () =>
    (opening ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(computerKey('kothar-outbox'), 1)
      request.onupgradeneeded = () => request.result.createObjectStore(STORE)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    }))
  const run = async <T>(mode: IDBTransactionMode, make: (store: IDBObjectStore) => IDBRequest<T>) => {
    const db = await database()
    return new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode)
      const request = make(transaction.objectStore(STORE))
      // Written only once the transaction is done, so a reload right after finds it.
      transaction.oncomplete = () => resolve(request.result)
      transaction.onerror = () => reject(transaction.error ?? request.error)
      transaction.onabort = () => reject(transaction.error ?? request.error)
    })
  }
  return {
    put: async (id, attachments) => void (await run('readwrite', (s) => s.put(attachments, id))),
    get: (id) => run<Upload[] | undefined>('readonly', (s) => s.get(id) as IDBRequest<Upload[] | undefined>),
    drop: (id) => void run('readwrite', (s) => s.delete(id)).catch(() => {}),
  }
}

/** The window's other tabs, where the browser has BroadcastChannel. */
const browserTabs = (): Tabs | undefined =>
  typeof window === 'undefined' || typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(computerKey('kothar.outbox'))

export const outbox = createOutbox(browserStorage, browserParked(), browserTabs())

/** The messages this window holds for one chat, kept current. */
export function useHeld(chatId: string, box: Outbox = outbox): Held[] {
  const all = useSyncExternalStore(box.subscribe, box.all, () => NONE)
  return useMemo(() => {
    const mine = all.filter((h) => h.message.chatId === chatId)
    return mine.length ? mine : NONE
  }, [all, chatId])
}
