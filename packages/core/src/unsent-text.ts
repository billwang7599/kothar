// Which extensions' views have text in them that a window hasn't sent yet: it lives only in that window, so an update
// waits for it (extension-busy.ts). A window says so as it changes and again as it reconnects; one that goes away
// takes its word with it.
export function openUnsentText() {
  // Per window (its socket's reply), the extensions.
  const windows = new Map<object, Set<string>>()
  return {
    set(window: object, extensionId: string, unsent: boolean) {
      const ids = windows.get(window) ?? new Set<string>()
      if (unsent) ids.add(extensionId)
      else ids.delete(extensionId)
      if (ids.size) windows.set(window, ids)
      else windows.delete(window)
    },
    windowGone: (window: object) => void windows.delete(window),
    in: (extensionId: string) => [...windows.values()].some((ids) => ids.has(extensionId)),
  }
}
