// Removing a computer, and forgetting what this Mac kept for it (forget.ts) only once it's gone.
//
// The desktop's remove can fail (servers.json can't be saved): then nothing is forgotten and the server stays as it
// was. Removing the server the window shows reloads the window onto This Mac (or onto a server picked meanwhile). The
// desktop doesn't wait for that reload, so its answer and its new list may reach this page or not. Either way this page
// still holds that server's data open: its IndexedDB connections (outbox.ts, kept-uploads.ts) block a delete, and it
// saves its drafts as it goes (drafts.ts pagehide). So the id is noted here first, a page never settles the server it
// shows, and a list from the desktop finishes the job: the next page's, or this one's for any other server. No longer
// listed, it's forgotten; still listed, the remove failed, and the section says so. A failed answer clears the note
// at once only for a server not shown; for the one shown it can land on a page about to go, so the note stays. Only
// ids noted here are ever forgotten, and only when a list really came: never on a list that failed to load or came
// back malformed, never This Mac's keys or a listed server's.
import { shownComputer } from '../computer-key.ts'
import { forgetComputer } from './forget.ts'
import type { Result } from './types.ts'

export const REMOVING_KEY = 'kothar.computers.removing'

/** Removes asked on this page and not answered yet: a list seen meanwhile still has them. */
const asking = new Set<string>()
/** Noted ids a list still had once no remove was running: removes of the server shown that failed, for the section to say. */
const failedRemoves = new Set<string>()
export const notRemoved = () => [...failedRemoves]
/** The user removes or switches again: the old "Couldn't remove" is done with. */
export const clearNotRemoved = () => failedRemoves.clear()

function noted(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(REMOVING_KEY) ?? '[]')
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string' && !!id) : []
  } catch {
    return []
  }
}

function note(ids: string[]) {
  try {
    if (ids.length) localStorage.setItem(REMOVING_KEY, JSON.stringify(ids))
    else localStorage.removeItem(REMOVING_KEY)
  } catch {}
}

/**
 * Asks the desktop to remove a computer. Gone: forgets what this Mac kept for it. Not gone: forgets nothing and
 * returns why, for the section to say; for the server this page shows, the note is left for the next page.
 */
export async function removeAndForget(id: string, remove: (id: string) => Promise<Result> | undefined): Promise<string | undefined> {
  note([...noted().filter((other) => other !== id), id])
  asking.add(id)
  failedRemoves.delete(id)
  const result = await Promise.resolve(remove(id)).catch(() => undefined)
  asking.delete(id)
  if (result?.ok) {
    // The server this page shows: the window is leaving it, so the next page forgets it, with the note left for it.
    if (id === shownComputer()) return undefined
    note(noted().filter((other) => other !== id))
    forgetComputer(id)
    return undefined
  }
  // Failed. For the server this page shows, the desktop may already be reloading the window, so this answer can reach
  // a page that's about to go: the note stays for the next page's list to say so (still listed) or finish it (gone).
  // Any other server: the note goes now. Either way this page says why, in case it stays.
  if (id !== shownComputer()) note(noted().filter((other) => other !== id))
  return String(result?.error?.message ?? 'Couldn’t remove it. Try again.').slice(0, 300)
}

/**
 * A list from the desktop (its raw `computers`, before cleanState): each noted id no longer in it is forgotten; one
 * still in it wasn't removed (the remove of the server shown failed) and is let go, kept in notRemoved() for the section
 * to say. The server this page shows, and removes still running, are left for later. Anything but an array changes
 * nothing.
 */
export function settleRemovals(computers: unknown) {
  if (!Array.isArray(computers)) return
  const ids = noted()
  if (!ids.length) return
  const listed = new Set(computers.map((c) => (c as { id?: unknown } | null)?.id))
  const left: string[] = []
  const shown = shownComputer()
  for (const id of ids) {
    if (asking.has(id) || id === shown) left.push(id)
    else if (!listed.has(id)) forgetComputer(id)
    else failedRemoves.add(id)
  }
  note(left)
}

/** Tests: a new page, with no remove asked on it. */
export function forgetAsking() {
  asking.clear()
  failedRemoves.clear()
}

/** At launch, when a remove was left unanswered: asks the desktop's list once and settles it. */
export function settleAtLaunch() {
  const servers = typeof window === 'undefined' ? undefined : window.kothar?.servers
  void servers?.list().then(
    (list) => settleRemovals(list?.computers),
    () => {},
  )
}
