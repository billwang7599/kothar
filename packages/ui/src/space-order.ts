// Where each space sits in the sidebar: Pinned, then by when the user last wrote to it (Today, Last 7 days, Last 30 days,
// Older). The sidebar, its number keys and Home's space picker all read it here, so they never disagree.
//
// - Days are the calendar's: a space moves on at midnight. One timer waits for it, checked now and then and when the
//   window is looked at again, since a timer stops while the computer sleeps.
// - While the pointer is over the list, or a space is being named in it, the list holds still: the days and the order are
//   as they were when that began, and it catches up once they're over. A new space still shows, and pinning still moves.
//   A space that comes meanwhile is held from when it's first drawn: the pointer may be there before the list has loaded.
// - Older is folded, until the user opens it. With nothing above it, it's open: a folded list would look empty.
import { useSyncExternalStore } from 'react'
import { lastWritten } from '@kothar/core/shared'
import { computerKey } from './computer-key.ts'
import { savedStore } from './saved-store.ts'
import type { ChatView } from './state.ts'

export type Section = 'pinned' | 'today' | 'week' | 'month' | 'older'
export const SECTIONS: Record<Section, string> = { pinned: 'Pinned', today: 'Today', week: 'Last 7 days', month: 'Last 30 days', older: 'Older' }

const DAY_MS = 86_400_000
/** Counts days by the local calendar, so a day the clocks change is still one day. */
const dayOf = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS
const today = () => dayOf(new Date())

type Held = { day: number; at: Map<string, string> }
let held: Held | null = null
const reasons = new Set<string>()
const listeners = new Set<() => void>()
const changed = () => {
  for (const listener of listeners) listener()
}

/** Holds the list as it is while `why` lasts (the pointer over it, a space being named). */
export function holdOrder(why: 'pointer' | 'naming', chats: readonly ChatView[]) {
  reasons.add(why)
  held ??= { day: today(), at: new Map(chats.map((c) => [c.id, lastWritten(c)])) }
}
export function releaseOrder(why: 'pointer' | 'naming') {
  if (!reasons.delete(why) || reasons.size) return
  held = null
  changed()
}

/** When a space was last written to, as the list goes by it now. */
export function listedAt(space: ChatView) {
  if (!held) return lastWritten(space)
  const at = held.at.get(space.id) ?? lastWritten(space)
  held.at.set(space.id, at)
  return at
}

export function sectionOf(space: ChatView): Section {
  if (space.pinned) return 'pinned'
  const days = (held?.day ?? today()) - dayOf(new Date(listedAt(space)))
  return days <= 0 ? 'today' : days <= 7 ? 'week' : days <= 30 ? 'month' : 'older'
}

// How long the wait for midnight goes without a look at the clock.
const CHECK_MS = 30 * 60_000
let timer: ReturnType<typeof setTimeout> | undefined
let seen = today()
function look() {
  clearTimeout(timer)
  const now = new Date()
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime()
  timer = setTimeout(look, Math.min(midnight - now.getTime(), CHECK_MS))
  if (seen === (seen = dayOf(now))) return
  changed()
}
function subscribe(listener: () => void) {
  if (!listeners.size) {
    look()
    window.addEventListener('focus', look)
    document.addEventListener('visibilitychange', look)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size) return
    clearTimeout(timer)
    window.removeEventListener('focus', look)
    document.removeEventListener('visibilitychange', look)
  }
}
const snapshot = () => held ?? today()
/** Draws the list again when the day changes, or when a list that was held may move again. */
export const useSpaceOrder = () => void useSyncExternalStore(subscribe, snapshot, snapshot)

// Whether the user opened or folded Older; null until they do.
const older = savedStore(computerKey('kothar.olderOpen'), (saved) => (typeof saved === 'boolean' ? saved : null))
export const openOlder = older.write
export const reloadOlder = older.reload
export const useOlder = older.useValue
/** Whether Older shows its spaces, among these. */
export const olderOpen = (spaces: readonly ChatView[]) => older.get() ?? spaces.every((c) => sectionOf(c) === 'older')
