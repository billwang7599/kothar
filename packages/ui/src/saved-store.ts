import { useSyncExternalStore } from 'react'
import { computerKey } from './computer-key.ts'

/**
 * A choice about this window's view (popup sizes, chats folded in the sidebar), kept in localStorage: read once, saved on
 * each change, drawn again wherever it's used. `parse` makes what's saved (null when nothing is, or it's unreadable)
 * into a value; `toJson` turns a value back into what's saved.
 */
export function savedStore<T>(key: string, parse: (saved: unknown) => T, toJson: (value: T) => unknown = (value) => value) {
  const listeners = new Set<() => void>()
  const read = () => {
    try {
      return parse(JSON.parse(localStorage.getItem(key) ?? 'null'))
    } catch {
      return parse(null)
    }
  }
  let current = read()
  const changed = () => {
    for (const listener of listeners) listener()
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  const get = () => current
  return {
    /** The value now, outside React. */
    get,
    write(next: T) {
      current = next
      localStorage.setItem(key, JSON.stringify(toJson(next)))
      changed()
    },
    /** Rereads what's saved, for tests that clear storage. */
    reload() {
      current = read()
      changed()
    },
    /** The value, drawing again when it changes. */
    useValue: () => useSyncExternalStore(subscribe, get, get),
  }
}

/** A set of ids kept per computer (computer-key.ts), such as the chats folded in the sidebar. Empty by default. */
export function savedSet(name: string) {
  const store = savedStore(
    computerKey(name),
    (saved): ReadonlySet<string> => new Set(Array.isArray(saved) ? saved.filter((id) => typeof id === 'string') : []),
    (ids) => [...ids],
  )
  return {
    ...store,
    /** Adds or removes one id, and saves. */
    set(id: string, on: boolean) {
      const now = store.get()
      if (now.has(id) === on) return
      const next = new Set(now)
      if (on) next.add(id)
      else next.delete(id)
      store.write(next)
    },
  }
}
