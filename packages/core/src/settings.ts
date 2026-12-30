// Kothar's own settings in settings.json: which engines are on, the model for summaries, the work folder, the
// terminal and the editor files open with, the largest attachment, and the default permission switches. Extensions'
// own settings aren't here.
import { existsSync, mkdirSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import type { Settings } from './settings-type.ts'
import type { openModels } from './models.ts'
import { DEFAULT_ATTACHMENT_LIMIT, EARLIER_GIT_MODE, PERMISSION_SWITCHES, type Adapter, type CoreMessage, type EngineInfo, type PermissionSwitch, type SetupNote, type FirstRunState, type WorkFolder } from './shared.ts'
import { AUTOMATIC, MAC_TERMINALS } from './terminal.ts'
import { CUSTOM_EDITOR, EDITORS, installedEditors, splitCommand, SYSTEM_EDITOR, TERMINAL_EDITOR } from './editors.ts'
import { within } from './util.ts'
import { appPath, DEFAULT_APP, fileType, openAppLists, OPEN_WITH_ROWS, type OpenWithRow } from './open-with.ts'
import { checkSshHosts } from './ssh-hosts.ts'
import { checkGitMode } from './folder-modes.ts'
import { dropMovedOut, movedOutNotice } from './moved-out.ts'

export type SettingsDeps = {
  garage: string
  /** The user's home folder: never a work folder, and what ~ means in a typed path. */
  home: string
  settings: Settings
  saveSettings: () => void
  broadcast: (message: CoreMessage) => void
  canSandbox: boolean
  adapterFor: (engine: string) => Adapter | undefined
  /** Throws unless the engine is known. */
  checkEngine: (engine: string) => void
  /** Throws unless the engine is on. */
  checkEnabled: (engine: string) => void
  offersModel: (engine: string, model?: string) => boolean
  engineInfo: (engine: string) => EngineInfo
  models: Pick<ReturnType<typeof openModels>, 'settle'>
  /** Chats that follow their model list move with it. */
  followModels: () => void
  /** Extensions' background work starts once there's a work folder. */
  startExtensions: () => void
  /** Show token counts changed: extensions' panels draw again. */
  tokensShownChanged: () => void
  /** Whether a community extension with this id runs: Git or Notes back from the Marketplace. */
  running: (id: string) => boolean
  /** Runs a short macOS helper (osascript) for Open files with: listing the apps for a type, or the app chooser. */
  runHelper: (command: string, args: string[], timeoutMs: number) => Promise<{ code: number | null; stdout: string }>
  platform?: NodeJS.Platform
  now?: () => number
}

export function openAppSettings(deps: SettingsDeps) {
  const { garage, home, settings, saveSettings, broadcast, adapterFor, checkEngine, checkEnabled, offersModel, engineInfo, models } = deps
  const defaultWorkFolder = join(garage, 'work')
  const platform = deps.platform ?? process.platform
  // The apps each Open files with row can pick, asked of LaunchServices when the window first needs them.
  const appLists = openAppLists({
    platform,
    run: deps.runHelper,
    now: deps.now ?? Date.now,
    changed: () => broadcast({ type: 'workFolder.updated', workFolder: workFolder() }),
  })
  const openWithApps = () => appLists.get([...OPEN_WITH_ROWS, ...Object.keys(settings.openWith?.types ?? {})])
  const workFolder = (): WorkFolder => ({
    ...(settings.workFolder && { path: settings.workFolder }),
    defaultPath: defaultWorkFolder,
    canSandbox: deps.canSandbox,
    ...(settings.terminal && settings.terminal !== AUTOMATIC && { terminal: settings.terminal }),
    ...(process.platform === 'darwin' && { terminals: MAC_TERMINALS.map(({ id, name }) => ({ id, name })) }),
    ...(settings.editor && settings.editor !== SYSTEM_EDITOR && { editor: settings.editor }),
    ...(settings.editorCommand && { editorCommand: settings.editorCommand }),
    editors: installedEditors(process.platform, home),
    ...(settings.openWith && Object.keys(settings.openWith).length && { openWith: settings.openWith }),
    ...(platform === 'darwin' && { openWithApps: openWithApps(), chooseApp: true as const }),
    ...Object.fromEntries(
      PERMISSION_SWITCHES.flatMap((name) => (settings[name] === undefined ? [] : [[name, settings[name]]])),
    ),
    ...(settings.sshHosts?.length && { sshHosts: settings.sshHosts }),
    ...(settings.attachmentLimit !== undefined && { attachmentLimit: settings.attachmentLimit }),
    ...(settings.permissionProfiles?.length && { profiles: settings.permissionProfiles }),
    ...(settings.defaultProfile && { defaultProfile: settings.defaultProfile }),
    gitMode: settings.gitMode ?? EARLIER_GIT_MODE,
    ...(settings.gitModeNotice && { gitModeNotice: settings.gitModeNotice }),
    ...(movedOutNotice(settings, deps.running).length && { movedOut: movedOutNotice(settings, deps.running) }),
    ...(settings.showTokens === true && { showTokens: true as const }),
    ...(settings.debugMode === true && { debugMode: true as const }),
    ...(settings.spacesSeeEachOther === false && { spacesApart: true as const }),
    ...(setupState() && { setup: setupState() }),
  })
  const setupState = (): FirstRunState | undefined => {
    const { done, extensions } = settings.setup ?? {}
    if (!done && !extensions) return undefined
    return { ...(done && { done: true as const }), ...(extensions && { extensions }) }
  }
  const setEngineEnabled = (engine: string, enabled: boolean) => {
    checkEngine(engine)
    settings.engines = { ...settings.engines, [engine]: enabled }
    saveSettings()
    broadcast({ type: 'engine.updated', engine: engineInfo(engine) })
    models.settle()
    deps.followModels()
  }
  const setMemory = (engine?: string, model?: string) => {
    if (engine === undefined && model !== undefined) throw new Error('Pick the engine for summaries with its model')
    if (engine !== undefined) {
      checkEngine(engine)
      const name = adapterFor(engine)?.name ?? engine
      if (!adapterFor(engine)?.complete) throw new Error(`${name} can't write summaries`)
      checkEnabled(engine)
      if (model !== undefined && !offersModel(engine, model)) {
        throw new Error(`${name} offers no model "${model}"`)
      }
    }
    settings.memory = { ...(engine && { engine }), ...(model && { model }) }
    saveSettings()
    broadcast({ type: 'memory.updated', memory: settings.memory })
  }
  // A work folder holding the garage would let an agent write chat.json, settings and accounts.
  const checkWorkFolder = (path: string) => {
    const reachesGarage = within(garage, path) || (within(path, garage) && path !== defaultWorkFolder)
    if (reachesGarage || [home, realpathSync(home)].includes(path)) {
      throw new Error(`${path} can't be the work folder: pick a folder of its own, outside Kothar's`)
    }
  }
  const setWorkFolder = (rawPath: unknown) => {
    const typed = String(rawPath ?? '').trim().replace(/^~(?=$|\/)/, home)
    if (!isAbsolute(typed)) throw new Error("Use the folder's full path, like ~/Documents/garden")
    checkWorkFolder(resolve(typed))
    if (existsSync(typed) && !statSync(typed).isDirectory()) throw new Error(`Not a folder: ${rawPath}`)
    mkdirSync(typed, { recursive: true })
    const path = realpathSync(typed)
    checkWorkFolder(path)
    settings.workFolder = path
    saveSettings()
    broadcast({ type: 'workFolder.updated', workFolder: workFolder() })
    deps.startExtensions()
  }
  const setPermissionDefault = (name: unknown, enabled: boolean) => {
    settings[checkSwitch(name)] = enabled
    saveSettings()
    broadcast({ type: 'workFolder.updated', workFolder: workFolder() })
  }
  // The allowed SSH hosts every chat takes unless it or its space has its own list.
  const setSshHostsDefault = (hosts: unknown) => {
    const checked = checkSshHosts(hosts)
    if (checked.length) settings.sshHosts = checked
    else delete settings.sshHosts
    saveSettings()
    broadcast({ type: 'workFolder.updated', workFolder: workFolder() })
  }
  const setTerminal = (rawTerminal: unknown) => {
    const terminal = String(rawTerminal ?? '')
    if (terminal !== AUTOMATIC && !MAC_TERMINALS.some((t) => t.id === terminal)) {
      throw new Error(`Unknown terminal "${terminal}"`)
    }
    if (terminal === AUTOMATIC) delete settings.terminal
    else settings.terminal = terminal
    saveSettings()
    broadcast({ type: 'workFolder.updated', workFolder: workFolder() })
  }

  // Where agents edit git folders, for every space that didn't pick for a folder; from each chat's next message.
  const setGitMode = (rawMode: unknown) => {
    settings.gitMode = checkGitMode(rawMode)
    saveSettings()
    broadcast({ type: 'workFolder.updated', workFolder: workFolder() })
  }

  // The notice that an older install moved to In the folder: gone for good once dismissed, in every window.
  const dismissGitModeNotice = () => {
    if (!settings.gitModeNotice) return
    delete settings.gitModeNotice
    saveSettings()
    broadcast({ type: 'workFolder.updated', workFolder: workFolder() })
  }

  // Git or Notes off the "now in the Marketplace" notice, for good: Not now, or it's installed.
  const dismissMovedOut = (id: string) => {
    if (!dropMovedOut(settings, id)) return
    saveSettings()
    broadcast({ type: 'workFolder.updated', workFolder: workFolder() })
  }

  // What code and text file links open with; a custom command is kept even while another is picked, to switch back to.
  const setEditor = (rawEditor: unknown, rawCommand?: unknown) => {
    const editor = String(rawEditor ?? '')
    if (![SYSTEM_EDITOR, TERMINAL_EDITOR, CUSTOM_EDITOR].includes(editor) && !EDITORS.some((e) => e.id === editor)) {
      throw new Error(`Unknown editor "${editor}"`)
    }
    if (rawCommand !== undefined) {
      const command = String(rawCommand).trim()
      splitCommand(command)
      if (command) settings.editorCommand = command
      else delete settings.editorCommand
    }
    if (editor === SYSTEM_EDITOR) delete settings.editor
    else settings.editor = editor
    saveSettings()
    broadcast({ type: 'workFolder.updated', workFolder: workFolder() })
  }

  // Open files with, past Code and text files. A row on the default app isn't saved; an added type is, as 'system'.
  const saveOpenWith = (change: (openWith: NonNullable<Settings['openWith']>) => void) => {
    const openWith = { ...settings.openWith, types: { ...settings.openWith?.types } }
    change(openWith)
    if (!Object.keys(openWith.types).length) delete (openWith as { types?: unknown }).types
    if (Object.keys(openWith).length) settings.openWith = openWith
    else delete settings.openWith
    saveSettings()
    broadcast({ type: 'workFolder.updated', workFolder: workFolder() })
  }
  // A row's key as sent: one of OPEN_WITH_ROWS, or a type the user added.
  const openWithRow = (raw: unknown): OpenWithRow | `.${string}` => {
    if (OPEN_WITH_ROWS.includes(raw as OpenWithRow)) return raw as OpenWithRow
    const ext = fileType(raw)
    if (!settings.openWith?.types?.[ext]) throw new Error(`There's no row for ${ext}`)
    return ext as `.${string}`
  }
  const setOpenWith = (rawRow: unknown, rawApp: unknown) => {
    const row = openWithRow(rawRow)
    const app = rawApp === DEFAULT_APP ? DEFAULT_APP : appPath(rawApp)
    saveOpenWith((openWith) => {
      if (row.startsWith('.')) openWith.types![row] = app
      else if (app === DEFAULT_APP) delete openWith[row as OpenWithRow]
      else openWith[row as OpenWithRow] = app
    })
  }
  const ROW_NAMES: Record<OpenWithRow, string> = { pdf: 'PDFs', image: 'pictures', other: 'other files' }
  // Other app…: macOS's own chooser; Cancel changes nothing.
  const chooseOpenWith = async (rawRow: unknown) => {
    const row = openWithRow(rawRow)
    const app = await appLists.choose(`Choose an app to open ${row.startsWith('.') ? `${row} files` : ROW_NAMES[row as OpenWithRow]}`)
    if (app) setOpenWith(row, app)
  }
  const addOpenWithType = (rawExt: unknown) => {
    const ext = fileType(rawExt)
    if (settings.openWith?.types?.[ext]) throw new Error(`${ext} already has a row`)
    saveOpenWith((openWith) => (openWith.types![ext] = DEFAULT_APP))
  }
  // Renaming keeps the row's app and its place in the list.
  const renameOpenWithType = (rawFrom: unknown, rawTo: unknown) => {
    const from = openWithRow(rawFrom)
    const to = fileType(rawTo)
    if (!from.startsWith('.') || to === from) return
    if (settings.openWith?.types?.[to]) throw new Error(`${to} already has a row`)
    saveOpenWith((openWith) => {
      openWith.types = Object.fromEntries(Object.entries(openWith.types!).map(([ext, app]) => [ext === from ? to : ext, app]))
    })
  }
  const removeOpenWithType = (rawExt: unknown) => {
    const ext = openWithRow(rawExt)
    if (!ext.startsWith('.')) throw new Error(`Only a row added for a file type can be removed`)
    saveOpenWith((openWith) => delete openWith.types![ext])
  }

  // The largest attachment: any whole number of bytes, 0 for no limit; the default isn't saved.
  const setAttachmentLimit = (rawBytes: unknown) => {
    if (typeof rawBytes !== 'number' || !Number.isSafeInteger(rawBytes) || rawBytes < 0) {
      throw new Error('The largest attachment must be a whole number of bytes, or 0 for no limit')
    }
    if (rawBytes === DEFAULT_ATTACHMENT_LIMIT) delete settings.attachmentLimit
    else settings.attachmentLimit = rawBytes
    saveSettings()
    broadcast({ type: 'workFolder.updated', workFolder: workFolder() })
  }

  // Show token counts: hidden isn't saved. Extensions' panels draw again, so their ≈counts come and go at once.
  const setShowTokens = (shown: unknown) => {
    if (typeof shown !== 'boolean') throw new Error('Show token counts is on or off')
    if (shown === (settings.showTokens === true)) return
    if (shown) settings.showTokens = true
    else delete settings.showTokens
    saveSettings()
    broadcast({ type: 'workFolder.updated', workFolder: workFolder() })
    deps.tokensShownChanged()
  }

  // Debug mode: off isn't saved. It applies to the next background error (debug-notice.ts).
  const setDebugMode = (on: unknown) => {
    if (typeof on !== 'boolean') throw new Error('Debug mode is on or off')
    if (on === (settings.debugMode === true)) return
    if (on) settings.debugMode = true
    else delete settings.debugMode
    saveSettings()
    broadcast({ type: 'workFolder.updated', workFolder: workFolder() })
  }

  // Spaces can see each other: on isn't saved. Applies from each chat's next session, as its tools are listed then.
  const setSpacesSeeEachOther = (on: unknown) => {
    if (typeof on !== 'boolean') throw new Error('Spaces can see each other is on or off')
    if (on === (settings.spacesSeeEachOther !== false)) return
    if (on) delete settings.spacesSeeEachOther
    else settings.spacesSeeEachOther = false
    saveSettings()
    broadcast({ type: 'workFolder.updated', workFolder: workFolder() })
  }

  // First-run setup: done stays; turning community extensions off again forgets 'on', never 'installed'.
  const noteSetup = (what: unknown) => {
    if (!SETUP_NOTES.includes(what as SetupNote)) throw new Error(`Unknown setup note "${what}"`)
    const was = settings.setup ?? {}
    const next = { ...was }
    if (what === 'done') next.done = true
    else if (what === 'installed') next.extensions = 'installed'
    else if (what === 'on' && was.extensions !== 'installed') next.extensions = 'on'
    else if (what === 'off' && was.extensions === 'on') delete next.extensions
    if (next.done === was.done && next.extensions === was.extensions) return
    if (next.done || next.extensions) settings.setup = next
    else delete settings.setup
    saveSettings()
    broadcast({ type: 'workFolder.updated', workFolder: workFolder() })
  }

  return {
    workFolder,
    noteSetup,
    setShowTokens,
    setDebugMode,
    setSpacesSeeEachOther,
    setWorkFolder,
    setEngineEnabled,
    setMemory,
    setPermissionDefault,
    setSshHostsDefault,
    setTerminal,
    setGitMode,
    dismissGitModeNotice,
    dismissMovedOut,
    setEditor,
    setOpenWith,
    chooseOpenWith,
    addOpenWithType,
    renameOpenWithType,
    removeOpenWithType,
    setAttachmentLimit,
  }
}

const SETUP_NOTES: SetupNote[] = ['done', 'on', 'off', 'installed']

export const checkSwitch = (name: unknown) => {
  if (!PERMISSION_SWITCHES.includes(name as PermissionSwitch)) throw new Error(`Unknown permission switch "${name}"`)
  return name as PermissionSwitch
}
