// Whether the computer says it's online: navigator.onLine and its online/offline events, nothing sent to find out.
// The window tells the core (connection.ts, connectivity.report), which also counts the network errors its calls hit
// (core connectivity.ts); useOffline joins the two for what the window shows.
import { useSyncExternalStore } from 'react'
import type { Connectivity } from '@kothar/core/shared'

type OnlineSource = {
  onLine(): boolean
  listen(event: 'online' | 'offline', run: () => void): () => void
}

const browserSource: OnlineSource = {
  onLine: () => (typeof navigator === 'undefined' ? true : navigator.onLine),
  listen(event, run) {
    if (typeof window === 'undefined') return () => {}
    window.addEventListener(event, run)
    return () => window.removeEventListener(event, run)
  },
}

/** Calls changed when the computer goes online or offline; returns what stops listening. */
export function subscribeOnline(changed: () => void, source: OnlineSource = browserSource) {
  const stops = [source.listen('online', changed), source.listen('offline', changed)]
  return () => stops.forEach((stop) => stop())
}

export const isOnline = (source: OnlineSource = browserSource) => source.onLine()

/** Whether the computer says it's online, kept current. */
export const useOnline = () => useSyncExternalStore(subscribeOnline, () => isOnline(), () => true)

/**
 * Whether the window shows Kothar as offline, and why: the computer says so (this window knows first), or the core
 * does (the computer says so, or its last calls failed on the network).
 */
export function offlineOf(online: boolean, core: Connectivity): Connectivity {
  if (!online) return { offline: true, reason: 'os', ...(core.since && { since: core.since }) }
  return core
}

export const useOffline = (core: Connectivity) => offlineOf(useOnline(), core)
