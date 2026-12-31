// Spaces archived in Kothar 0.6.3 or before. Kothar no longer archives: such a space opens as any other, where its date
// puts it. Its chat.json goes on saying it's archived (and pinned, if it was), so going back to 0.6.3 shows it as it was
// left, until the user writes to it or pins it here.
//
// Messages that were waiting in it stay until the user writes there, or sends or takes back each one: updating Kothar, or
// only pinning the space, mustn't start work the user had archived. Each is marked (QueuedMessage.untilWritten). While one
// waits, a space the user has pinned or moved stays archived on disk (used, and herePinned in its chat.json): 0.6.3 sends
// what waits in any other space as it starts.
import type { ChatInfo, QueuedMessage } from './shared.ts'

/** A chat's info as it's read: one saved as archived opens like the rest. */
export function takenOut(saved: ChatInfo): ChatInfo {
  const { herePinned, ...info } = saved as ChatInfo & { herePinned?: unknown }
  if (info.archived !== true) return { ...info, archived: false }
  const { pinned, ...rest } = info
  const used = typeof herePinned === 'boolean'
  return { ...rest, archived: false, ...(herePinned === true && { pinned: true }), putAway: { archived: true, ...(pinned && { pinned }), ...(used && { used: true }) } }
}

/** The info as it's saved. */
export function asLeft({ putAway, ...info }: ChatInfo): ChatInfo {
  if (!putAway?.used) return { ...info, ...putAway }
  const { pinned, ...rest } = info
  return { ...rest, archived: true, ...(putAway.pinned && { pinned: true }), herePinned: pinned === true } as ChatInfo
}

export const waitsForUser = (queue: readonly QueuedMessage[]) => queue.some((q) => q.untilWritten)

/** The queue once the user has written: what waited for that is like any other message. */
export const written = (queue: QueuedMessage[]): QueuedMessage[] =>
  waitsForUser(queue) ? queue.map(({ untilWritten: _, ...message }) => message) : queue

/**
 * A chat's queue as Kothar starts. Put away, all of it waits for the user. In use again but for what waits (used), only
 * what did: anything that came since runs as in any space. Not put away (0.6.3 may have unarchived it), none.
 */
export function heldQueue({ putAway }: ChatInfo, queue: QueuedMessage[]): QueuedMessage[] {
  if (!putAway) return written(queue)
  return putAway.used ? queue : queue.map((q) => ({ ...q, untilWritten: true as const }))
}

/** A space marked used with nothing left waiting: 0.6.3 sent or dropped it, and archived the space again since. */
export function putAwayAgain(info: ChatInfo, queue: readonly QueuedMessage[]): ChatInfo {
  if (!info.putAway?.used || waitsForUser(queue)) return info
  const { pinned: _, putAway: { used: __, ...putAway }, ...rest } = info
  return { ...rest, putAway }
}
