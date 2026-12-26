// Installs and updates sent from this window and how each went, by marketKey: one list for the window, so the Marketplace,
// Settings and an extension's sidebar tab all show the same one under way (usePending, market-updates.tsx).
import { useSyncExternalStore } from 'react'
import type { CoreMessage } from '@kothar/core/shared'

export type InstallAnswer = Extract<CoreMessage, { type: 'market.installed' | 'market.installFailed' }>
export type Went = 'done' | 'failed'
/** went: how it went, once answered; what happens to the item later never changes it. wentBy: what an answer says of it, if anything. */
export type Sent = { went?: Went; wentBy: (answer: InstallAnswer) => Went | undefined }

let sent: Record<string, Sent> = {}
const listeners = new Set<() => void>()
const set = (next: Record<string, Sent>) => {
  sent = next
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const useSent = () => useSyncExternalStore(subscribe, () => sent)
export const addSent = (more: Record<string, Sent>) => set({ ...sent, ...more })
/** The core's answer, as it arrives (main.tsx). */
export const installAnswered = (answer: InstallAnswer) =>
  set(Object.fromEntries(Object.entries(sent).map(([key, one]) => [key, one.went ? one : { ...one, went: one.wentBy(answer) }])))
/** The connection dropped: no answer will come (market-lookup.ts). */
export const forgetSent = () => set({})
