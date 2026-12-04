// Which transcript rows the user opened or closed themselves, by chat and log entry, kept outside the rows so the
// choice survives a row leaving the page (a long chat unloads what's far from the view) and coming back. Only this
// session's choices, and a bounded number of them.
import { useState, useSyncExternalStore } from 'react'

/** Choices kept, the oldest dropped first past this. */
export const KEPT_FOLDS = 2000

const folds = new Map<string, boolean>()
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The key a row's choice is kept under: its chat, what kind of row it is, and what names its first item (itemId). */
export const foldKey = (chatId: string, kind: string, id: string | number | undefined) =>
  id === undefined ? undefined : `${chatId}/${kind}/${id}`

export function setFold(key: string, open: boolean) {
  folds.delete(key)
  folds.set(key, open)
  while (folds.size > KEPT_FOLDS) folds.delete(folds.keys().next().value!)
  for (const listener of listeners) listener()
}

/**
 * The user's own choice for a row (undefined until they open or close it) and how to make it: kept by key when the row
 * has one, else only while the row is in the page.
 */
export function useFold(key: string | undefined): [boolean | undefined, (open: boolean) => void] {
  const [local, setLocal] = useState<boolean>()
  const kept = useSyncExternalStore(subscribe, () => (key === undefined ? undefined : folds.get(key)))
  return key === undefined ? [local, setLocal] : [kept, (open) => setFold(key, open)]
}

/** Forgets every choice, for tests. */
export function forgetFolds() {
  folds.clear()
}
