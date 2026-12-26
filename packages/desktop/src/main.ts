import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent, Menu, nativeTheme, Notification, powerMonitor, powerSaveBlocker, shell } from 'electron'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronUpdater from 'electron-updater'
import { ALREADY_RUNNING, envVar, startCore } from '@kothar/core/main'
import { openExtensionErrors } from '@kothar/core/extension-errors'
import { stopOnUnexpectedErrors } from '@kothar/core/unexpected-errors'
import { freezeLogFile, type FreezeWatch, watchFreezes } from '@kothar/core/freeze-log'
import { fixPath } from './shell-path.ts'
import { powerSaveHold } from './keep-awake.ts'
import { fromAppWindow, leavesSrcdoc } from './frame-guard.ts'
import { editMenu } from './context-menu.ts'
import { createUpdates, type Updates } from './updates.ts'
import { FULL_DISK_ACCESS_URL, fullDiskAccess } from './full-disk-access.ts'
import { quitGate } from './quit-confirm.ts'
import { tokenForRequest } from './core-token.ts'
import { keptFromAgents } from './kept-from-agents.ts'
import { stoppedByError } from './stopped-by-error.ts'
import { createComputers, type AddInput } from './computers.ts'

// The packaged app is one bundled main.mjs with the UI, preload, icon and built-in extensions beside it (see
// scripts/stage.mjs); from the repo, each sits where the source tree has it.
const packaged = app.isPackaged
const local = (inRepo: string, inApp: string) => fileURLToPath(new URL(packaged ? inApp : inRepo, import.meta.url))
const uiDir = local('../../ui/dist', 'ui')
const preload = local('preload.cjs', 'preload.cjs')
const extensionsDir = packaged ? fileURLToPath(new URL('extensions/', import.meta.url)) : undefined
// A page that dies again this soon after a reload stays dead instead of looping.
const RELOAD_COOLDOWN_MS = 10_000
const icon = local('../assets/icon.png', 'icon.png')
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))
const VIBRANCY = 'sidebar'
// The menu's keys until the UI sends the user's own (the defaults in packages/ui/src/shortcuts.ts).
const MENU_DEFAULTS: Record<string, string | null> = {
  search: 'CmdOrCtrl+O',
  commandPalette: 'CmdOrCtrl+P',
  newSpace: 'CmdOrCtrl+N',
  newSpaceFromFolder: 'CmdOrCtrl+Shift+O',
  settings: 'CmdOrCtrl+,',
  shortcuts: 'CmdOrCtrl+/',
  toggleSidebar: 'CmdOrCtrl+[',
  toggleContextPanel: 'CmdOrCtrl+]',
  lastChat: 'Ctrl+Tab',
  newestMessage: 'CmdOrCtrl+Shift+L',
  findInChat: 'CmdOrCtrl+F',
  quote: "CmdOrCtrl+'",
  marketplace: process.platform === 'darwin' ? 'Cmd+Shift+X' : 'Alt+Shift+X',
}

// Electron's own folder (Chromium's caches and the window's localStorage, where UI preferences live) would otherwise
// land in the garage, which shares the app's name.
// KOTHAR_USER_DATA moves it, with the single-instance lock, so a test copy runs beside the user's own Kothar.
app.setPath('userData', envVar(process.env, 'USER_DATA') ?? join(app.getPath('appData'), 'Kothar Desktop'))
if (!app.requestSingleInstanceLock()) app.quit()
else
  start().catch(async (error: unknown) => {
    // Another Kothar holds the garage (npm run dev, or a copy outside this app's single-instance lock): say so plainly.
    if ((error as { code?: unknown } | undefined)?.code === ALREADY_RUNNING) {
      await app.whenReady()
      await dialog.showMessageBox({
        type: 'warning',
        message: 'Kothar is already running',
        detail: `${errorText(error)}\n\nQuit the other Kothar, then open this one again.`,
      })
    } else dialog.showErrorBox('Kothar could not start', errorText(error))
    app.exit(1)
  })

async function start() {
  let running: Awaited<ReturnType<typeof startCore>> | undefined
  let closing: Promise<void> | undefined
  let closed = false
  // Set by the update notice's Restart: once the engines have stopped, install the downloaded update and relaunch.
  let installUpdate = false
  // An error nothing caught: the engines stop and the chats are saved, then the user is told and can open Kothar again.
  // During a quit there's nothing to ask, and an update being installed goes on.
  const secrets = () => running?.secrets ?? []
  // A community extension's own error doesn't stop Kothar.
  const extensionErrors = openExtensionErrors({ secrets })
  stopOnUnexpectedErrors({
    secrets,
    carriesOn: extensionErrors.carriesOn,
    stop: () => (closed ? undefined : running?.close(true)),
    end: async (error) => {
      if (closed && installUpdate) return
      const quitting = closing !== undefined
      closed = true
      try {
        await app.whenReady()
        const again = !quitting && (await dialog.showMessageBox(stoppedByError(error, running?.secrets))).response === 0
        if (again) app.relaunch()
      } finally {
        app.exit(1)
      }
    },
  })
  // Opened from Finder, the app has launchd's bare PATH and would find no engine.
  if (packaged) await fixPath()
  await app.whenReady()
  if (process.platform === 'darwin') app.dock?.setIcon(icon)
  // Restart (Settings, after community extension changes) quits as usual, stopping every chat and process, then
  // relaunches. The user already chose it, so it doesn't ask "Quit Kothar?".
  const kothar = (running = await startCore({
    extensionErrors,
    uiDir,
    ...(extensionsDir && { extensionsDir }),
    restart: () => {
      quit.allow()
      app.relaunch()
      app.quit()
    },
    // Show in Finder: the core has already checked the path is one of Kothar's own (host.reveal).
    reveal: async (path) => shell.showItemInFolder(path),
    // The Mac stays awake while a reply, a subagent or a memory summary runs; the display may still sleep.
    keepAwake: powerSaveHold(powerSaveBlocker),
    // The app's own folder (kept-from-agents.ts): the window's token no longer goes in its Session Storage
    // (core-token.ts), but an older build's may still sit there, dead since its core stopped.
    secrets: keptFromAgents(app.getPath('userData'), app.getPath('home')),
    // What other computers are told (hello, /.well-known/kothar): the bundled app can't read the desktop package.json.
    version: app.getVersion(),
  }))
  // The freeze log (freeze-log.ts): this process stopping for seconds, or the window freezing or crashing, is written to
  // the main folder's private/freezes.log, on this Mac only. Its worker starts once the window shows, off the launch's path.
  let freezes: FreezeWatch | undefined

  const window = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 375,
    minHeight: 600,
    useContentSize: true,
    title: 'Kothar',
    icon,
    show: false,
    // Only a window created with vibrancy gets a see-through compositor; adding it later paints over stale frames.
    vibrancy: VIBRANCY,
    visualEffectState: 'active',
    // Chromium's PDF viewer counts as a plugin, and attachment previews need it.
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      plugins: true,
      // Words are checked as you type in text fields; a right-click on one offers fixes (editMenu below).
      spellcheck: true,
      // Tells the preload to offer the updater (window.kothar.updates), which only the packaged app runs.
      // --kothar-full-disk-access offers Settings' Full Disk Access row: only the packaged Mac app is the app macOS
      // asks about (run from the repo, it's Electron or the terminal that started it).
      additionalArguments: [
        ...(packaged ? ['--kothar-updates'] : []),
        ...(packaged && process.platform === 'darwin' ? ['--kothar-full-disk-access'] : []),
      ],
    },
  })
  window.once('ready-to-show', () => {
    window.show()
    freezes = watchFreezes({ file: freezeLogFile(kothar.garage), version: app.getVersion() })
  })
  // macOS checks with the system's own speller and languages. Elsewhere, if Electron picked none, use the system's.
  const spelling = window.webContents.session
  if (process.platform !== 'darwin' && !spelling.getSpellCheckerLanguages().length) {
    const known = new Set(spelling.availableSpellCheckerLanguages)
    const wanted = app.getPreferredSystemLanguages().filter((l) => known.has(l))
    if (wanted.length) spelling.setSpellCheckerLanguages(wanted)
  }
  window.webContents.on('context-menu', (_event, params) => {
    const items = editMenu(params, {
      replace: (word) => window.webContents.replaceMisspelling(word),
      learn: (word) => spelling.addWordToSpellCheckerDictionary(word),
    })
    if (items) Menu.buildFromTemplate(items).popup({ window })
  })
  let lastReloadMs = 0
  window.on('unresponsive', () => freezes?.window({ type: 'unresponsive' }))
  window.on('responsive', () => freezes?.window({ type: 'responsive' }))
  window.webContents.on('render-process-gone', (_event, { reason, exitCode }) => {
    if (reason !== 'clean-exit') freezes?.window({ type: 'gone', reason, exitCode })
    if (reason === 'clean-exit' || Date.now() - lastReloadMs < RELOAD_COOLDOWN_MS) return
    lastReloadMs = Date.now()
    window.reload()
  })

  const installAndQuit = () => {
    // Squirrel.Mac may still be unpacking the update; if it never finishes, quit anyway (it installs next time).
    setTimeout(() => app.quit(), 60_000).unref()
    try {
      electronUpdater.autoUpdater.quitAndInstall()
    } catch (error) {
      console.warn('[updates]', error)
      app.quit()
    }
  }
  // "Quit Kothar?" (quit-confirm.ts): ⌘Q, the Quit menus, ⌘W and the close button all reach before-quit and ask there.
  // Attached to the window, so it still shows when the page is hung or blank; Return quits, Esc cancels.
  const quit = quitGate({
    working: () => kothar.core.chats().filter((c) => c.status !== 'idle').length,
    ask: async ({ message, detail }, signal) => {
      // Minimized or hidden (⌘H, then Quit from the Dock), the question would be out of sight.
      if (process.platform === 'darwin') app.show()
      if (window.isMinimized()) window.restore()
      window.show()
      if (process.platform === 'darwin') app.focus({ steal: true })
      const { response } = await dialog.showMessageBox(window, {
        type: 'question',
        message,
        ...(detail && { detail }),
        buttons: ['Quit', 'Cancel'],
        defaultId: 0,
        cancelId: 1,
        signal,
      })
      return response === 0
    },
    quit: () => app.quit(),
  })
  let confirming = false
  let forcing = false
  const forceQuit = () => {
    forcing = true
    void kothar.close(true)
  }
  const confirmForceQuit = async () => {
    if (confirming || forcing || closed) return
    confirming = true
    const { response } = await dialog.showMessageBox(window, {
      type: 'warning',
      message: 'Force quit?',
      detail: 'Engines stop without finishing their turn. Any still running after a few seconds are killed.',
      buttons: ['Force Quit', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    })
    confirming = false
    if (response === 0) forceQuit()
  }
  app.on('before-quit', (event) => {
    if (closed) return
    event.preventDefault()
    if (closing) return void confirmForceQuit()
    if (!quit.mayQuit()) return
    if (kothar.core.chats().some((c) => c.status !== 'idle')) window.webContents.send('quitting')
    // A server's SSH tunnel and the broker end with the app (ssh is signalled here, not left behind).
    void computers.close().catch((error: unknown) => console.warn('[computers]', error))
    closing = kothar.close().finally(() => {
      closed = true
      if (installUpdate) installAndQuit()
      else app.quit()
    })
  })
  // ⌘W and the close button quit the whole app, so they ask the same question, from before-quit.
  window.on('close', (event) => {
    if (closed) return
    event.preventDefault()
    app.quit()
  })
  // The Mac logging out, restarting or shutting down (Electron sends this only for NSWorkspaceWillPowerOffNotification
  // on macOS, logind on Linux), or Windows ending the session: no question, and one already open closes and quits.
  powerMonitor.on('shutdown', () => {
    if (quit.allow()) app.quit()
  })
  // An SSH tunnel whose link died while the Mac slept starts again now, rather than after ssh notices.
  powerMonitor.on('resume', () => computers.wake())
  window.on('session-end', () => quit.allow())
  app.on('window-all-closed', () => app.quit())
  app.on('second-instance', () => {
    if (window.isMinimized()) window.restore()
    window.focus()
  })
  ipcMain.handle('force-quit', confirmForceQuit)
  const onSignal = () => {
    if (forcing) app.exit(1)
    else if (closing) forceQuit()
    else {
      quit.allow()
      app.quit()
    }
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, onSignal)

  // The notice's Restart is the user's yes already: it doesn't ask "Quit Kothar?".
  const updates = packaged
    ? startUpdates(window, () => {
        installUpdate = true
        quit.allow()
      })
    : undefined

  // Computers (computers.ts): the servers this Mac paired with. The window reaches the one it shows through the
  // broker, a guarded door on 127.0.0.1; device tokens stay here. Only the window's own main frame may ask.
  const computers = createComputers({
    dir: app.getPath('userData'),
    windowOrigin: kothar.uiUrl,
    local: { base: kothar.uiUrl, origin: kothar.uiUrl, token: kothar.token },
    // This Mac's page carries no token: it asks the shell for it (core-token.ts).
    localUrl: `${kothar.uiUrl}/`,
    device: hostname().replace(/\.local$/, ''),
    open: (url) => {
      if (!window.isDestroyed()) void window.loadURL(url).catch((error: unknown) => console.warn('[computers]', error))
    },
    onChange: (state) => {
      if (!window.isDestroyed()) window.webContents.send('servers-changed', state)
    },
  })
  process.on('exit', () => computers.closeNow())
  const fromWindow =
    <A extends unknown[], R>(handle: (...args: A) => R) =>
    (event: IpcMainInvokeEvent, ...args: A) => {
      if (!fromAppWindow(event, window.webContents, kothar.uiUrl)) throw new Error('Not allowed')
      return handle(...args)
    }
  ipcMain.handle('servers-list', fromWindow(() => computers.list()))
  ipcMain.handle('servers-status', fromWindow(() => computers.status()))
  ipcMain.handle('servers-add', fromWindow((input: AddInput) => computers.add(input)))
  ipcMain.handle('servers-rename', fromWindow((id: unknown, name: unknown) => computers.rename(id, name)))
  ipcMain.handle('servers-remove', fromWindow((id: unknown) => computers.remove(id)))
  ipcMain.handle('servers-connect', fromWindow((id: unknown) => computers.connect(id ?? null)))
  ipcMain.handle('servers-disconnect', fromWindow(() => computers.connect(null)))

  const pickFolder = async (title = 'New space from folder') => {
    const result = await dialog.showOpenDialog(window, { title, properties: ['openDirectory', 'createDirectory'] })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  }
  ipcMain.handle('pick-folder', (_event, title?: string) => pickFolder(title))
  // Import projects: several folders at once.
  ipcMain.handle('pick-folders', async (_event, title = 'Add project folders') => {
    const result = await dialog.showOpenDialog(window, { title, properties: ['openDirectory', 'multiSelections'] })
    return result.canceled ? [] : result.filePaths
  })
  // Settings → General → macOS: whether Kothar has Full Disk Access, and the System Settings page that turns it on.
  ipcMain.handle('full-disk-access', () => (process.platform === 'darwin' ? fullDiskAccess(app.getPath('home')) : 'unknown'))
  ipcMain.on('open-full-disk-access', () => {
    if (process.platform === 'darwin') void shell.openExternal(FULL_DISK_ACCESS_URL).catch((error: unknown) => console.warn('[full disk access]', error))
  })
  ipcMain.handle('pick-files', async (_event, title = 'Choose files') => {
    const result = await dialog.showOpenDialog(window, { title, properties: ['openFile', 'multiSelections'] })
    return result.canceled ? [] : result.filePaths
  })
  // The UI decides when to notify (packages/ui/src/notifications.ts); clicking one brings the window up on its chat.
  // Each is kept until clicked or closed, or macOS may drop it (and its click) once it's garbage collected.
  const notifications = new Set<Notification>()
  ipcMain.on('notify', (_event, shown: { title?: unknown; body?: unknown; open?: unknown }) => {
    if (!Notification.isSupported() || typeof shown?.title !== 'string') return
    const notification = new Notification({ title: shown.title, body: typeof shown.body === 'string' ? shown.body : '' })
    const open = typeof shown.open === 'string' ? shown.open : undefined
    notifications.add(notification)
    notification.on('click', () => {
      notifications.delete(notification)
      if (window.isMinimized()) window.restore()
      window.show()
      window.focus()
      if (open !== undefined) window.webContents.send('open-chat', open)
    })
    notification.on('close', () => notifications.delete(notification))
    notification.show()
  })
  // kothar space in a terminal asked for a space (the core's chat.show): Kothar comes to the front over the terminal.
  ipcMain.on('focus-window', () => {
    if (window.isMinimized()) window.restore()
    window.show()
    if (process.platform === 'darwin') app.focus({ steal: true })
    window.focus()
  })
  // The Inbox's count on the Dock icon (macOS) or the launcher (some Linux desktops).
  ipcMain.on('set-badge', (_event, count: unknown) => {
    app.setBadgeCount(typeof count === 'number' && Number.isInteger(count) && count > 0 ? count : 0)
  })
  ipcMain.on('set-appearance', (_event, appearance: { scheme: string; vibrancy: boolean; background: string }) => {
    const { scheme, vibrancy, background } = appearance
    if (scheme === 'system' || scheme === 'light' || scheme === 'dark') nativeTheme.themeSource = scheme
    if (process.platform === 'darwin') window.setVibrancy(vibrancy ? VIBRANCY : null)
    window.setBackgroundColor(background)
  })

  // The menu shows the user's own keys: the UI sends them on start and whenever they change (Settings → Shortcuts).
  // A click runs the same action as the keys; a key press the page already handled never reaches the menu.
  let accelerators: Record<string, string | null> = MENU_DEFAULTS
  // Wording the UI sends for items that follow its state (⌘⇧X: Marketplace… or Skills and tools…).
  let labels: Record<string, string> = {}
  const item = (action: string, label: string) => ({
    label: labels[action] ?? label,
    accelerator: accelerators[action] ?? undefined,
    click: () => window.webContents.send('shortcut', action),
  })
  const buildMenu = () => {
    const mac = process.platform === 'darwin'
    const settings = item('settings', mac ? 'Settings…' : 'Settings')
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        ...(mac
          ? [
              {
                label: app.name,
                submenu: [
                  { role: 'about' as const },
                  ...(updates ? [{ label: 'Check for Updates…', click: () => updates.check(true) }] : []),
                  { type: 'separator' as const },
                  settings,
                  { type: 'separator' as const },
                  { role: 'services' as const },
                  { type: 'separator' as const },
                  { role: 'hide' as const },
                  { role: 'hideOthers' as const },
                  { role: 'unhide' as const },
                  { type: 'separator' as const },
                  { role: 'quit' as const },
                ],
              },
            ]
          : []),
        {
          label: 'File',
          submenu: [
            item('search', 'Search…'),
            item('marketplace', 'Marketplace…'),
            { type: 'separator' },
            item('newSpace', 'New space…'),
            item('newSpaceFromFolder', 'New space from folder…'),
            ...(mac ? [] : [settings]),
            { type: 'separator' },
            { role: mac ? 'close' : 'quit' },
          ],
        },
        {
          label: 'Edit',
          submenu: [
            { role: 'undo' },
            { role: 'redo' },
            { type: 'separator' },
            { role: 'cut' },
            { role: 'copy' },
            { role: 'paste' },
            { role: 'pasteAndMatchStyle' },
            { role: 'delete' },
            { role: 'selectAll' },
            { type: 'separator' },
            item('findInChat', 'Find…'),
            item('quote', 'Quote selection'),
          ],
        },
        {
          label: 'View',
          submenu: [
            item('commandPalette', 'Command palette…'),
            { type: 'separator' },
            item('toggleSidebar', 'Left sidebar'),
            item('toggleContextPanel', 'Right sidebar'),
            { type: 'separator' },
            item('lastChat', 'Last chat'),
            item('newestMessage', 'Newest message'),
            { type: 'separator' },
            // The rest of Electron's own View menu.
            { role: 'reload' },
            { role: 'forceReload' },
            { role: 'toggleDevTools' },
            { type: 'separator' },
            { role: 'resetZoom' },
            { role: 'zoomIn' },
            { role: 'zoomOut' },
            { type: 'separator' },
            { role: 'togglefullscreen' },
          ],
        },
        { role: 'windowMenu' },
        {
          role: 'help',
          submenu: [
            item('shortcuts', 'Keyboard shortcuts'),
            { type: 'separator' },
            item('reportBug', 'Report a bug…'),
            item('requestFeature', 'Request a feature…'),
          ],
        },
      ]),
    )
  }
  buildMenu()
  ipcMain.on('set-menu-shortcuts', (_event, next: Record<string, string | null>, nextLabels?: Record<string, string>) => {
    accelerators = { ...MENU_DEFAULTS, ...next }
    labels = Object.fromEntries(Object.entries(nextLabels ?? {}).filter(([, label]) => typeof label === 'string'))
    buildMenu()
  })

  const openOutside = (url: string) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
  }
  window.webContents.setWindowOpenHandler(({ url }) => {
    openOutside(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin === kothar.uiUrl) return
    event.preventDefault()
    openOutside(url)
  })
  // A sandboxed page (an extension's HTML, drawn from srcdoc) stays itself: it can't navigate its frame to the network.
  window.webContents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame && leavesSrcdoc(event.frame?.url, event.url)) event.preventDefault()
  })
  // The page asks for its token (preload.cjs, core-token.ts) rather than finding it in the URL, which the UI would keep in
  // sessionStorage, on disk.
  ipcMain.on('core-token', (event) => {
    event.returnValue = tokenForRequest(event, { window: window.webContents, uiUrl: kothar.uiUrl, token: kothar.token })
  })
  // This Mac, or the computer the window showed when Kothar quit (servers.json is read only if it exists).
  await window.loadURL(await computers.startUrl())
}

// The updater (updates.ts), in the packaged app only: an unpackaged run has no app-update.yml, and Squirrel.Mac would
// refuse an update signed differently from it anyway. Its state goes to the window as 'update-state'; the window's
// notice and Settings → General call back through the preload (window.kothar.updates). Restart quits the normal way
// (installUpdateOnQuit makes before-quit stop the engines, then install instead of only quitting).
function startUpdates(window: BrowserWindow, installUpdateOnQuit: () => void): Updates {
  const { autoUpdater } = electronUpdater
  // electron-updater logs every step; the console is where the rest of Kothar's main process logs too.
  autoUpdater.logger = { info: () => {}, warn: (m: unknown) => console.warn('[updates]', m), error: () => {}, debug: () => {} }
  const show = async (options: Electron.MessageBoxOptions) => {
    if (window.isMinimized()) window.restore()
    window.show()
    return dialog.showMessageBox(window, options)
  }
  const updates = createUpdates({
    updater: autoUpdater,
    current: app.getVersion(),
    prefsFile: join(app.getPath('userData'), 'updates.json'),
    publish: (info) => {
      if (window.isDestroyed()) return
      // The menu's Check for Updates… opens the notice; bring the window up so it's seen.
      if (info.prompt && window.isMinimized()) window.restore()
      window.webContents.send('update-state', info)
    },
    ask: {
      upToDate: (current) =>
        void show({ type: 'info', message: 'You’re up to date', detail: `Kothar ${current} is the newest version.` }),
      failed: (message) =>
        void show({ type: 'warning', message: 'Couldn’t check for updates', detail: message }),
    },
    restart: () => {
      installUpdateOnQuit()
      app.quit()
    },
  })
  ipcMain.handle('update-info', () => updates.info())
  ipcMain.on('update-check', () => updates.check())
  ipcMain.on('update-auto', (_event, on: unknown) => updates.setAuto(on === true))
  ipcMain.on('update-download', () => updates.download())
  ipcMain.on('update-decline', () => updates.decline())
  ipcMain.on('update-later', () => updates.later())
  ipcMain.on('update-restart', () => updates.restart())
  app.on('will-quit', () => updates.stop())
  // Checks on its own only when the user turned on Check for updates automatically (off by default).
  updates.start()
  return updates
}
