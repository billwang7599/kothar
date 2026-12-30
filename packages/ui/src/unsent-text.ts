import { createContext, useCallback, useContext, useId } from 'react'
import type { ClientMessage } from '@kothar/core/shared'
import { ExtensionIdContext } from './extension-id.ts'

/**
 * What's typed into an extension's form or editor and not sent yet lives only in this window, so the window tells the
 * core which extensions have any: an update waits for it (core unsent-text.ts). Told on a change, and all of it again
 * once reconnected, as the core forgets a window whose socket closed.
 */
const unsent = new Map<string, Set<string>>()
let post: (message: ClientMessage) => void = () => {}
const tell = (extensionId: string, has: boolean) => post({ type: 'extension.unsent', extensionId, unsent: has })

/** One place's word: it has unsent text (on), or none any more. */
export function setUnsent(extensionId: string, place: string, on: boolean) {
  const places = unsent.get(extensionId) ?? new Set<string>()
  if (places.has(place) === on) return
  if (on) places.add(place)
  else places.delete(place)
  if (places.size) unsent.set(extensionId, places)
  else unsent.delete(extensionId)
  if (places.size === (on ? 1 : 0)) tell(extensionId, on)
}

/** The socket opened: what's unsent now, by its post from here on. */
export function tellUnsent(by: typeof post) {
  post = by
  for (const extensionId of unsent.keys()) tell(extensionId, true)
}

/** For a view whose extension isn't in ExtensionIdContext (Settings' own part of a page). */
export const UnsentInContext = createContext<string | undefined>(undefined)

/** Says whether this part of an extension's view has unsent text. */
export function useUnsent(): (on: boolean) => void {
  const own = useContext(ExtensionIdContext)
  const given = useContext(UnsentInContext)
  const extension = own ?? given
  const place = useId()
  return useCallback((on) => void (extension && setUnsent(extension, place, on)), [extension, place])
}

/** A ref for something drawn only while there is unsent text: from when it's drawn to when it's gone, there is. */
export function useUnsentWhileDrawn() {
  const say = useUnsent()
  return useCallback(() => {
    say(true)
    return () => say(false)
  }, [say])
}
