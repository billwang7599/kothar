// Import projects: the folders the user's engines worked in lately, offered as new spaces, so someone coming from
// Claude Code, Codex or pi starts with the projects they already have. Each adapter reads its own history
// (Adapter.userSetup's recentFolders); this joins them, newest first, and drops what isn't a project to suggest: folders that are
// already a space (or inside one), the home folder and /, Kothar's own garage and work folder (its sessions run
// there), temporary folders, and folders that are gone. Importing is the UI sending chat.create for each one picked.
//
// macOS asks the user before an app reads a folder in Documents, Desktop, Downloads or iCloud Drive, or on another
// volume. A list of suggestions shouldn't set that prompt off, so folders there aren't looked at (gone or not, git or
// not) until the user imports them: chat.create checks the folder then.
import { existsSync, realpathSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { SetupFound } from '@kothar/extension-api'
import type { Adapter, DetectedSetup, Machine, RecentFolder, SuggestedFolder, UserSetup } from './shared.ts'
import { joinSetups } from './setup-detect.ts'
import { within } from './util.ts'

// More than a first run can sensibly pick from.
export const MAX_SUGGESTIONS = 40
const ENGINE_TIMEOUT_MS = 15_000

export type ImportProjectsDeps = {
  adapters: () => Adapter[]
  machine: Machine
  home: string
  platform?: NodeJS.Platform
  // Folders never suggested, nor anything inside them: the garage and the work folder.
  kothar: () => (string | undefined)[]
  // Every space's folders (archived ones too): already imported.
  spaceFolders: () => string[]
  // Temporary folders, never suggested (tests pass their own); by default the OS's.
  temporary?: string[]
  // What extensions that are on find in apps that aren't engines (Extension.findSetup), each a call that may fail.
  found?: () => (() => SetupFound | undefined | Promise<SetupFound | undefined>)[]
}

/** Folders macOS guards with a prompt: looking inside one from a list would ask the user, so suggestions don't. */
export const promptedFolders = (home: string, platform: NodeJS.Platform) =>
  platform === 'darwin'
    ? [...['Documents', 'Desktop', 'Downloads', 'Library/Mobile Documents'].map((dir) => join(home, dir)), '/Volumes']
    : []

const TEMP_FOLDERS = ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders']

export function openImportProjects(deps: ImportProjectsDeps) {
  const platform = deps.platform ?? process.platform

  // One engine's setup, or nothing if it has none, fails or is slow.
  const setupOf = async (adapter: Adapter): Promise<UserSetup> => {
    if (!adapter.userSetup) return {}
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<UserSetup>((resolve) => (timer = setTimeout(() => resolve({}), ENGINE_TIMEOUT_MS)))
    try {
      return await Promise.race([adapter.userSetup(deps.machine).catch(() => ({})), late])
    } finally {
      clearTimeout(timer)
    }
  }

  // What one extension found, or nothing if it fails or is slow.
  const foundOf = async (find: () => SetupFound | undefined | Promise<SetupFound | undefined>): Promise<SetupFound | undefined> => {
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), ENGINE_TIMEOUT_MS)))
    try {
      return await Promise.race([Promise.resolve().then(find).catch(() => undefined), late])
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * What Import from your setup offers: the projects, newest first, and the MCP servers, skills and instructions of the
   * engines and of the apps extensions know (each listed under the app's name).
   */
  const scan = async (): Promise<{ folders: SuggestedFolder[]; setup: DetectedSetup }> => {
    const adapters = deps.adapters()
    const [setups, found] = await Promise.all([Promise.all(adapters.map(setupOf)), Promise.all((deps.found?.() ?? []).map(foundOf))])
    const apps = found.filter((one): one is SetupFound => !!one?.source)
    const sources = [...adapters.map(({ id }) => ({ id })), ...apps.map(({ source }) => ({ id: source }))]
    const extra: UserSetup[] = apps.map((app) => ({
      mcpServers: (app.mcpServers ?? []).map((server) => ({ ...server, app: server.app ?? app.source })),
      skills: app.skills ?? [],
      commands: (app.commands ?? []).map((command) => ({ ...command, app: command.app ?? app.source })),
    }))
    const [folders, setup] = await Promise.all([
      foldersOf(sources, [...setups.map((one) => one.recentFolders ?? []), ...apps.map((app) => (app.folders ?? []).filter((f) => f.path.startsWith('/')))]),
      joinSetups(sources, [...setups, ...extra], { machine: deps.machine, home: deps.home, prompted: promptedFolders(deps.home, platform) }),
    ])
    const projectServers = [
      ...setups.flatMap((one, i) => (one.projectServers ? [{ source: adapters[i]!.name ?? adapters[i]!.id, file: one.projectServers }] : [])),
      ...apps.flatMap((app) => (app.projectServers ? [{ source: app.source, file: app.projectServers }] : [])),
    ]
    return { folders, setup: { ...setup, ...(projectServers.length && { projectServers }) } }
  }

  /** What Import projects offers, newest first. */
  const suggest = async (): Promise<SuggestedFolder[]> => (await scan()).folders

  // Each history is a source's: an engine, or an app an extension found (Extension.findSetup), by its id or name.
  const foldersOf = async (adapters: Pick<Adapter, 'id'>[], histories: RecentFolder[][]): Promise<SuggestedFolder[]> => {
    const found = new Map<string, { engines: string[]; at: string }>()
    histories.forEach((folders, i) => {
      for (const { path, at } of folders) {
        const seen = found.get(path)
        if (!seen) found.set(path, { engines: [adapters[i]!.id], at })
        else {
          if (!seen.engines.includes(adapters[i]!.id)) seen.engines.push(adapters[i]!.id)
          if (at > seen.at) seen.at = at
        }
      }
    })
    const home = deps.home
    const prompted = promptedFolders(home, platform)
    const temporary = deps.temporary ?? [tmpdir(), ...TEMP_FOLDERS]
    const never = [...(deps.kothar().filter(Boolean) as string[]), ...temporary].flatMap(withReal)
    const spaces = deps.spaceFolders().flatMap(withReal)
    const kept: SuggestedFolder[] = []
    for (const [raw, { engines, at }] of found) {
      if (raw === '/' || raw === home || prompted.includes(raw)) continue
      const guarded = prompted.some((dir) => within(raw, dir))
      const path = guarded ? raw : realOrNone(raw)
      if (!path || path === home || path === '/') continue
      if (never.some((dir) => within(path, dir)) || spaces.some((dir) => within(path, dir))) continue
      if (!guarded && !isFolder(path)) continue
      kept.push({ path, name: basename(path), engines, at, ...(!guarded && { git: existsSync(join(path, '.git')) }) })
    }
    return nested(kept)
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
      .slice(0, MAX_SUGGESTIONS)
  }

  return { suggest, scan }
}

// A folder inside another suggestion (a package in a repo the engine also worked at the top of) folds into it: its
// engines join the outer one's, and its time counts if later.
function nested(folders: SuggestedFolder[]) {
  const byDepth = [...folders].sort((a, b) => a.path.length - b.path.length)
  const kept: SuggestedFolder[] = []
  for (const folder of byDepth) {
    const outer = kept.find((k) => within(folder.path, k.path))
    if (!outer) {
      kept.push({ ...folder, engines: [...folder.engines] })
      continue
    }
    for (const engine of folder.engines) if (!outer.engines.includes(engine)) outer.engines.push(engine)
    if (folder.at > outer.at) outer.at = folder.at
  }
  return kept
}

const realOrNone = (path: string) => {
  try {
    return realpathSync(path)
  } catch {
    return undefined
  }
}

// A path as given and with its symlinks resolved (/tmp is /private/tmp on macOS).
const withReal = (path: string) => {
  const real = realOrNone(path)
  return real && real !== path ? [path, real] : [path]
}

const isFolder = (path: string) => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}
