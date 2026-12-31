// Git checkouts of a space's folders in its work folder (design rule 10: worktrees are made in code), what a sandboxed
// chat may write to use them, and saving and removing them with a deleted space (worktree-removal.ts). Removing merged work while the space lives is
// the Git extension's (src/cleanup.ts in billwang7599/kothar-git). The core passes in the machine and how to save a space's
// worktrees; nothing here keeps chats.
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { openGit } from './git.ts'
import { FIRST_SPACE_ID, type ChatInfo, type Machine, type Worktree } from './shared.ts'
import { within, messageOf } from './util.ts'
import { openWorktreeRemoval, type LeftBehind } from './worktree-removal.ts'

const BRANCH_SLUG_MAX_CHARS = 40
// Enough of a repo's .git to commit, fetch and rebase in a worktree; hooks and config stay read-only.
const GIT_WRITABLE = ['objects', 'refs', 'logs', 'worktrees', 'packed-refs*', 'FETCH_HEAD']
// Moving a branch checked out in another worktree would show there as staged changes.
const PROTECT_CHECKED_OUT_BRANCHES = true

// own: a worker's own worktree (worker-checkouts.ts), not the space's.
export type Checkout = { folder: string; worktree: Worktree; writable: string[]; readOnly: string[]; own?: boolean }
export type GitAccess = { writable: string[]; readOnly: string[] }

/** What the checkouts need of a space: its saved info. */
type Space = { info: ChatInfo }

export function openCheckouts<S extends Space>(deps: {
  machine: Pick<Machine, 'run'>
  /** Saves a space's worktrees in its chat.json. */
  saveWorktrees: (space: S, worktrees: Record<string, Worktree>) => void
}) {
  const { machine, saveWorktrees } = deps

  const { run } = openGit(machine)
  const git = (folder: string, ...args: string[]) => run(folder, args)
  const { saveAndRemove } = openWorktreeRemoval({ machine })

  const makeWorktree = async (space: S, folder: string, workDir: string): Promise<Worktree> => {
    const saved = space.info.worktrees?.[folder]
    const branches = (await git(folder, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/')).split('\n')
    let worktree: Worktree
    if (saved && branches.includes(saved.branch)) {
      await git(folder, 'worktree', 'prune')
      await git(folder, 'worktree', 'add', saved.path, saved.branch)
      worktree = saved
    } else {
      const slug = space.info.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, BRANCH_SLUG_MAX_CHARS)
      const branch = freeName(`kothar/${slug.replace(/^-|-$/g, '') || 'space'}`, (b) => branches.includes(b))
      const taken = Object.values(space.info.worktrees ?? {}).map((w) => w.path)
      const path = freeName(join(workDir, basename(folder)), (p) => taken.includes(p) || existsSync(p))
      const from = await git(folder, 'rev-parse', '--abbrev-ref', 'HEAD').catch(() => '')
      await git(folder, 'worktree', 'add', '--no-track', '-b', branch, path, 'HEAD')
      worktree = { path, branch, ...(from && from !== 'HEAD' && { from }) }
    }
    saveWorktrees(space, { ...space.info.worktrees, [folder]: worktree })
    return worktree
  }

  const making = new Map<string, Promise<Worktree>>()
  const worktreeOf = (space: S, folder: string, workDir: string) => {
    const saved = space.info.worktrees?.[folder]
    if (saved && existsSync(saved.path)) return saved
    const key = `${space.info.id}\n${folder}`
    const made = making.get(key) ?? makeWorktree(space, folder, workDir).finally(() => making.delete(key))
    making.set(key, made)
    return made
  }

  // What a sandboxed chat may write in a git folder's repository to use its checkout, and the branches checked out
  // elsewhere that it may not move.
  const gitAccess = async (folder: string, workDir: string): Promise<GitAccess> => {
    const gitDir = await git(folder, 'rev-parse', '--path-format=absolute', '--git-common-dir')
    const listed = PROTECT_CHECKED_OUT_BRANCHES ? await git(folder, 'worktree', 'list', '--porcelain') : ''
    const readOnly = listed.split('\n\n').flatMap((entry) => {
      const path = entry.match(/^worktree (.+)$/m)?.[1]
      const ref = entry.match(/^branch (.+)$/m)?.[1]
      return path && ref && !within(path, workDir) ? [join(gitDir, ref), `${join(gitDir, ref)}.lock`] : []
    })
    return { writable: GIT_WRITABLE.map((path) => join(gitDir, path)), readOnly }
  }

  const checkoutOf = async (space: S, folder: string, workDir: string, sandboxed: boolean): Promise<Checkout> => {
    try {
      const worktree = await worktreeOf(space, folder, workDir)
      if (!sandboxed) return { folder, worktree, writable: [], readOnly: [] }
      return { folder, worktree, ...(await gitAccess(folder, workDir)) }
    } catch (error) {
      throw new Error(`Couldn't check out ${folder} in the work folder: ${messageOf(error)}`)
    }
  }

  /**
   * The space is being deleted: its own worktrees go, what's uncommitted in them committed to its branches first, then
   * its work folder. A worktree that can't be saved stays, and is returned; the folder stays with it, or when keepFolder
   * says something else in it has to. A folder edited in place is the user's own checkout and is never touched.
   */
  const removeWorkDir = async (space: S, keepFolder = false): Promise<LeftBehind[]> => {
    const workDir = ownWorkDirOf(space)
    if (!workDir) return []
    const left: LeftBehind[] = []
    for (const [folder, { path, branch }] of Object.entries(space.info.worktrees ?? {})) {
      if (!within(path, workDir)) continue
      const kept = await saveAndRemove({ folder, path, branch }, `${space.info.name}: work left uncommitted`, 'worktree')
      if (kept) left.push(kept)
    }
    if (!left.length && !keepFolder) rmSync(workDir, { recursive: true, force: true })
    return left
  }

  return { checkoutOf, gitAccess, removeWorkDir }
}

/**
 * Whether the folder is a git repo with no commits yet (a fresh `git init`: HEAD names a branch that doesn't exist).
 * There's nothing to check out, and a worktree off it would be empty and hide the user's files, so such a folder is
 * used as a plain folder, with its mode, until its first commit. Read from the files, not git: the context items ask
 * on every draw, and the Machine is this computer for now (as the `.git` check beside it assumes). Anything it can't
 * read, such as a reftable repo or a broken `.git`, counts as having commits, so git itself says what's wrong.
 */
export const hasNoCommits = (folder: string) => {
  try {
    const dotGit = join(folder, '.git')
    const gitDir = statSync(dotGit).isDirectory()
      ? dotGit
      : resolve(folder, readFileSync(dotGit, 'utf8').match(/^gitdir: (.+)$/m)?.[1]?.trim() ?? '')
    const commonFile = join(gitDir, 'commondir')
    const common = existsSync(commonFile) ? resolve(gitDir, readFileSync(commonFile, 'utf8').trim()) : gitDir
    const ref = readFileSync(join(gitDir, 'HEAD'), 'utf8').match(/^ref: (refs\/heads\/\S+)\s*$/)?.[1]
    // Detached (a commit), unreadable, or reftable's placeholder: let git decide.
    if (!ref || ref === 'refs/heads/.invalid' || existsSync(join(common, 'reftable'))) return false
    if (existsSync(join(common, ref))) return false
    const packed = join(common, 'packed-refs')
    return !(existsSync(packed) && readFileSync(packed, 'utf8').split('\n').some((line) => line.endsWith(` ${ref}`)))
  } catch {
    return false
  }
}

// The first space (General) works in <work folder>/home on an install that had it as the Home chat.
export const FIRST_SPACE_FOLDER = 'home'
/** The work folder's own scratch, for one-shot calls and extensions' own chats: no space's, so none takes it with it. */
export const SCRATCH_FOLDER = 'scratch'

/** Only a folder Kothar made for this space and no other chat worked in, whatever chat.json says. */
export const ownWorkDirOf = ({ info }: Space) => {
  if (!info.workDir || info.workDirShared) return undefined
  const name = basename(info.workDir)
  return name === info.id || (info.id === FIRST_SPACE_ID && name === FIRST_SPACE_FOLDER) ? info.workDir : undefined
}

/** `base`, or `base-2`, `base-3`… if it's taken. */
export const freeName = (base: string, taken: (name: string) => boolean) => {
  let name = base
  for (let n = 2; taken(name); n++) name = `${base}-${n}`
  return name
}

