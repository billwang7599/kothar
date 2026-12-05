// How agents may write in a chat's attached folders: each that isn't a git repo has a mode the user picks in the
// space's folders panel, and each git folder is edited in place or checked out (checkouts.ts), as its Where agents edit says. Plain functions of plain data, so the sandbox,
// the permission answers and the instructions all read the same folders the same way.
import { homedir } from 'node:os'
import { realPath } from './machine.ts'
import { secretPathsOf } from './read-only.ts'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  DEFAULT_FOLDER_MODE,
  EARLIER_GIT_MODE,
  FOLDER_MODES,
  GIT_MODES,
  type ChatInfo,
  type ContextItem,
  type FolderMode,
  type GitMode,
} from './shared.ts'
import { within } from './util.ts'

export const MODE_SETTING = "its mode in the space's folders panel (the folder button at the top of the chat)"

/**
 * A folder of a turn as its session sees it: a mode, or a git folder's checkout. where: the checkout's or copy's path.
 * repo: a git folder edited in place (mode 'edit', or 'readOnly' when blocked).
 */
export type FolderPlace = { path: string; mode: FolderMode | 'checkout'; where?: string; blocked?: string; unborn?: true; repo?: true }

/** A folder's mode for a chat, from its chain nearest first: its own pick, else the nearest chat above's. */
export const modeOf = (nearestFirst: Pick<ChatInfo, 'folderModes'>[], path: string): FolderMode =>
  nearestFirst.find((info) => info.folderModes?.[path] !== undefined)?.folderModes?.[path] ?? DEFAULT_FOLDER_MODE

/** Where agents edit a git folder for a chat, from its chain nearest first, else the setting (else worktrees). */
export const gitModeOf = (nearestFirst: Pick<ChatInfo, 'gitModes'>[], path: string, setting: GitMode | undefined): GitMode =>
  nearestFirst.find((info) => info.gitModes?.[path] !== undefined)?.gitModes?.[path] ?? setting ?? EARLIER_GIT_MODE

export const checkGitMode = (mode: unknown): GitMode => {
  if (!GIT_MODES.includes(mode as GitMode)) throw new Error(`Unknown place to edit git folders "${mode}"`)
  return mode as GitMode
}

/** A path with the home folder written as ~. */
const tilde = (path: string, home: string) => (within(path, home) ? `~${path.slice(home.replace(/\/+$/, '').length)}` : path)

/**
 * Why agents may never write in this folder whatever its mode, or undefined: it is the garage, sits in it or holds it.
 * Reads after "Read only: ", such as "inside Kothar's main folder (~/Library/Application Support/Kothar)".
 */
export const blockedWhy = (folder: string, garage: string, home = homedir()) => {
  const real = realPath(folder)
  const kothar = realPath(garage)
  const data = `Kothar's main folder (${tilde(garage, home)})`
  if (real === kothar) return `it's ${data}`
  if (within(real, kothar)) return `inside ${data}`
  return within(kothar, real) ? `holds ${data}` : undefined
}

export const checkMode = (mode: unknown): FolderMode => {
  if (!FOLDER_MODES.includes(mode as FolderMode)) throw new Error(`Unknown folder mode "${mode}"`)
  return mode as FolderMode
}

/**
 * The turn's folders that aren't checked out, from its context items that are on: those that aren't git repos with
 * their modes, and git folders edited in place. A blocked folder is read only.
 */
export const placesOf = (items: ContextItem[]): FolderPlace[] =>
  items.flatMap(({ section, enabled, git, missing, path, mode = DEFAULT_FOLDER_MODE, blocked, unborn, gitMode }) =>
    section !== 'folders' || !enabled || git || missing
      ? []
      : [
          {
            path,
            mode: blocked ? 'readOnly' : gitMode ? 'edit' : mode,
            ...(blocked && { blocked }),
            ...(unborn && { unborn }),
            ...(gitMode && { repo: true as const }),
          },
        ],
  )

export const editableOf = (places: FolderPlace[]) => places.filter((p) => p.mode === 'edit').map((p) => p.path)

// What agents may write in a git folder's repository to commit in place: as a checkout may (checkouts.ts). Its hooks
// and config stay read only, since git runs them later outside the sandbox.
const REPO_WRITABLE = ['objects', 'refs', 'logs', 'worktrees', 'packed-refs*', 'FETCH_HEAD']
const REPO_READ_ONLY = ['hooks', 'config']

/**
 * A git folder's own git dir and the repository's common one, read from the files (as hasNoCommits does), so the
 * sandbox can be planned without running git. A linked worktree's both lie outside the folder.
 */
export const gitDirsOf = (folder: string) => {
  try {
    const dotGit = join(folder, '.git')
    const own = statSync(dotGit).isDirectory()
      ? dotGit
      : resolve(folder, readFileSync(dotGit, 'utf8').match(/^gitdir: (.+)$/m)?.[1]?.trim() ?? '')
    const commonFile = join(own, 'commondir')
    const common = existsSync(commonFile) ? resolve(own, readFileSync(commonFile, 'utf8').trim()) : own
    return { own, common }
  } catch {
    return undefined
  }
}

/**
 * What a sandbox adds for the folders edited in place: they're writable, but logins and keys inside stay read only.
 * A git folder's repository lets it commit, even when that lies outside it, and keeps its hooks and config read only.
 */
export const placeAccess = (places: FolderPlace[], home: string, garage: string) => {
  const folders = editableOf(places)
  const repos = places.flatMap((place) => (place.repo && place.mode === 'edit' ? [gitDirsOf(place.path)] : []))
  const outside = (dir: string) => !folders.some((folder) => within(realPath(dir), realPath(folder)))
  const writable = [
    ...folders,
    ...repos.flatMap((dirs) =>
      !dirs ? [] : [...(outside(dirs.own) ? [dirs.own] : []), ...(outside(dirs.common) ? REPO_WRITABLE.map((p) => join(dirs.common, p)) : [])],
    ),
  ]
  const secrets = secretPathsOf(home, garage).filter((secret) => folders.some((folder) => within(realPath(secret), realPath(folder))))
  const repoReadOnly = repos.flatMap((dirs) => (dirs ? REPO_READ_ONLY.map((p) => join(dirs.common, p)) : []))
  return { writable, readOnly: [...secrets, ...repoReadOnly] }
}

/** The attached folder an absolute real path lies in, if any. */
export const placeOf = (target: string, places: FolderPlace[]) =>
  places.find((place) => within(target, realPath(place.path)))

const MODE_LINES: Record<Exclude<FolderMode, 'copy'>, string> = {
  edit: 'Edit in place. Write in it directly.',
  readOnly: 'Read only.',
}

/** The instructions' list of folders and where to write for each; empty without any. */
export const folderLines = (places: FolderPlace[]) =>
  places.map(({ path, mode, where, blocked }) =>
    mode === 'checkout'
      ? `- ${path}: checked out at ${where}. Write in the checkout.`
      : mode === 'copy'
        ? `- ${path}: Work on a copy. Write only in your copy at ${where}; the user copies your changes back.`
        : `- ${path}: ${blocked ? `Read only: ${blocked}.` : MODE_LINES[mode]}`,
  )

/** Why an edit at target (an absolute real path) is refused, naming the setting that would allow it. */
export const refusedEditWhy = (target: string, workDir: string, places: FolderPlace[], advice: string) => {
  const editable = editableOf(places).length > 0
  const allowed = `Kothar lets this chat edit only inside ${workDir}${editable ? ' and the folders set to Edit in place' : ''}.`
  const place = placeOf(target, places)
  if (!place) return `${allowed} ${advice}`
  if (place.mode === 'checkout') return `${allowed} ${place.path} is a git folder: edit its checkout at ${place.where} instead.`
  if (place.mode === 'copy') return `${allowed} ${place.path} is set to Work on a copy: edit your copy at ${place.where} instead.`
  if (place.blocked) return `${allowed} ${place.path} is read only: ${place.blocked}.`
  return `${allowed} ${place.path} is set to Read only. Work in the work folder, or ask the user to set the folder to Edit in place (${MODE_SETTING}).`
}
