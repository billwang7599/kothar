import { useSyncExternalStore } from 'react'
import type { CoreMessage } from '@kothar/core/shared'

/**
 * What the core says while chats can't be saved (a full disk, no permission): one sentence for all of them, on screen
 * until everything is saved (banners.tsx LostConnection), so nobody quits thinking their work is safe. From the core's
 * snapshot, so a window opened meanwhile says it too, and each unsaved message.
 */
let current: string | undefined
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function receiveUnsaved(message: CoreMessage) {
  if (message.type !== 'snapshot' && message.type !== 'unsaved') return
  current = message.type === 'snapshot' ? message.unsaved : message.message
  for (const listener of listeners) listener()
}

export const useUnsaved = () => useSyncExternalStore(subscribe, () => current)
