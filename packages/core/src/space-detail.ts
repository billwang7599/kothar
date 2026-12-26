// A space as extensions get it (host.space): its folders, the worktrees it works in, and those of its subagents.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { SpaceDetail } from '@kothar/extension-api'
import type { Settings } from './settings-type.ts'
import { gitModeOf } from './folder-modes.ts'
import { type ChatInfo, subagentName } from './shared.ts'

// Whether the space's git folder is checked out (Where agents edit: worktree), as its own pick or the setting says.
export const checkedOut = (space: ChatInfo, folder: string, gitMode: Settings['gitMode']) => gitModeOf([space], folder, gitMode) === 'worktree'

export function spaceDetailOf(space: ChatInfo, gitMode: Settings['gitMode']): SpaceDetail {
  const { id, name, workDir, folders, worktrees = {}, workerBranches = {} } = space
  const workerCheckouts = Object.entries(workerBranches).flatMap(([worker, entry]) =>
    entry.repos.map(({ folder, path, branch, into }) => {
      const counted = entry.changes?.find((c) => c.folder === folder)
      const countFrom = counted?.from
      // Its short name, also for subagents named before names were cut at a word; the rest in about.
      const { name, cut } = subagentName(entry.name)
      return {
        folder,
        path,
        branch,
        from: into,
        worker,
        name,
        ...(cut && { about: entry.name }),
        state: entry.state,
        ...(countFrom && { countFrom }),
        // Where it lands: the branch it sent for review on, and the others' branches it sits on.
        ...(counted?.head !== undefined && { head: counted.head }),
        ...(counted?.pr !== undefined && { pr: counted.pr }),
        ...(counted?.under && { under: counted.under }),
      }
    }),
  )
  return {
    id,
    name,
    ...(workDir && { workDir }),
    folders: folders.map((path) => ({ path, git: existsSync(join(path, '.git')) })),
    // A folder switched to In the folder keeps its old worktree on disk, but the space works in the folder now.
    checkouts: Object.entries(worktrees).filter(([folder]) => checkedOut(space, folder, gitMode)).map(([folder, { path, branch, from }]) => ({
      folder,
      path,
      branch,
      ...(from && { from }),
    })),
    ...(workerCheckouts.length && { workerCheckouts }),
  }
}
