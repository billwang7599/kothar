// Where a window keeps the messages it holds (outbox.ts), so closing it doesn't lose them.
//
// Each load of a window has a box of its own in localStorage, under an id made for that load; the id is in
// sessionStorage, so a reload finds the box the page before it left. Every window can read every box, so one opened
// later picks up what a closed one left (outbox-adopt.ts). It must never pick up from a window that's still open:
//
// - A window holds a Web Lock named for its box from its first save on. The browser lets go of it when the page is gone,
//   crashed or closed, and never while it's only slow or in the background.
// - Web Locks need a secure context, which a paired device on plain http doesn't have. There a window asks the others over
//   a BroadcastChannel, and one that has the box answers. Silence proves less (a phone freezes background tabs), so a
//   closing window also marks its box closed, and what comes from one neither marked nor answered for isn't sent by
//   itself. The window that was only frozen finds its box gone as it wakes, and lets go of what was in it (takenAway).
//
// A box holds its messages' inline files as long as they're small. localStorage has about 5 MB, shared with the
// drafts, so bigger ones wait in IndexedDB under their message's id, and the box says so (parked: true).
import type { Upload } from '@kothar/core/shared'
import { computerKey } from '../computer-key.ts'
import { fileStore } from './kept-uploads.ts'
import type { Held } from './outbox.ts'

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/** Where held messages' inline files wait when they're too big for localStorage, by the message's id. */
export type Parked = {
  put(id: string, attachments: Upload[]): Promise<void>
  get(id: string): Promise<Upload[] | undefined>
  drop(id: string): void
}
/** The other windows on the same origin (a BroadcastChannel). */
export type Tabs = { postMessage(message: unknown): void; addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void }
export type Locks = { request(name: string, options: { ifAvailable?: boolean; signal?: AbortSignal }, run: (lock: unknown) => unknown): Promise<unknown> }

/** What a box is kept with. local: every window's (localStorage); session: this one's, across its reloads. */
export type Kept = { local: Store & Pick<Storage, 'key' | 'length'>; session: Store; parked?: Parked; tabs?: Tabs; locks?: Locks }

/** What the page before this one left in this window; legacy: Kothar 0.6.3's, in sessionStorage. */
export type Previous = { id: string; held: Held[]; legacy?: true }

type Saved = { held: Held[]; closed?: true }
type Asked = { kind: 'ask'; tab: string; from: string } | { kind: 'have'; tab: string; to: string } | { kind: 'left'; tab: string }

/** Each box is kept under this and its window's id. */
export const BOX_KEY = 'kothar.outbox.box.'
/** The id of this window's box. */
export const TAB_KEY = 'kothar.outbox.tab'
/** Where Kothar 0.6.3 and before kept what the window held, in its sessionStorage. */
export const LEGACY_KEY = 'kothar.outbox'
/** The most a box takes with files in it. */
const MOST_CHARS = 1_000_000
/** How long after a window goes its box is left for its next page, as it may only be reloading. */
export const RELOAD_MS = 1000

// Not crypto.randomUUID: made as the window loads, and that's missing outside a secure context (a page over plain http).
export const fresh = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`

/** Whether any of its files' contents are in the message itself. */
export const inline = (h: Held) => h.message.attachments?.some((a) => 'base64' in a) === true
const lockName = (id: string) => computerKey(BOX_KEY) + id

/** left: a window that held messages went a moment ago, and its next page, if any, has had time to take them. */
export function createBox({ local, session, parked, tabs, locks }: Kept, left: () => void) {
  // Kept for the computer this window shows (computer-key.ts): a switch reloads the window, and another computer's held
  // messages are never read here, so never sent here.
  const boxKey = computerKey(BOX_KEY)
  const tabKey = computerKey(TAB_KEY)
  const legacyKey = computerKey(LEGACY_KEY)
  const me = fresh()
  let locked = false
  // The window is going: its box is marked, for one that can't tell by the lock.
  let closed = false
  let saved: ReadonlySet<string> = new Set()
  const parkedIds = new Set<string>()
  // Boxes this window asks about or took: asking until it's settled, open when another window answered for it.
  const claims = new Map<string, 'asking' | 'open' | 'mine'>()

  tabs?.addEventListener('message', ({ data }) => {
    const said = data as Asked
    if (said?.kind === 'have' && said.to === me && claims.get(said.tab) === 'asking') claims.set(said.tab, 'open')
    if (said?.kind === 'left') setTimeout(left, RELOAD_MS)
    if (said?.kind !== 'ask' || said.from === me) return
    const claim = claims.get(said.tab)
    // Two windows after one box: the one with the lower id keeps it.
    if (claim === 'asking' && said.from < me) claims.set(said.tab, 'open')
    else if (claim === 'asking' || claim === 'mine' || (said.tab === me && saved.size)) tabs.postMessage({ kind: 'have', tab: said.tab, to: said.from } satisfies Asked)
  })

  const read = (id: string): Saved | undefined => {
    try {
      const box = JSON.parse(local.getItem(boxKey + id) ?? 'null') as Saved | null
      return Array.isArray(box?.held) ? box : undefined
    } catch {
      return undefined
    }
  }
  // As saved: a parked message without its inline files.
  const stored = ({ flying, ...h }: Held): Held => {
    if (flying) h.maybe = true
    if (!parkedIds.has(h.id)) return h
    const message = { ...h.message }
    delete message.attachments
    return { ...h, message, parked: true }
  }
  /** Saves what's held; false if it didn't fit. */
  const save = (all: readonly Held[]) => {
    const held = all.filter((h) => !h.unsaved).map(stored)
    try {
      if (held.length) {
        if (!locked) void locks?.request(lockName(me), {}, () => new Promise(() => {})).catch(() => {})
        locked = true
        const json = JSON.stringify({ held, ...(closed && { closed }) } satisfies Saved)
        if (parked && json.length > MOST_CHARS && held.some(inline)) return false
        local.setItem(boxKey + me, json)
        session.setItem(tabKey, me)
      } else {
        local.removeItem(boxKey + me)
        if (session.getItem(tabKey) === me) session.removeItem(tabKey)
      }
      saved = new Set(held.map((h) => h.id))
      return true
    } catch {
      return false
    }
  }
  return {
    me,
    tabs,
    locks,
    parked,
    claims,
    parkedIds,
    lockName,
    read,
    save,
    /**
     * It didn't fit: the words are saved without the inline files at once, as the page may be going, and then the files
     * are parked. Whether it's all kept now; when the files can't be, the message is marked lost once it's read back.
     */
    async park(all: () => readonly Held[]) {
      const toPark = all().filter((h) => inline(h) && !parkedIds.has(h.id))
      for (const h of toPark) parkedIds.add(h.id)
      const fits = save(all())
      try {
        await Promise.all(toPark.map((h) => parked!.put(h.id, h.message.attachments!)))
      } catch {
        return false
      }
      // Any taken back or sent meanwhile isn't parked after all.
      const still = new Set(all().map((h) => h.id))
      for (const h of toPark) if (!still.has(h.id)) parked!.drop(h.id)
      return toPark.length > 0 && fits
    },
    /** These messages are done with, and so are their parked files. */
    letGo(ids: Iterable<string>) {
      for (const id of ids) if (parkedIds.delete(id)) parked?.drop(id)
    },
    /** Whether this window is going, for its box's mark; one that's back (or stayed after all) isn't. */
    setClosed(now: boolean) {
      closed = now
    },
    /** Tells the windows still open that this one's box is up for them. */
    sayLeft() {
      if (saved.size) tabs?.postMessage({ kind: 'left', tab: me } satisfies Asked)
    },
    /** What the page before this one left in this window. */
    previous(): Previous | undefined {
      try {
        const id = session.getItem(tabKey)
        const held: unknown = JSON.parse(session.getItem(legacyKey) ?? '[]')
        if (Array.isArray(held) && held.length) return { id: id ?? '', held, legacy: true }
        const box = id && id !== me ? read(id) : undefined
        return box && { id: id!, held: box.held }
      } catch {
        return undefined
      }
    },
    /** The ids of every other window's box, open or not. */
    others(): string[] {
      const ids: string[] = []
      try {
        for (let i = 0; i < local.length; i++) {
          const key = local.key(i)
          if (key?.startsWith(boxKey) && key !== boxKey + me) ids.push(key.slice(boxKey.length))
        }
      } catch {}
      return ids
    },
    /** Removes a box once what was in it is this window's. */
    remove(id: string) {
      try {
        local.removeItem(boxKey + id)
      } catch {}
    },
    removeLegacy() {
      try {
        session.removeItem(legacyKey)
      } catch {}
    },
    /**
     * The messages another window took out of this one's box, which it believed closed. Storage the user cleared looks
     * different: this window's own id is gone too, and then nobody took them.
     */
    takenAway(): ReadonlySet<string> | undefined {
      try {
        return saved.size && session.getItem(tabKey) === me && local.getItem(boxKey + me) === null ? saved : undefined
      } catch {
        return undefined
      }
    },
  }
}
export type HeldBox = ReturnType<typeof createBox>

/** What this browser has to keep a box with; null with no storage (tests outside a page). */
export function browserKept(): Kept | null {
  if (typeof localStorage === 'undefined' || typeof sessionStorage === 'undefined') return null
  return {
    local: localStorage,
    session: sessionStorage,
    ...(typeof indexedDB !== 'undefined' && { parked: fileStore<Upload[]>('kothar-outbox', 'held') }),
    ...(typeof BroadcastChannel !== 'undefined' && { tabs: new BroadcastChannel(computerKey(LEGACY_KEY)) }),
    ...(typeof navigator !== 'undefined' && navigator.locks && { locks: navigator.locks as Locks }),
  }
}
