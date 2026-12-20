// Which extension panels each window shows, so an extension in a process of its own isn't stopped for idling while
// one of its panels is on screen (step 5 of docs/plans/out-of-process-extensions.md). A window says it shows a panel by
// asking for its view (extension.panel.get) and that it stopped by extension.panel.close; a window that goes away
// without saying so (closed, crashed, its connection lost) lets go of all of its panels at once, so nothing is held by a
// window that isn't there. A panel shows in one place per window (its placement), so asking for it again (a retry, a
// reconnect) changes nothing, and one close lets it go.
//
// Only extensions behind the protocol (KOTHAR_EXTENSION_RPC=1) have an idle stop to hold off; for the rest this only
// keeps a small map.
import type { Extension } from '@kothar/extension-api'
import { connectionOf } from './extension-rpc.ts'

const keyOf = (chatId: string, extensionId: string, panelId: string) => `${chatId}\n${extensionId}\n${panelId}`
const extensionOfKey = (key: string) => key.split('\n')[1]!

export function openPanelHolds(deps: { extensionWithId: (id: string) => Extension | undefined }) {
  // Per window (its socket's reply), the panels it shows.
  const windows = new Map<object, Set<string>>()

  const held = (extensionId: string) => {
    for (const shown of windows.values()) for (const key of shown) if (extensionOfKey(key) === extensionId) return true
    return false
  }

  // Tells the extension's connection, if it has one, whether a window shows one of its panels now.
  const sync = (extension: Extension | undefined) => {
    if (extension) connectionOf(extension)?.keepAwake(held(extension.id))
  }
  const syncId = (extensionId: string) => sync(deps.extensionWithId(extensionId))

  return {
    shown(window: object, chatId: string, extensionId: string, panelId: string) {
      const shown = windows.get(window) ?? new Set<string>()
      windows.set(window, shown)
      shown.add(keyOf(chatId, extensionId, panelId))
      syncId(extensionId)
    },
    closed(window: object, chatId: string, extensionId: string, panelId: string) {
      const shown = windows.get(window)
      if (!shown?.delete(keyOf(chatId, extensionId, panelId))) return
      if (!shown.size) windows.delete(window)
      syncId(extensionId)
    },
    // A window went away: whatever it showed is let go.
    windowGone(window: object) {
      const shown = windows.get(window)
      if (!shown) return
      windows.delete(window)
      for (const id of new Set([...shown].map(extensionOfKey))) syncId(id)
    },
    // A chat was removed: no window shows its panels any more.
    chatGone(chatId: string) {
      const ids = new Set<string>()
      for (const [window, shown] of windows) {
        for (const key of [...shown]) {
          if (!key.startsWith(`${chatId}\n`)) continue
          shown.delete(key)
          ids.add(extensionOfKey(key))
        }
        if (!shown.size) windows.delete(window)
      }
      for (const id of ids) syncId(id)
    },
    // An extension's code was swapped (or it was turned on again): its new connection hears what's shown now.
    sync,
    // How many windows show any panel: for tests, to see nothing is left behind.
    get windows() {
      return windows.size
    },
  }
}
