// Takes over the messages a closed window left (held-box.ts): the page before a reload, or a window that's gone. Loaded
// only when some box is found. How sure it is that a box's window is gone decides what happens to its messages:
//
// - open: its lock is held, or it answered. Left alone; a duplicated tab, which starts with its original's id, shows
//   those messages no longer.
// - gone: its lock was free, or its box is marked closed. Its messages are this window's now, and go as usual.
// - silent: no locks here, no answer and no mark. They come along, but wait for the user (back: 'waits'),
//   unless the core may have them already.
//
// So does one held for longer than STALE_MS: sent days later, it would start work the user has long forgotten.
import type { Upload } from '@kothar/core/shared'
import type { HeldBox, Previous } from './held-box.ts'
import type { Held } from './outbox.ts'

/** How long a window waits for another to say a box is its own. */
const CLAIM_MS = 150
/** How long a reload waits for the page before it to let go of its lock. */
const LEAVING_MS = 500
/** A message held longer than this isn't sent by a window that found it: it shows, and the user decides. */
export const STALE_MS = 24 * 60 * 60 * 1000

type Outbox = { all: () => readonly Held[]; keep: (next: Held[]) => unknown }
type Found = { id: string; previous?: Previous }

/** Takes the box's lock, for as long as this window is open, so no other window takes the same box. */
const lockOf = (box: HeldBox, id: string, leaving: boolean) =>
  new Promise<boolean>((settle) => {
    const how = leaving ? { signal: AbortSignal.timeout(LEAVING_MS) } : { ifAvailable: true }
    box.locks!.request(box.lockName(id), how, (lock) => {
      settle(!!lock)
      return lock ? new Promise(() => {}) : undefined
    }).catch(() => settle(false))
  })

async function stateOf(box: HeldBox, { id, previous }: Found): Promise<'open' | 'gone' | 'silent'> {
  // Kothar 0.6.3, maybe still open in the tab this one was copied from, has no lock; it answers on the channel.
  if (box.locks && !previous?.legacy) return (await lockOf(box, id, !!previous)) ? 'gone' : 'open'
  if (box.tabs && id) {
    box.claims.set(id, 'asking')
    box.tabs.postMessage({ kind: 'ask', tab: id, from: box.me })
    await new Promise((done) => setTimeout(done, CLAIM_MS))
    if (box.claims.get(id) === 'open') {
      box.claims.delete(id)
      return 'open'
    }
    box.claims.set(id, 'mine')
  }
  return previous?.legacy || box.read(id)?.closed ? 'gone' : 'silent'
}

/** The box's messages, as this window holds them from now on. */
function messagesIn(box: HeldBox, { id, previous }: Found, silent: boolean): Held[] {
  const held = previous?.legacy ? previous.held : (box.read(id)?.held ?? [])
  return held.map((h) => {
    // Handed to a socket already (maybe), it's safe to send again: the core never runs an id twice, and one that can't
    // tell isn't sent it (outbox.ts).
    const waits = (silent && !h.maybe) || h.back === 'waits' || (h.at !== undefined && Date.now() - h.at > STALE_MS)
    return { ...h, back: waits ? 'waits' : 'sends' }
  })
}

/** Reads back the inline files of messages that have theirs parked. One whose files are gone is lost. */
async function unpark(box: HeldBox, { all, keep }: Outbox, waiting: readonly Held[]) {
  if (!waiting.length) return
  const files = new Map<string, Upload[] | undefined>()
  await Promise.all(waiting.map(async ({ id }) => files.set(id, await box.parked?.get(id).catch(() => undefined))))
  keep(
    all().map((h) => {
      if (!files.has(h.id)) return h
      const attachments = files.get(h.id)
      return attachments ? { ...h, message: { ...h.message, attachments } } : { ...h, lost: true as const }
    }),
  )
}

/**
 * Settles whose each found box is, and takes the messages of those whose window is gone, in the order they were sent.
 * shown: the ids of the previous page's messages, which the outbox shows already and lets go of here if they aren't its.
 */
export async function adopt(box: HeldBox, outbox: Outbox, previous: Previous | undefined, others: readonly string[], shown: Set<string>) {
  const found: Found[] = [...(previous ? [{ id: previous.id, previous }] : []), ...others.filter((id) => id !== previous?.id).map((id) => ({ id }))]
  const states = await Promise.all(found.map((f) => stateOf(box, f)))
  const taken = found.filter((_, i) => states[i] !== 'open')
  const came = new Map<string, Held>()
  for (const [i, f] of found.entries()) {
    if (states[i] === 'open') continue
    // The user may have taken one of the previous page's back meanwhile.
    for (const h of messagesIn(box, f, states[i] === 'silent')) {
      if (!f.previous || shown.has(h.id)) came.set(h.id, h)
      else if (h.parked) box.parked?.drop(h.id)
    }
  }
  const mine = outbox.all().filter((h) => !shown.has(h.id) && !came.has(h.id))
  shown.clear()
  for (const h of came.values()) if (h.parked) box.parkedIds.add(h.id)
  const next = [...came.values()].sort((a, b) => (a.at ?? 0) - (b.at ?? 0)).concat(mine)
  // Saved here before it's gone there, and again after, should there only be room for one.
  box.save(next)
  for (const { id } of taken) box.remove(id)
  // This window's own copy, whosever messages they are.
  if (previous?.legacy) box.removeLegacy()
  outbox.keep(next)
  await unpark(box, outbox, next.filter((h) => h.parked && !h.lost && came.has(h.id)))
}
