import { useSyncExternalStore } from 'react'
import type { CoreMessage, DamagedSpace } from '@kothar/core/shared'

/**
 * Spaces whose saved files couldn't be read when Kothar started (a chat.json or log cut short by a crash or a full
 * disk). The core leaves them out and their folders as they are; the sidebar lists each as a quiet "Couldn't open" row
 * until it opens, so a space never just vanishes behind a toast. Kept here, from the core's snapshot and each
 * spaces.damaged, as the window's state doesn't draw them anywhere else.
 */
let current: readonly DamagedSpace[] = []
const listeners = new Set<() => void>()
const set = (next: readonly DamagedSpace[]) => {
  current = next
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** Follows the core: its snapshot's list, and the list again when a space opens (chat.reopen). */
export function receiveDamagedSpaces(message: CoreMessage) {
  if (message.type === 'snapshot') set(message.damaged ?? [])
  else if (message.type === 'spaces.damaged') set(message.spaces)
}

export const useDamagedSpaces = () => useSyncExternalStore(subscribe, () => current)

/** For tests: no damaged spaces. */
export const resetDamagedSpaces = () => set([])
