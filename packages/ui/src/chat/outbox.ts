// Messages sent while this window is offline. The computer saying it's offline doesn't close the window's socket, so a
// message handed to it then could sit unseen in the socket until the network is back: the box cleared, and nothing
// showed it was waiting (sweep2 OF-01). Instead the window holds it here, shows it as a queued row ("You're offline.
// Sends when you're back.", with × to take it back), and sends it once the computer is back online and the window is
// connected to Kothar.
//
// It's kept in localStorage, in a box of this window's own (held-box.ts), so neither a reload nor closing the window or
// quitting the app loses it. A window that opens, reconnects, comes back online or hears another one close looks for
// boxes whose window is gone and takes their messages over (outbox-adopt.ts): the first to do so sends them, once. A window that's still open keeps its
// own, a duplicated tab included, and nothing is sent until that's settled. What can't be settled, or was written more than
// a day ago, comes along but waits (back: 'waits'): its row says so, and only the user sends it, by taking it back.
//
// localStorage holds about 5 MB, shared with the drafts, and a pasted picture rides a message inline (up to 10 MB). So a
// big message's inline files are parked in IndexedDB under the held message's id, and the box keeps the rest (parked:
// true); they're read back before anything is sent, so the order holds. If even that fails, hold says so and the user is
// told (NOT_KEPT): the message still goes while the window stays open. A parked file gone by the time it's read back
// (storage cleared) leaves its message held and marked lost, never sent without it, and its row says so (LOST_FILES)
// until the user takes it back.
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
import type { ClientMessage, ComposerToggleInfo } from '@kothar/core/shared'
import { pickedOf, turnOffModes, turnOnModes } from '../drafts.ts'
import { browserKept, createBox, fresh, inline, type Kept } from './held-box.ts'

export { fresh }

export type HeldSend = Extract<ClientMessage, { type: 'chat.send' }>

/**
 * A message the window holds until it's back online: what to send, and the names of its attachments for its row.
 * at: when it was sent. parked: its inline files wait in IndexedDB. lost: they were gone once it was read back. back: it
 * was left by a page that's gone: 'sends' goes as any other, 'waits' only when the user takes it back and sends it.
 * flying: on the socket, unanswered. unsaved: that, and in memory only. maybe: its socket closed before the answer, so
 * the core may have it. picked: the modes it was sent in, for the core still to turn off as it takes the message.
 */
export type Held = { id: string; message: HeldSend; at?: number; names?: string[]; back?: 'sends' | 'waits'; parked?: true; lost?: true; flying?: true; unsaved?: true; maybe?: true; picked?: string[] }

/** What an older core answered context.get with: the modes a chat offers, and which are picked (chat.extensions). */
type Told = { chatId: string; toggles?: readonly ComposerToggleInfo[] }

/** How long a sent message waits for the core's answer before it's saved and shows as a row. */
export const SLOW_MS = 1000
const PARK_MS = 100

/** Told when a message sent offline can't be kept if the window closes (no room for it). */
export const NOT_KEPT = "This message is too big to keep if the window closes. Keep it open, and it sends when you're back online."
const NONE: Held[] = []

/** Whether it goes by itself once it can, not only when the user sends it. */
export const goes = (h: Held) => !h.lost && h.back !== 'waits'

/** A message as it's held, under the id it's sent with; made one here if it has none. */
const entry = (message: HeldSend, picked?: string[]): Held => {
  const id = message.id ?? fresh()
  const names = message.attachments?.map((a) => a.name)
  return { id, message: { ...message, id }, at: Date.now(), ...(names?.length && { names }), ...(picked && { picked }) }
}

/** kept: where it's all kept (null: nowhere, only in memory). */
export function createOutbox(kept: Kept | null = browserKept()) {
  const box = kept && createBox(kept, () => adoptAny())
  let held: Held[] | undefined
  // The previous page's messages, shown at once but not yet known to be this window's: neither sent nor saved.
  const unsettled = new Set<string>()
  // Taking over what closed windows left; nothing is sent until it's done.
  let restoring: Promise<void> | undefined
  // The last flush asked for, which knows best what core there is now: again once anything was taken over.
  let flushAgain: (() => void) | undefined
  const listeners = new Set<() => void>()
  const save = (all: readonly Held[]) => !box || box.save(all.filter((h) => !unsettled.has(h.id)))
  // keep: false when only an unsaved one changed, so an ordinary send writes nothing.
  const write = (next: Held[], keep = true) => {
    held = next.length ? next : NONE
    const saved = !keep || save(held)
    for (const listener of listeners) listener()
    return saved
  }
  const park = async () => !!box && box.park(() => read().filter((h) => !unsettled.has(h.id)))
  // Saves what's held after a change, its files parked when they don't fit.
  const keep = (next: Held[]) => (write(next) ? Promise.resolve(true) : park())
  const read = (): Held[] => {
    if (held) return held
    held = box?.previous()?.held ?? NONE
    for (const h of held) unsettled.add(h.id)
    adoptAny()
    return held
  }
  const adoptAny = () => {
    if (!box || restoring) return
    const previous = unsettled.size ? box.previous() : undefined
    const others = box.others()
    if (!previous && !others.length) return
    restoring = import('./outbox-adopt.ts')
      .then(({ adopt }) => adopt(box, { all: read, keep }, previous, others, unsettled))
      // They stay where they are; the next connection tries again.
      .catch((error: unknown) => console.warn("Kothar: messages from before couldn't be read back yet", error))
      .then(() => {
        restoring = undefined
        flushAgain?.()
      })
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  const flush = (send: (message: ClientMessage) => unknown, answers = false, told?: Told) => {
    const out = read()
    // After what was left before is settled and its files are back; the window may have gone offline or lost its socket
    // meanwhile, and the caller's send then says it couldn't (false), which keeps them.
    flushAgain = () => flush(send, answers)
    if (restoring) return
    // Sent in order; one that's lost or waits for the user stays (its row says so), and so does whatever the socket
    // couldn't take.
    const sent = new Map<string, Held>()
    // For an older core: the chats just asked about, whose messages wait for the answer, and what's picked in told's.
    const asked = new Set<string>()
    let on = pickedOf(told?.toggles)
    for (const { picked, ...h } of out) {
      const { chatId } = h.message
      if (!goes(h) || h.flying || unsettled.has(h.id) || (h.maybe && !answers) || asked.has(chatId) || (told && told.chatId !== chatId)) continue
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
    if (!answers) box?.letGo(sent.keys())
  }
  /** Lets go of a message: the core answered it, or the user took it back (its row's ×). False when it's gone already. */
  const drop = (id: string) => {
    const gone = read().find((h) => h.id === id)
    if (!gone) return false
    write(read().filter((h) => h !== gone), !gone.unsaved)
    unsettled.delete(id)
    box?.letGo([id])
    return true
  }
  /** The socket closed, or the page is going: what the core hasn't answered may not have arrived. Saved, to go again. */
  const land = () => {
    if (read().some((h) => h.flying)) void keep(read().map((h) => (h.flying ? { ...h, flying: undefined, unsaved: undefined, maybe: true } : h)))
  }
  return {
    /** Every held message, oldest first (the same array until one is held, dropped or sent). */
    all: read,
    subscribe,
    /**
     * Holds a message, shown at once. Whether it's kept if the window closes: false when there's no room for it even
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
    land,
    /** The page is going, maybe for good. */
    leave() {
      box?.setClosed(true)
      land()
      if (read().length) save(read())
      box?.sayLeft()
    },
    /** The window is back online or connected: whatever closed windows left meanwhile is taken over before anything goes. */
    look() {
      const gone = box?.takenAway()
      box?.setClosed(false)
      if (gone) write(read().filter((h) => !gone.has(h.id)))
      else if (read().length) save(read())
      adoptAny()
    },
    /** Whether any waits to go: a new message then goes after it. */
    waiting: () => read().some((h) => !h.flying && goes(h)) || !!restoring,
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

export const outbox = createOutbox()

/** The messages this window holds for one chat, kept current: an ordinary send only once it's slow to be answered. */
export function useHeld(chatId: string, box: Outbox = outbox): Held[] {
  const all = useSyncExternalStore(box.subscribe, box.all, () => NONE)
  return useMemo(() => {
    const mine = all.filter((h) => h.message.chatId === chatId && !h.unsaved)
    return mine.length ? mine : NONE
  }, [all, chatId])
}
