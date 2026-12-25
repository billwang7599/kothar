import { createElement, type ComponentType, type ReactNode, useCallback, useState, useSyncExternalStore } from 'react'
import { whenIdleFree } from './idle-gate.ts'
import { LateFailed } from './late-failed.tsx'

/**
 * Code the first paint doesn't need, kept out of the app's main file and loaded on first need (or once the window is
 * idle after launch): KaTeX, the Notes editor. A late module is read synchronously once it's in, and whatever reads it
 * through `use()` draws again when it arrives.
 *
 * Not React.lazy and Suspense: a lazy view suspends on its first draw even when its file is already loaded, and React
 * holds a Suspense boundary's content back up to 300 ms after its fallback shows. A late view draws at once when its
 * code is in, and its fallback (never a spinner) only for the few milliseconds a local file takes.
 *
 * A load can fail: a new build replaced the files while the window was open (switching builds does), so the old
 * file names are gone. A failed load is tried once more after `LATE_RETRY_MS`; if that fails too, a late view the user
 * asked for says so in its place, with Try again (late-failed.tsx), rather than drawing nothing.
 */
type LateState<T> = {
  /** The module when it's in. */
  value?: T
  /** The last load someone waited on failed twice in a row; cleared by `retry`, `dismiss` or a load that works. */
  failed: boolean
  /** Try again was pressed and that load hasn't settled yet. */
  trying: boolean
}

export type Late<T> = {
  /** Starts loading, once; resolves with the module. A failed load is tried once more after a short wait; if that
   * fails too it's logged and the promise rejects, and the next start tries again. `quiet`: a fetch ahead of need (the
   * idle one), whose failure nobody is waiting on, so it never marks the module failed. */
  start: (quiet?: boolean) => Promise<T>
  /** The module when it's in, else undefined. */
  get: () => T | undefined
  /** The module when it's in, else undefined, drawing again when it arrives. Starts the load unless `wanted` is false. */
  use: (wanted?: boolean) => T | undefined
  subscribe: (listener: () => void) => () => void
  /** The whole state, a new object on each change (for useSyncExternalStore). */
  state: () => LateState<T>
  /** Try again after a failure: loads again, keeping the failure shown (as trying) until it settles. */
  retry: () => void
  /** Forget a failure without loading, so the next time it's wanted (a dialog opened again) starts afresh. */
  dismiss: () => void
}

const same = () => null
/**
 * What `read` says, drawn again when it changes. Kept as ordinary state, with the store hook only listening: given the
 * value itself, that hook has React throw away a draw it was making in slices when the value changes meanwhile, and
 * make it again in one go. Code asked for by the draw arrives just then: under the startup intro that was the whole
 * workspace, drawn while the dots flew.
 */
function useRead<S>(subscribe: (listener: () => void) => () => void, read: () => S): S {
  const [now, setNow] = useState(read)
  const listen = useCallback(() => {
    const again = () => setNow(() => read())
    // It may have changed between the draw and now.
    again()
    return subscribe(again)
  }, [subscribe, read])
  useSyncExternalStore(listen, same, same)
  return now
}

/** How long a failed load waits before its one automatic second try. */
export const LATE_RETRY_MS = 600

export function late<T>(load: () => Promise<T>, { idle = false }: { idle?: boolean } = {}): Late<T> {
  let state: LateState<T> = { failed: false, trying: false }
  let loading: Promise<T> | undefined
  // Whether anyone but the idle fetch has asked for the load in flight: only then does its failure show.
  let awaited = false
  const listeners = new Set<() => void>()
  const set = (next: Partial<LateState<T>>) => {
    state = { ...state, ...next }
    for (const listener of listeners) listener()
  }
  const wait = () => new Promise<void>((done) => setTimeout(done, LATE_RETRY_MS))
  const start = (quiet = false) => {
    if (!quiet) awaited = true
    return (loading ??= load()
      .catch((error: unknown) => {
        console.warn('Kothar: a part of the window failed to load; trying again', error)
        return wait().then(load)
      })
      .then(
        (loaded) => {
          set({ value: loaded, failed: false, trying: false })
          return loaded
        },
        (error: unknown) => {
          loading = undefined
          console.error('Kothar: a part of the window failed to load', error)
          if (awaited) set({ failed: true, trying: false })
          awaited = false
          throw error
        },
      ))
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => void listeners.delete(listener)
  }
  const get = () => state.value
  const use = (wanted = true) => {
    const loaded = useRead(subscribe, get)
    if (loaded === undefined && wanted) start().catch(() => {})
    return loaded
  }
  const retry = () => {
    if (state.value !== undefined) return
    set({ trying: true })
    start().catch(() => {})
  }
  const dismiss = () => {
    if (state.failed) set({ failed: false, trying: false })
  }
  // Fetched once the window has drawn and is idle, so it's in before anyone opens it; while the startup intro moves,
  // only once it's still (idle-gate.ts). Not in tests (no idle callback).
  if (idle && typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
    const idleStart = () => whenIdleFree(() => window.requestIdleCallback(() => void start(true).catch(() => {}), { timeout: 4000 }))
    window.requestIdleCallback(idleStart, { timeout: 4000 })
  }
  return { start, get, use, subscribe, state: () => state, retry, dismiss }
}

/** A dialog's way to close, when its props have one (`close`), for the failure sheet's Close and Esc. */
export const closeOf = (props: object) => {
  const close = (props as { close?: unknown }).close
  return typeof close === 'function' ? (close as () => void) : undefined
}

/**
 * A component from a late module: drawn as soon as its code is in, `fallback` (calm and quiet, the same size where it
 * can be) until then. `needed`: whether these props need the code now (a dialog: while it's open); while they don't,
 * the view waits for the idle fetch rather than starting one.
 *
 * If its code fails to load (twice) while needed, it says so with Try again: in the fallback's place when it has one (a
 * panel's body, the editor), or, with no fallback (a dialog, which has no place until it opens), as a small sheet over
 * the window whose Close (and Esc) closes the dialog through its `close` prop.
 */
export function lateView<P extends object>(
  load: () => Promise<ComponentType<P>>,
  { fallback, needed = () => true, idle = false }: { fallback?: (props: P) => ReactNode; needed?: (props: P) => boolean; idle?: boolean } = {},
): ComponentType<P> & { late: Late<ComponentType<P>> } {
  const code = late(load, { idle })
  const View = (props: P) => {
    const { value: Loaded, failed, trying } = useRead(code.subscribe, code.state)
    if (Loaded) return createElement(Loaded, props)
    const wanted = needed(props)
    if (wanted && failed) {
      const close = closeOf(props)
      return createElement(LateFailed, {
        sheet: !fallback,
        trying,
        retry: code.retry,
        close: close && (() => (code.dismiss(), close())),
      })
    }
    if (wanted) code.start().catch(() => {})
    return fallback ? fallback(props) : null
  }
  return Object.assign(View, { late: code })
}
