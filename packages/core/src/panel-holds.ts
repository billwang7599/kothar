// Which extension panels each window shows, so a panel is drawn again on host.refresh only while someone sees it. A
// window says it shows a panel by asking for its view (extension.panel.get) and that it stopped by
// extension.panel.close; a window that goes away without saying so (closed, crashed, its connection lost) lets go of all
// of its panels at once, so nothing is held by a window that isn't there. One window can show a panel in two places at
// once (a dock panel is a sidebar tab too, and the dock stays open behind the sidebar), so each place holds it on its
// own: the window says where (the message's place), and closing it in one place leaves the other's hold. Asking for it
// again in the same place (a retry, a reconnect) changes nothing, and one close there lets that place go.
const keyOf = (chatId: string, extensionId: string, panelId: string, place: string) => `${chatId}\n${extensionId}\n${panelId}\n${place}`

export function openPanelHolds() {
  // Per window (its socket's reply), the panels it shows.
  const windows = new Map<object, Set<string>>()

  return {
    // place: where in the window (shared.ts PanelPlace), or '' from a window that doesn't say.
    shown(window: object, chatId: string, extensionId: string, panelId: string, place = '') {
      const keys = windows.get(window) ?? new Set<string>()
      windows.set(window, keys)
      keys.add(keyOf(chatId, extensionId, panelId, place))
    },
    closed(window: object, chatId: string, extensionId: string, panelId: string, place = '') {
      const keys = windows.get(window)
      if (!keys?.delete(keyOf(chatId, extensionId, panelId, place))) return
      if (!keys.size) windows.delete(window)
    },
    // A window went away: whatever it showed is let go. Returns the panels it showed, as chat, extension and panel ids.
    windowGone(window: object): [string, string, string][] {
      const shown = windows.get(window)
      if (!shown) return []
      windows.delete(window)
      return [...shown].map((key) => key.split('\n').slice(0, 3) as [string, string, string])
    },
    // A chat was removed: no window shows its panels any more.
    chatGone(chatId: string) {
      for (const [window, shown] of windows) {
        for (const key of [...shown]) if (key.startsWith(`${chatId}\n`)) shown.delete(key)
        if (!shown.size) windows.delete(window)
      }
    },
    // Whether any window shows the chat's panel, in any place.
    showing(chatId: string, extensionId: string, panelId: string) {
      const prefix = `${chatId}\n${extensionId}\n${panelId}\n`
      for (const shown of windows.values()) for (const key of shown) if (key.startsWith(prefix)) return true
      return false
    },
    // Whether any window shows any of the extension's panels in that place.
    shownIn(extensionId: string, place: string) {
      return [...windows.values()].some((shown) => [...shown].some((key) => key.split('\n')[1] === extensionId && key.endsWith(`\n${place}`)))
    },
    // How many windows show any panel: for tests, to see nothing is left behind.
    get windows() {
      return windows.size
    },
  }
}
