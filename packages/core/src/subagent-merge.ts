// Merging a subagent's branches into its space's (Merge or Squash): every repo is checked first, then each is merged,
// and one that conflicts is left as it was. Nothing but the subagent's own commits goes in.
import { existsSync } from 'node:fs'
import { basename } from 'node:path'
import { openGit } from './git.ts'
import type { ChatInfo, Machine, WorkerBranch, WorkerRepo } from './shared.ts'
import { nameOf, type openSubagentChanges } from './subagent-changes.ts'
import { messageOf } from './util.ts'
import { linksIn, type openWorktreeRemoval } from './worktree-removal.ts'

export type MergeHow = 'merge' | 'squash'

// into: the branches it merged into, which for a folder edited in place is the one the folder has checked out then.
export type MergeResult = { merged: string[]; conflicts: { folder: string; files: string[] }[]; unchanged: string[]; into?: string[] }

const firstOf = (files: string[]) => files.slice(0, 3).join(', ') + (files.length > 3 ? ` and ${files.length - 3} more` : '')

export function openSubagentMerge<S extends { info: ChatInfo }>(
  deps: {
    machine: Pick<Machine, 'run'>
    /** The worker's entry, refused while it's running. */
    waiting: (space: S, workerId: string) => WorkerBranch
    save: (space: S, workerId: string, entry: WorkerBranch | undefined) => void
  } & Pick<ReturnType<typeof openSubagentChanges>, 'workOf' | 'changesOf'> &
    Pick<ReturnType<typeof openWorktreeRemoval>, 'onlyOnBranch' | 'nestedRepos' | 'removeWorktree'>,
) {
  const { machine, waiting, save, workOf, changesOf, onlyOnBranch, nestedRepos, removeWorktree } = deps
  const { run, tryRun, identity } = openGit(machine)

  // Before a merge: commits what's uncommitted in the worker's worktree to its branch. Only while the worktree is on that
  // branch, never onto one it moved to.
  const commitLeftovers = async (repo: WorkerRepo, message: string) => {
    if (!existsSync(repo.path)) return
    if ((await tryRun(repo.path, ['symbolic-ref', '--short', '-q', 'HEAD'])) !== repo.branch) return
    if (!(await run(repo.path, ['status', '--porcelain', '--untracked-files=normal']))) return
    await run(repo.path, ['add', '-A'])
    await run(repo.path, [...(await identity(repo.path)), 'commit', '-q', '--no-verify', '-m', message])
  }

  // Files a merge, rebase or cherry-pick there stopped on: committing them now would put conflict markers on its branch.
  const conflictedFiles = async ({ path }: WorkerRepo) =>
    existsSync(path) ? (await run(path, ['diff', '--name-only', '--diff-filter=U'])).split('\n').filter(Boolean) : []

  // Git repos the worker committed as only a pointer (its own `git add -A` over a clone): ones its work, from `from` on,
  // brings in that .gitmodules doesn't name.
  const committedRepos = async ({ folder, branch }: WorkerRepo, from: string) => {
    const ref = `refs/heads/${branch}`
    const links = linksIn(await run(folder, ['-c', 'core.quotePath=false', 'diff', '--raw', '--no-renames', from, ref])).filter((link) => link.isNew)
    if (!links.length) return []
    const named = (await tryRun(folder, ['config', '-z', '--blob', `${ref}:.gitmodules`, '--get-regexp', '^submodule\\..*\\.path$'])) ?? ''
    const submodules = new Set(named.split('\0').map((entry) => entry.slice(entry.indexOf('\n') + 1)))
    return links.flatMap(({ path }) => (submodules.has(path) ? [] : [path]))
  }

  // Refuses, before anything is committed or merged, a worktree whose work a merge would spoil or lose.
  const checkWork = async (entry: WorkerBranch, repo: WorkerRepo) => {
    // Its folder is gone: said below, where it would merge.
    if (!existsSync(repo.folder)) return
    const name = basename(repo.folder)
    const conflicted = await conflictedFiles(repo)
    if (conflicted.length) {
      throw new Error(
        `Subagent "${nameOf(entry)}" stopped in the middle of a conflict in ${name} (${firstOf(conflicted)}), so nothing was merged. ` +
          `Finish or undo it in its worktree, ${repo.path}, then merge, or Keep or Discard it`,
      )
    }
    const { moved, from } = await workOf(repo)
    // Sent for review: it's refused for that.
    if (moved) return
    const nested = [...new Set([...(existsSync(repo.path) ? await nestedRepos(repo.path) : []), ...(await committedRepos(repo, from))])]
    if (nested.length) {
      throw new Error(
        `Subagent "${nameOf(entry)}"'s worktree of ${name} has a git repo of its own inside (${firstOf(nested)}), so nothing was merged: a merge would ` +
          `bring in only a link to it, without its files. Commit and push a submodule's changes, or move the repo out of ${repo.path}, then merge, or Keep or Discard it`,
      )
    }
  }

  /**
   * Merges the worker's branches into the space's, each in the space's checkout of that folder, or for a folder
   * edited in place in the folder itself, on the branch it has checked out now. What the worker left uncommitted is
   * committed first; one that stopped in the middle of a conflict, or holds a git repo of its own, is refused. A repo
   * that conflicts is left as it was (the merge undone) and reported; the others merge, and their worktree and branch
   * go. In a folder edited in place the user's own uncommitted edits stay, but nothing is merged while any are staged
   * or touch a file the worker changed.
   */
  return async (space: S, workerId: string, how: MergeHow): Promise<MergeResult> => {
    const entry = waiting(space, workerId)
    // Every repo is checked before any is merged, so a refusal leaves them all as they were.
    const targets = new Map<WorkerRepo, { path: string; branch: string }>()
    for (const repo of entry.repos) await checkWork(entry, repo)
    for (const repo of entry.repos) {
      const name = basename(repo.folder)
      const target = repo.inPlace ? { path: repo.folder } : space.info.worktrees?.[repo.folder]
      if (!target || !existsSync(target.path)) {
        throw new Error(
          repo.inPlace
            ? `${repo.folder} is gone, so nothing was merged. Subagent "${nameOf(entry)}"'s branch ${repo.branch} is kept`
            : `The space's checkout of ${repo.folder} is gone. Send the space a message to check it out again, then merge`,
        )
      }
      const on = await tryRun(target.path, ['symbolic-ref', '--short', '-q', 'HEAD'])
      if (repo.inPlace && !on) {
        throw new Error(`${name} isn't on a branch, so nothing was merged. Check out a branch there, then merge`)
      }
      if (!repo.inPlace && on !== repo.into) {
        throw new Error(
          `The space's checkout of ${name} isn't on its branch ${repo.into} (it's on ${on ?? 'no branch'}), so nothing was merged`,
        )
      }
      if (repo.inPlace) {
        if (await run(target.path, ['diff', '--cached', '--name-only'])) {
          throw new Error(`${name} has staged changes, so nothing was merged. Commit or unstage them first`)
        }
      } else if (await run(target.path, ['status', '--porcelain', '--untracked-files=no'])) {
        throw new Error(`The space's checkout of ${repo.folder} (${target.path}) has uncommitted changes. Commit or stash them first`)
      }
      const work = await workOf(repo)
      if (work.moved) {
        const left = await onlyOnBranch(repo)
        if (left && !work.own.length) {
          throw new Error(
            `Subagent "${nameOf(entry)}"'s worktree in ${name} moved off its branch ${repo.branch}, which holds ${left} commit${left === 1 ? '' : 's'} found nowhere else. ` +
              'Nothing was merged. Switch the worktree back to that branch, then merge, or Keep or Discard it',
          )
        }
        throw new Error(
          `Subagent "${nameOf(entry)}" sent its work in ${name} for review on a branch of its own, so it goes in through that review, ` +
            'not a merge here. Nothing was merged. Use "Done" to remove its worktree, or Keep',
        )
      }
      await commitLeftovers(repo, `${nameOf(entry)}: work left uncommitted`)
      const own = new Set((await workOf(repo)).own)
      const incoming = (await run(target.path, ['rev-list', `HEAD..${repo.branch}`])).split('\n').filter(Boolean)
      const others = incoming.filter((commit) => !own.has(commit)).length
      if (others) {
        throw new Error(
          `Subagent "${nameOf(entry)}"'s branch in ${name} also holds ${others} commit${others === 1 ? '' : 's'} that aren't ${repo.inPlace ? `on ${on}` : 'its own'}, ` +
            `so merging it would bring those in too. Nothing was merged. ${repo.inPlace ? `Switch ${name} back to ${repo.into}, Keep it, or Discard it` : 'Keep it, or Discard it'}`,
        )
      }
      if (repo.inPlace) {
        // The user's own edits in the folder: never touched, so a merge that would write over one doesn't start.
        const lines = async (...args: string[]) => (await run(target.path, args)).split('\n').filter(Boolean)
        const theirs = new Set([...(await lines('diff', '--name-only')), ...(await lines('ls-files', '--others', '--exclude-standard'))])
        const clash = (await lines('diff', '--name-only', `HEAD...${repo.branch}`)).filter((file) => theirs.has(file))
        if (clash.length) {
          throw new Error(
            `${name} has uncommitted edits to ${firstOf(clash)}, which subagent "${nameOf(entry)}" changed too, so nothing was merged. ` +
              'Commit or stash them first. Its branch is kept',
          )
        }
      }
      targets.set(repo, { path: target.path, branch: on ?? repo.into })
    }
    const result: MergeResult = { merged: [], conflicts: [], unchanged: [], into: [] }
    const left: WorkerRepo[] = []
    for (const repo of entry.repos) {
      const target = targets.get(repo)!
      const ahead = Number(await run(target.path, ['rev-list', '--count', `HEAD..${repo.branch}`])) || 0
      if (!ahead) {
        result.unchanged.push(repo.folder)
        await removeWorktree(repo, 'everything')
        continue
      }
      const ids = await identity(target.path)
      try {
        if (how === 'squash') {
          await run(target.path, [...ids, 'merge', '--squash', repo.branch])
          await run(target.path, [...ids, 'commit', '-q', '--no-verify', '-m', nameOf(entry)])
        } else {
          await run(target.path, [...ids, 'merge', '--no-ff', '--no-edit', '-m', `Merge subagent "${nameOf(entry)}"`, repo.branch])
        }
        result.merged.push(repo.folder)
        result.into!.push(target.branch)
        await removeWorktree(repo, 'everything')
      } catch (error) {
        const files = ((await tryRun(target.path, ['diff', '--name-only', '--diff-filter=U'])) ?? '').split('\n').filter(Boolean)
        await tryRun(target.path, how === 'squash' ? ['reset', '--merge'] : ['merge', '--abort'])
        result.conflicts.push({ folder: repo.folder, files: files.length ? files : [messageOf(error)] })
        left.push(repo)
      }
    }
    if (left.length) {
      const changes = await changesOf({ ...entry, repos: left }).catch(() => entry.changes)
      save(space, workerId, { ...entry, state: 'review', repos: left, ...(changes && { changes }) })
    } else save(space, workerId, undefined)
    return result
  }
}
