import { createElement, type ComponentType, type ReactNode, useSyncExternalStore } from 'react'
import { whenIdleFree } from './idle-gate.ts'

/**
 * Code the first paint doesn't need, kept out of the app's main file and loaded on first need (or once the window is
 * idle after launch): KaTeX, the Notes editor. A late module is read synchronously once it's in, and whatever reads it
 * through `use()` draws again when it arrives.
 *
 * Not React.lazy and Suspense: a lazy view suspends on its first draw even when its file is already loaded, and React
 * holds a Suspense boundary's content back up to 300 ms after its fallback shows. A late view draws at once when its
 * code is in, and its fallback (never a spinner) only for the few milliseconds a local file takes.
 */
export type Late<T> = {
  /** Starts loading, once; resolves with the module. A failed load (logged) is tried again on the next start. */
  start: () => Promise<T>
  /** The module when it's in, else undefined. */
  get: () => T | undefined
  /** The module when it's in, else undefined, drawing again when it arrives. Starts the load unless `wanted` is false. */
  use: (wanted?: boolean) => T | undefined
}

export function late<T>(load: () => Promise<T>, { idle = false }: { idle?: boolean } = {}): Late<T> {
  let value: T | undefined
  let loading: Promise<T> | undefined
  const listeners = new Set<() => void>()
  const start = () =>
    (loading ??= load().then(
      (loaded) => {
        value = loaded
        for (const listener of listeners) listener()
        return loaded
      },
      (error: unknown) => {
        loading = undefined
        console.error('Kothar: a part of the window failed to load', error)
        throw error
      },
    ))
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  const get = () => value
  const use = (wanted = true) => {
    const loaded = useSyncExternalStore(subscribe, get, get)
    if (loaded === undefined && wanted) start().catch(() => {})
    return loaded
  }
  // Fetched once the window has drawn and is idle, so it's in before anyone opens it; while the startup intro moves,
  // only once it's still (idle-gate.ts). Not in tests (no idle callback).
  if (idle && typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
    const idleStart = () => whenIdleFree(() => window.requestIdleCallback(() => void start().catch(() => {}), { timeout: 4000 }))
    window.requestIdleCallback(idleStart, { timeout: 4000 })
  }
  return { start, get, use }
}

/**
 * A component from a late module: drawn as soon as its code is in, `fallback` (calm and quiet, the same size where it
 * can be) until then. `needed`: whether these props need the code now (a dialog: while it's open); while they don't,
 * the view waits for the idle fetch rather than starting one.
 */
export function lateView<P extends object>(
  load: () => Promise<ComponentType<P>>,
  { fallback = () => null, needed = () => true, idle = false }: { fallback?: (props: P) => ReactNode; needed?: (props: P) => boolean; idle?: boolean } = {},
): ComponentType<P> & { late: Late<ComponentType<P>> } {
  const code = late(load, { idle })
  const View = (props: P) => {
    const Loaded = code.use(needed(props))
    return Loaded ? createElement(Loaded, props) : fallback(props)
  }
  return Object.assign(View, { late: code })
}
