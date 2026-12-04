import { useSyncExternalStore } from 'react'

/**
 * Whether ≈token counts show: in the Context tab, Settings → Tools and context, an extension's tools and the import
 * screen. Off by default; one setting, switched in Settings → Appearance or the Context tab's ⋯ menu.
 */
const KEY = 'kothar.showTokens'
const listeners = new Set<() => void>()

const read = () => {
  try {
    return localStorage.getItem(KEY) === 'true'
  } catch {
    return false
  }
}

let current = read()

export function showTokenCounts(shown: boolean) {
  current = shown
  try {
    localStorage.setItem(KEY, String(shown))
  } catch {
    // Kept for this window only.
  }
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const snapshot = () => current

export function useTokenCountsShown(): boolean {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

/** For tests: read the saved choice again, as a new window would. */
export const reloadTokenCounts = () => {
  current = read()
  for (const listener of listeners) listener()
}
