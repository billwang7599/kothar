// Older installs move to In the folder (Settings → General → Where agents edit), once: a garage from before the setting
// was pinned to On a separate branch (settings-file.ts), and a space's panel then showed a stale copy of the repo while the
// user worked in the real one. Nothing is stranded or deleted: a space whose old checkout of a folder still holds work
// (edits not committed, commits not in the folder's branch, or a subagent's copy waiting to merge into it) keeps
// working on that copy, as a pick for that folder, until the user switches it. Its worktree and branch stay on disk
// either way. Picks the user set stay as they were. The user is told once (settings.gitModeNotice), until dismissed.
import { existsSync } from 'node:fs'
import { READING_GIT } from './git.ts'
import type { Settings } from './settings-type.ts'
import type { ChatInfo, Machine } from './shared.ts'

// 1: older installs moved to In the folder.
export const GIT_MODE_VERSION = 1
const GIT_TIMEOUT_MS = 30_000

type Space = { info: ChatInfo }

export type GitModeMigrationDeps<S extends Space> = {
  settings: Settings
  save: () => void
  /** The top-level spaces, extensions' chats excluded. */
  spaces: S[]
  updateChat: (space: S, change: Partial<ChatInfo>) => void
  machine: Pick<Machine, 'run'>
  /** The window's work folder settings changed (the notice's count). */
  changed: () => void
}

/**
 * Moves an older install to In the folder, once. At once, every space with a checkout of a folder it hadn't picked for
 * is held on that checkout, so no turn moves before it's looked at; the returned promise then lets each one whose
 * checkout holds nothing of its own go to the folder, and counts the spaces left on theirs. Undefined when there's
 * nothing to look at.
 */
export function migrateToInPlace<S extends Space>(deps: GitModeMigrationDeps<S>): Promise<void> | undefined {
  const { settings, save, spaces, updateChat, machine, changed } = deps
  // No gitMode: no settings.json was there (openSettings), so there's no install to move.
  if ((settings.gitModeVersion ?? 0) >= GIT_MODE_VERSION || settings.gitMode === undefined) return undefined
  settings.gitModeVersion = GIT_MODE_VERSION
  if (settings.gitMode !== 'worktree') {
    save()
    return undefined
  }
  const held = spaces.flatMap((space) => {
    const folders = Object.keys(space.info.worktrees ?? {}).filter((folder) => space.info.gitModes?.[folder] === undefined)
    return folders.length ? [{ space, folders }] : []
  })
  for (const { space, folders } of held) {
    updateChat(space, { gitModes: { ...space.info.gitModes, ...Object.fromEntries(folders.map((f) => [f, 'worktree' as const])) } })
  }
  settings.gitMode = 'folder'
  settings.gitModeNotice = { kept: held.length }
  save()
  if (!held.length) return undefined

  const git = async (cwd: string, ...args: string[]) => {
    const { code, stdout } = await machine.run('git', ['-C', cwd, ...args], { cwd, timeoutMs: GIT_TIMEOUT_MS, env: READING_GIT })
    if (code !== 0) throw new Error(`git ${args[0]} failed`)
    return stdout.trim()
  }
  // Whether the space's old checkout of folder holds anything the folder doesn't. Anything git can't answer counts as
  // work, so it stays.
  const holdsWork = async (space: S, folder: string) => {
    const tree = space.info.worktrees?.[folder]
    if (!tree || !existsSync(folder)) return true
    const waiting = Object.values(space.info.workerBranches ?? {}).some((entry) => entry.repos.some((r) => r.folder === folder && !r.inPlace))
    if (waiting) return true
    try {
      if (existsSync(tree.path) && (await git(tree.path, 'status', '--porcelain'))) return true
      const branch = await git(folder, 'for-each-ref', '--format=%(refname)', `refs/heads/${tree.branch}`)
      return !!branch && Number(await git(folder, 'rev-list', '--count', `HEAD..${branch}`)) > 0
    } catch {
      return true
    }
  }

  return (async () => {
    let kept = 0
    for (const { space, folders } of held) {
      const free: string[] = []
      for (const folder of folders) if (!(await holdsWork(space, folder))) free.push(folder)
      // Only the picks made here, and only while the user hasn't changed them since.
      const gitModes = { ...space.info.gitModes }
      for (const folder of free) if (gitModes[folder] === 'worktree') delete gitModes[folder]
      if (free.length) updateChat(space, { gitModes: Object.keys(gitModes).length ? gitModes : undefined })
      if (Object.keys(gitModes).some((folder) => folders.includes(folder))) kept++
    }
    if (settings.gitModeNotice) settings.gitModeNotice = { kept }
    save()
    changed()
  })()
}
