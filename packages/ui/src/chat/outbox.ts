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
//
// A socket that took a message hasn't delivered it: it can die with the message half sent. So with a core that answers
// (the snapshot's accepts), every message carries an id and stays here until the core has it (chat.accepted). An ordinary
// one is in memory only and shows nowhere (track). Unanswered for SLOW_MS, it's saved and shows as a row; so is one whose
// socket closed first (land), which goes again with the same id, and the core never runs an id twice. An older core gets
// what it got before: sent and forgotten.
//
// Kothar 0.6.0 also ignores a message's modes: it goes in whatever is picked as it arrives. So an older core is first asked
// what the chat has picked and offers (context.get). Then a message's own modes go on just before it, and what was picked
// is back right after, all at once, so nothing comes between. One whose mode isn't offered now waits: it would run without.
import { useMemo, useSyncExternalStore } from 'react'
import type { ClientMessage, ComposerToggleInfo, Upload } from '@kothar/core/shared'
import { computerKey } from '../computer-key.ts'
import { pickedOf, turnOffModes, turnOnModes } from '../drafts.ts'
import { fileStore } from './kept-uploads.ts'

export type HeldSend = Extract<ClientMessage, { type: 'chat.send' }>

/**
 * A message the window holds until it's back online: what to send, and the names of its attachments for its row.
 * parked: its inline files wait in IndexedDB (they didn't fit in sessionStorage). lost: they were gone after a reload.
 * flying: on the socket, unanswered. unsaved: that, and in memory only. maybe: its socket closed before the answer, so
 * the core may have it. picked: the modes it was sent in, for the core still to turn off as it takes the message.
 */
export type Held = { id: string; message: HeldSend; names?: string[]; parked?: true; lost?: true; flying?: true; unsaved?: true; maybe?: true; picked?: string[] }

/** What an older core answered context.get with: the modes a chat offers, and which are picked (chat.extensions). */
type Told = { chatId: string; toggles?: readonly ComposerToggleInfo[] }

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
/** How long a sent message waits for the core's answer before it's saved and shows as a row. */
export const SLOW_MS = 1000
const PARK_MS = 100

/** The window's other tabs on the same origin (a BroadcastChannel). */
export type Tabs = { postMessage(message: unknown): void; addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void }
type Claim = { kind: 'ask'; tab: string; from: string } | { kind: 'have'; tab: string; to: string }
/** Told when a message sent offline can't be kept if the window reloads (no room for it). */
export const NOT_KEPT = "This message is too big to keep if the window reloads. Keep it open, and it sends when you're back online."
const NONE: Held[] = []

const browserStorage = (): Storage | undefined => (typeof sessionStorage === 'undefined' ? undefined : sessionStorage)

const inline = (h: Held) => h.message.attachments?.some((a) => 'base64' in a) === true

// Not crypto.randomUUID: made as the window loads, and that's missing outside a secure context (a page over plain http).
export const fresh = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`

/** A message as it's held, under the id it's sent with; made one here if it has none. */
const entry = (message: HeldSend, picked?: string[]): Held => {
  const id = message.id ?? fresh()
  const names = message.attachments?.map((a) => a.name)
  return { id, message: { ...message, id }, ...(names?.length && { names }), ...(picked && { picked }) }
}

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
  const save = (all: Held[]) => {
    const next = all.filter((h) => !h.unsaved)
    try {
      if (next.length) {
        storage()?.setItem(heldKey, JSON.stringify(next.map(({ flying, ...h }) => stored(flying ? { ...h, maybe: true } : h))))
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
  // keep: false when only an unsaved one changed, so an ordinary send writes nothing.
  const write = (next: Held[], keep = true) => {
    held = next.length ? next : NONE
    const saved = !keep || save(held)
    changed()
    return saved
  }
  const letGo = (ids: Iterable<string>) => {
    for (const id of ids) if (parkedIds.delete(id)) parked?.drop(id)
  }
  // Didn't fit: the words are saved without the inline files at once, as the page may be going, and then the files are
  // parked. Whether it's all kept now; when the files can't be, a reload says they're lost (restore).
  const park = async () => {
    const toPark = read().filter((h) => inline(h) && !parkedIds.has(h.id))
    for (const h of toPark) parkedIds.add(h.id)
    const saved = save(read())
    try {
      await Promise.all(toPark.map((h) => parked!.put(h.id, h.message.attachments!)))
    } catch {
      return false
    }
    // Any taken back or sent meanwhile isn't parked after all.
    const still = new Set(read().map((h) => h.id))
    for (const h of toPark) if (!still.has(h.id)) parked!.drop(h.id)
    return toPark.length > 0 && saved
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  // Saves what's held after a change, its files parked when they don't fit.
  const keep = (next: Held[]) => (write(next) ? Promise.resolve(true) : park())
  const flush = (send: (message: ClientMessage) => unknown, answers = false, told?: Told) => {
    const out = read()
    // After the parked files are back; the window may have gone offline or lost its socket meanwhile, and the caller's
    // send then says it couldn't (false), which keeps them.
    if (restoring) return void restoring.then(() => flush(send, answers))
    // Sent in order; a lost one stays (its row says so), and whatever the socket couldn't take stays too.
    const sent = new Map<string, Held>()
    // For an older core: the chats just asked about, whose messages wait for the answer, and what's picked in told's.
    const asked = new Set<string>()
    let on = pickedOf(told?.toggles)
    for (const { picked, ...h } of out) {
      const { chatId } = h.message
      if (h.lost || h.flying || (h.maybe && !answers) || asked.has(chatId) || (told && told.chatId !== chatId)) continue
      const modes = answers ? undefined : (h.message.modes ?? picked)
      if (modes && !told) {
        const asks = send({ type: 'context.get', chatId })
        if (asks === false) break
        // A chat that core doesn't have: a message in no mode goes, for the core to give back.
        if (asks !== 'gone') {
          asked.add(chatId)
          continue
        }
      }
      if (modes?.some((mode) => !told?.toggles?.some((t) => mode === `${t.extension}\n${t.id}`))) continue
      if (picked && answers) {
        // It goes in the modes it was sent in, whatever is picked by now, and they're off for the next message.
        h.message = { ...h.message, modes: picked }
        turnOffModes(chatId, picked, send)
      }
      if (modes && told) {
        // Never steered in a mode: 0.6.0 would put it in a running turn that isn't in it.
        h.message = { ...h.message, modes, ...(modes.length && { steer: undefined }) }
        turnOffModes(chatId, on, send)
        turnOnModes(chatId, modes, send)
      }
      if (send(h.message) === false) break
      if (modes && told) {
        // What's picked for the next message is on again; picked is this one's own.
        if (picked) on = on.filter((mode) => !picked.includes(mode))
        turnOffModes(chatId, modes, send)
        turnOnModes(chatId, on, send)
      }
      sent.set(h.id, { ...h, flying: true })
    }
    if (!sent.size) return
    write(read().flatMap((h) => (!sent.has(h.id) ? [h] : answers ? [sent.get(h.id)!] : [])))
    if (!answers) letGo(sent.keys())
  }
  /** Lets go of a message: the core answered it, or the user took it back (its row's ×). False when it's gone already. */
  const drop = (id: string) => {
    const gone = read().find((h) => h.id === id)
    if (!gone) return false
    write(read().filter((h) => h !== gone), !gone.unsaved)
    letGo([id])
    return true
  }
  return {
    /** Every held message, oldest first (the same array until one is held, dropped or sent). */
    all: read,
    subscribe,
    /**
     * Holds a message, shown at once. Whether it's kept if the window reloads: false when there's no room for it even
     * with its files parked (the caller tells the user, NOT_KEPT); it still sends while the window stays open.
     */
    hold(message: HeldSend, picked?: string[]): Promise<boolean> {
      return keep([...read(), entry(message, picked)])
    },
    /** Keeps a message the socket just took until the core answers it (drop) or the socket closes (land). */
    track(message: HeldSend, picked?: string[]) {
      const h: Held = { ...entry(message, picked), flying: true, unsaved: true }
      write([...read(), h], false)
      // A picture takes longer to park than a page that's going has: started early, but not for a quick answer.
      if (inline(h)) setTimeout(() => read().includes(h) && park(), PARK_MS)
      setTimeout(() => {
        if (read().includes(h)) void keep(read().map((other) => (other === h ? { ...h, unsaved: undefined } : other)))
      }, SLOW_MS)
    },
    /** The socket closed, or the page is going: what the core hasn't answered may not have arrived. Saved, to go again. */
    land() {
      if (read().some((h) => h.flying)) void keep(read().map((h) => (h.flying ? { ...h, flying: undefined, unsaved: undefined, maybe: true } : h)))
    },
    /** Whether any waits to go: a new message then goes after it. */
    waiting: () => read().some((h) => !h.flying && !h.lost),
    drop,
    /**
     * Sends every held message, every chat's, in the order they were sent. send returns false when it couldn't (the
     * socket closed), which keeps that one and the ones after it held. answers: the core answers each, so it's let go of
     * only then. Another core's are forgotten once sent, and one it may have already stays: it can't tell a repeat.
     * There, those whose modes are known go only once told has what the core says of their chat, which a call without it
     * asks for (send answers 'gone' for a chat the core doesn't have).
     */
    flush,
  }
}

type Outbox = ReturnType<typeof createOutbox>

/** The window's parked files, in IndexedDB; none where it's missing. */
const browserParked = (): Parked | undefined => (typeof indexedDB === 'undefined' ? undefined : fileStore<Upload[]>('kothar-outbox', 'held'))

/** The window's other tabs, where the browser has BroadcastChannel. */
const browserTabs = (): Tabs | undefined =>
  typeof window === 'undefined' || typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(computerKey('kothar.outbox'))

export const outbox = createOutbox(browserStorage, browserParked(), browserTabs())

/** The messages this window holds for one chat, kept current: an ordinary send only once it's slow to be answered. */
export function useHeld(chatId: string, box: Outbox = outbox): Held[] {
  const all = useSyncExternalStore(box.subscribe, box.all, () => NONE)
  return useMemo(() => {
    const mine = all.filter((h) => h.message.chatId === chatId && !h.unsaved)
    return mine.length ? mine : NONE
  }, [all, chatId])
}
