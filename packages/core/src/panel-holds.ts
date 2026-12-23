// Which extension panels each window shows, so an extension in a process of its own isn't stopped for idling while
// one of its panels is on screen (step 5 of docs/plans/out-of-process-extensions.md). A window says it shows a panel by
// asking for its view (extension.panel.get) and that it stopped by extension.panel.close; a window that goes away
// without saying so (closed, crashed, its connection lost) lets go of all of its panels at once, so nothing is held by a
// window that isn't there. One window can show a panel in two places at once (a dock panel is a sidebar tab too, and
// the dock stays open behind the sidebar), so each place holds it on its own: the window says where (the message's
// place), and closing it in one place leaves the other's hold. Asking for it again in the same place (a retry, a
// reconnect) changes nothing, and one close there lets that place go.
//
// An extension's own part of a Settings page (Extension.settingsView) holds it the same way, for as long as a window
// shows it: asked for with extension.settingsView.get and let go with extension.settingsView.close. The Settings page
// and the Marketplace (whose tabs an extension may fill) each hold it in their own place, so closing one leaves the
// other's hold.
//
// Only extensions behind the protocol (KOTHAR_EXTENSION_RPC=1) have an idle stop to hold off; for the rest this only
// keeps a small map.
import type { Extension } from '@kothar/extension-api'
import { connectionOf } from './extension-rpc.ts'

const keyOf = (chatId: string, extensionId: string, panelId: string, place: string) => `${chatId}\n${extensionId}\n${panelId}\n${place}`
// What a settings view is held under: no chat id has a NUL in it, so a removed chat never lets go of one.
const SETTINGS = '\0settings'
export type SettingsPlace = 'settings' | 'market'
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

  // place: where in the window (shared.ts PanelPlace), or '' from a window that doesn't say.
  const shown = (window: object, chatId: string, extensionId: string, panelId: string, place = '') => {
    const keys = windows.get(window) ?? new Set<string>()
    windows.set(window, keys)
    keys.add(keyOf(chatId, extensionId, panelId, place))
    syncId(extensionId)
  }
  const closed = (window: object, chatId: string, extensionId: string, panelId: string, place = '') => {
    const keys = windows.get(window)
    if (!keys?.delete(keyOf(chatId, extensionId, panelId, place))) return
    if (!keys.size) windows.delete(window)
    syncId(extensionId)
  }

  return {
    shown,
    closed,
    // A window shows an extension's settings view in a place, or stopped showing it there.
    settingsShown(window: object, extensionId: string, place: SettingsPlace) {
      shown(window, SETTINGS, extensionId, place)
    },
    settingsClosed(window: object, extensionId: string, place: SettingsPlace) {
      closed(window, SETTINGS, extensionId, place)
    },
    // A window went away: whatever it showed is let go. Returns the panels it showed, as chat, extension and panel ids.
    windowGone(window: object): [string, string, string][] {
      const shown = windows.get(window)
      if (!shown) return []
      windows.delete(window)
      for (const id of new Set([...shown].map(extensionOfKey))) syncId(id)
      return [...shown].flatMap((key) => (key.startsWith(SETTINGS) ? [] : [key.split('\n').slice(0, 3) as [string, string, string]]))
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
    // Whether any window shows the chat's panel, in any place.
    showing(chatId: string, extensionId: string, panelId: string) {
      const prefix = `${chatId}\n${extensionId}\n${panelId}\n`
      for (const shown of windows.values()) for (const key of shown) if (key.startsWith(prefix)) return true
      return false
    },
    // An extension's code was swapped (or it was turned on again): its new connection hears what's shown now.
    sync,
    // How many windows show any panel: for tests, to see nothing is left behind.
    get windows() {
      return windows.size
    },
  }
}
