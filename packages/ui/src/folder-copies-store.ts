// The core's latest answer for each folder copy (context.copyChanges), kept outside the app's state: main.tsx hands it
// on at launch, and only Copy changes back (folder-copies.tsx, loaded with Settings and the Folders panel) reads it.
import type { CoreMessage } from '@kothar/core/shared'

export type Review = Omit<Extract<CoreMessage, { type: 'context.copyChanges' }>, 'type'>

let reviews: Record<string, Review> = {}
const listeners = new Set<() => void>()
const keyOf = (chatId: string, path: string) => `${chatId}\n${path}`

/** Keeps the core's latest answer for a folder's copy. */
export function receiveCopyChanges({ type: _, ...review }: Extract<CoreMessage, { type: 'context.copyChanges' }>) {
  reviews = { ...reviews, [keyOf(review.chatId, review.path)]: review }
  listeners.forEach((listener) => listener())
}

export const subscribeCopyChanges = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The latest answer for chatId's copy of path, if one came. */
export const copyChangesOf = (chatId: string, path: string): Review | undefined => reviews[keyOf(chatId, path)]
