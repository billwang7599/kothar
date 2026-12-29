const { contextBridge, ipcRenderer, webUtils } = require('electron')

// Asked once per page and kept only here, in memory (src/core-token.ts says why).
/** @type {string | undefined} */
let coreToken
contextBridge.exposeInMainWorld('kothar', {
  coreToken: () => (coreToken ??= String(ipcRenderer.sendSync('core-token') ?? '')),
  pickFolder: (/** @type {string | undefined} */ title) => ipcRenderer.invoke('pick-folder', title),
  pickFolders: (/** @type {string | undefined} */ title) => ipcRenderer.invoke('pick-folders', title),
  pickFiles: (/** @type {string | undefined} */ title) => ipcRenderer.invoke('pick-files', title),
  // File.path is gone since Electron 32; a dropped file's real path comes from webUtils, here in the preload.
  pathForFile: (/** @type {File} */ file) => webUtils.getPathForFile(file),
  // A menu item ran a shortcut's action (by its id in the UI's shortcut registry).
  onShortcut: (/** @type {(action: string) => void} */ listener) => {
    const handler = (/** @type {unknown} */ _event, /** @type {string} */ action) => listener(action)
    ipcRenderer.on('shortcut', handler)
    return () => ipcRenderer.removeListener('shortcut', handler)
  },
  // labels: items whose wording follows the app's state, such as ⌘⇧X's Marketplace… or Skills and tools….
  setMenuShortcuts: (/** @type {Record<string, string | null>} */ accelerators, /** @type {Record<string, string> | undefined} */ labels) =>
    ipcRenderer.send('set-menu-shortcuts', accelerators, labels),
  onQuitting: (/** @type {() => void} */ listener) => {
    const handler = () => listener()
    ipcRenderer.on('quitting', handler)
    return () => ipcRenderer.removeListener('quitting', handler)
  },
  forceQuit: () => ipcRenderer.invoke('force-quit'),
  notify: (/** @type {{ title: string; body: string; open?: string }} */ shown) => ipcRenderer.send('notify', shown),
  // A notification was clicked: open its chat.
  onOpenChat: (/** @type {(chatId: string) => void} */ listener) => {
    const handler = (/** @type {unknown} */ _event, /** @type {string} */ chatId) => listener(chatId)
    ipcRenderer.on('open-chat', handler)
    return () => ipcRenderer.removeListener('open-chat', handler)
  },
  // Bring the window to the front, from another app too: kothar space in a terminal (the core's chat.show).
  focusWindow: () => ipcRenderer.send('focus-window'),
  setBadge: (/** @type {number} */ count) => ipcRenderer.send('set-badge', count),
  vibrancy: process.platform === 'darwin',
  // For a bug report's macOS field. A sandboxed preload's process still has getSystemVersion.
  macosVersion: process.platform === 'darwin' ? process.getSystemVersion() : undefined,
  setAppearance: (/** @type {unknown} */ appearance) => ipcRenderer.send('set-appearance', appearance),
  // The start page says when its ring began (src/start-page.ts), and the page after it asks, to carry on with the same one.
  ringStarted: (/** @type {number} */ at) => ipcRenderer.send('ring-started', at),
  ringStart: () => ipcRenderer.sendSync('ring-start'),
  // Computers (src/computers.ts): the servers this Mac paired with. No reply or event ever holds a device token.
  // connect(id) reloads the window on that computer, connect(null) or disconnect() on This Mac.
  servers: {
    list: () => ipcRenderer.invoke('servers-list'),
    status: () => ipcRenderer.invoke('servers-status'),
    add: (/** @type {unknown} */ input) => ipcRenderer.invoke('servers-add', input),
    rename: (/** @type {string} */ id, /** @type {string} */ name) => ipcRenderer.invoke('servers-rename', id, name),
    remove: (/** @type {string} */ id) => ipcRenderer.invoke('servers-remove', id),
    connect: (/** @type {string | null} */ id) => ipcRenderer.invoke('servers-connect', id),
    disconnect: () => ipcRenderer.invoke('servers-disconnect'),
    onChange: (/** @type {(state: unknown) => void} */ listener) => {
      const handler = (/** @type {unknown} */ _event, /** @type {unknown} */ state) => listener(state)
      ipcRenderer.on('servers-changed', handler)
      return () => ipcRenderer.removeListener('servers-changed', handler)
    },
  },
  // Full Disk Access (src/full-disk-access.ts), only in the packaged Mac app: main.ts passes --kothar-full-disk-access.
  ...(process.argv.includes('--kothar-full-disk-access') && {
    fullDiskAccess: {
      status: () => ipcRenderer.invoke('full-disk-access'),
      open: () => ipcRenderer.send('open-full-disk-access'),
    },
  }),
  // The updater (src/updates.ts), only in the packaged app: main.ts passes --kothar-updates there. The UI shows no
  // update banner or setting without it.
  ...(process.argv.includes('--kothar-updates') && {
    updates: {
      info: () => ipcRenderer.invoke('update-info'),
      onState: (/** @type {(info: unknown) => void} */ listener) => {
        const handler = (/** @type {unknown} */ _event, /** @type {unknown} */ info) => listener(info)
        ipcRenderer.on('update-state', handler)
        return () => ipcRenderer.removeListener('update-state', handler)
      },
      check: () => ipcRenderer.send('update-check'),
      setAuto: (/** @type {boolean} */ on) => ipcRenderer.send('update-auto', on === true),
      download: () => ipcRenderer.send('update-download'),
      decline: () => ipcRenderer.send('update-decline'),
      later: () => ipcRenderer.send('update-later'),
      restart: () => ipcRenderer.send('update-restart'),
    },
  }),
})
