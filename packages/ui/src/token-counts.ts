import { useSyncExternalStore } from 'react'
import type { ClientMessage, CoreMessage } from '@kothar/core/shared'

/**
 * Whether ≈token counts show: in the Context tab, Settings → Tools and context, an extension's tools and the import
 * screen. Off by default; one setting, switched in Settings → Appearance or the Context tab's ⋯ menu. The core keeps it
 * (settings.json showTokens, sent as WorkFolder.showTokens), so extensions' own counts (host.estimateTokens) follow it
 * too. This window keeps a copy, so it starts right before the core answers.
 */
const KEY = 'kothar.showTokens'
// Set once this window's earlier choice, kept only here before the core kept it, has been given to the core.
const MOVED_KEY = 'kothar.showTokens.moved'
const listeners = new Set<() => void>()

const read = () => {
  try {
    return localStorage.getItem(KEY) === 'true'
  } catch {
    return false
  }
}
const keep = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Kept for this window only.
  }
}

let current = read()
let toCore: ((message: ClientMessage) => void) | undefined

const set = (shown: boolean) => {
  keep(KEY, String(shown))
  if (shown === current) return
  current = shown
  for (const listener of listeners) listener()
}

export function showTokenCounts(shown: boolean) {
  set(shown)
  toCore?.({ type: 'tokens.show', shown })
}

/**
 * Follows the core's setting, from its snapshot and every workFolder.updated; send is how this window reaches the
 * core. A window that turned counts on before the core kept the setting gives it to the core once.
 */
export function receiveTokenCounts(message: CoreMessage, send: (message: ClientMessage) => void) {
  toCore = send
  if (message.type !== 'snapshot' && message.type !== 'workFolder.updated') return
  const fromCore = message.workFolder?.showTokens === true
  let moved = true
  try {
    moved = localStorage.getItem(MOVED_KEY) === 'true'
  } catch {
    // Nothing kept here to move.
  }
  if (!moved) {
    keep(MOVED_KEY, 'true')
    if (read() && !fromCore) return showTokenCounts(true)
  }
  set(fromCore)
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const snapshot = () => current

export function useTokenCountsShown(): boolean {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

/** For tests: read the saved choice again, as a new window would, with no core yet. */
export const reloadTokenCounts = () => {
  toCore = undefined
  current = read()
  for (const listener of listeners) listener()
}
