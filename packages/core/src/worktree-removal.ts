// Removing the worktrees Kothar made, a space's or a subagent's, and their branches: the one place that decides whether
// one may go, and the one that removes it. The rule: nothing that's the only copy of someone's work goes, unless the
// caller says everything may (the user chose Discard, or Merge has put the work elsewhere).
//
// - A worktree holds the only copy of what's uncommitted in it, and of commits it has checked out on no branch.
// - A branch holds the only copy of commits no other branch and no remote has.
// - What git can't say counts as the only copy, so nothing goes on a guess.
//
// Files git ignores (build output, node_modules, but also a .env) are not counted: a worktree that differs only in those
// goes with them. Counting them would keep nearly every worktree, since installing packages alone makes some.
import { existsSync, rmSync } from 'node:fs'
import { freeName } from './checkouts.ts'
import { openGit } from './git.ts'
import type { Machine } from './shared.ts'
import { messageOf } from './util.ts'

/** A worktree Kothar made of folder, and the branch it made for it. base: the commit it was made from, never its own work. */
export type KotharWorktree = { folder: string; path: string; branch: string; base?: string }

/**
 * What a removal may take. worktree: only the worktree, if nothing is lost with it; its branch stays. unless-lost: the
 * branch too, if nothing is lost with that either. everything: both, whatever they hold.
 */
export type Taking = 'worktree' | 'unless-lost' | 'everything'

/** What a removal left, and why. The worktree staying keeps its branch too. */
export type Kept = { what: 'worktree' | 'branch'; why: string }

/** A worktree left where it is, because what it holds couldn't be saved. */
export type LeftBehind = { path: string; why: string }

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
// Nothing set up in the repo may stop a rescue: no hooks, no signing.
const RESCUE_OPTIONS = ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false']

/** The git repos `git diff --raw` lists as changed (mode 160000, as a submodule's), and whether each is new. */
export const linksIn = (raw: string) =>
  raw.split('\n').flatMap((line) => {
    const [, was, path] = line.match(/^:(\d+) 160000 .*\t(.+)$/) ?? []
    return path ? [{ path, isNew: was !== '160000' }] : []
  })

export function openWorktreeRemoval({ machine }: { machine: Pick<Machine, 'run'> }) {
  const { run, tryRun, identity } = openGit(machine)

  // How many commits up to tip no branch (other than `except`) and no remote holds. Throws when git can't say.
  const foundNowhereElse = async (at: string, tip: string, base?: string, except?: string) => {
    const known = base && (await tryRun(at, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`])) ? [`^${base}`] : []
    const elsewhere = ['--not', ...(except ? [`--exclude=${except}`] : []), '--branches', '--remotes']
    const count = await run(at, ['rev-list', '--count', tip, ...known, ...elsewhere])
    if (!/^\d+$/.test(count)) throw new Error(`git couldn't count the commits on ${tip}`)
    return Number(count)
  }

  /** How many commits only the worktree's own branch holds: 0 once it's gone. Throws when git can't say. */
  const onlyOnBranch = async ({ folder, branch, base }: KotharWorktree) => {
    const ref = `refs/heads/${branch}`
    if ((await run(folder, ['for-each-ref', '--format=%(refname)', ref])) !== ref) return 0
    return foundNowhereElse(folder, ref, base, branch)
  }

  // What only the worktree itself holds, and the branch it has checked out (undefined: detached). Throws when git can't say.
  const onlyInWorktree = async ({ path, base }: KotharWorktree) => {
    // Without its .git, git would answer for a repo around it.
    if (await run(path, ['rev-parse', '--show-prefix'])) throw new Error("it isn't a git worktree any more")
    // Untracked files too, whatever the repo's status.showUntrackedFiles says.
    const uncommitted = (await run(path, ['status', '--porcelain', '--untracked-files=normal'])).split('\n').filter(Boolean).length
    const head = await tryRun(path, ['symbolic-ref', '--short', '-q', 'HEAD'])
    const loose = head === undefined ? await foundNowhereElse(path, 'HEAD', base) : 0
    return { uncommitted, loose, head }
  }

  // Why the worktree can't go: undefined when nothing is lost with it.
  const whyKeepWorktree = async (tree: KotharWorktree) => {
    try {
      const { uncommitted, loose } = await onlyInWorktree(tree)
      if (uncommitted) return `it has ${plural(uncommitted, 'change')} not committed`
      return loose ? `it has ${plural(loose, 'commit')} on no branch` : undefined
    } catch (error) {
      return messageOf(error)
    }
  }

  // Branches are decided on and deleted one at a time, so two that hold the same commits don't each go because of the other.
  let branches: Promise<unknown> = Promise.resolve()
  const removeBranch = (tree: KotharWorktree, taking: Taking): Promise<Kept | undefined> => {
    const removal = branches.then(async (): Promise<Kept | undefined> => {
      if (taking !== 'everything') {
        const only = await onlyOnBranch(tree).catch(messageOf)
        if (only !== 0) return { what: 'branch', why: typeof only === 'number' ? `${plural(only, 'commit')} on it found nowhere else` : only }
      }
      await tryRun(tree.folder, ['branch', '-D', tree.branch])
      return undefined
    })
    branches = removal.catch(() => undefined)
    return removal
  }

  /** Removes a worktree, and its branch, as far as `taking` allows. Returns what stayed; undefined when nothing did. */
  const removeWorktree = async (tree: KotharWorktree, taking: Taking): Promise<Kept | undefined> => {
    if (taking !== 'everything' && existsSync(tree.path)) {
      const why = await whyKeepWorktree(tree)
      if (why) return { what: 'worktree', why }
    }
    await tryRun(tree.folder, ['worktree', 'remove', '--force', tree.path])
    if (existsSync(tree.path)) rmSync(tree.path, { recursive: true, force: true })
    await tryRun(tree.folder, ['worktree', 'prune'])
    return taking === 'worktree' ? undefined : removeBranch(tree, taking)
  }

  // Puts the worktree on a new branch of Kothar's own where it stands, whatever git was in the middle of there. Returns
  // the branch, and how to put everything back while nothing is committed on it.
  const ontoRescueBranch = async ({ path, branch }: KotharWorktree, head: string | undefined) => {
    const taken = (await run(path, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/'])).split('\n')
    const rescue = freeName(`${branch}-leftovers`, (name) => taken.includes(name))
    // No commit yet: it had switched to a branch with nothing on it, and the first commit makes the branch.
    const at = await tryRun(path, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
    if (at) await run(path, ['branch', '--no-track', rescue, at])
    await run(path, ['symbolic-ref', 'HEAD', `refs/heads/${rescue}`])
    const undo = async () => {
      if (head !== undefined) await tryRun(path, ['symbolic-ref', 'HEAD', `refs/heads/${head}`])
      else if (at) await tryRun(path, ['update-ref', '--no-deref', 'HEAD', at])
      // Only while it's still where it was made.
      if (at) await tryRun(path, ['update-ref', '-d', `refs/heads/${rescue}`, at])
    }
    return { rescue, undo }
  }

  /**
   * The git repos inside the worktree that a commit of everything there would take in only as a pointer, without what's
   * in them: new ones, and submodules with changes of their own. Reads only; nothing is staged.
   */
  const nestedRepos = async (path: string) => {
    const diff = ['-c', 'core.quotePath=false', 'diff', '--raw', '--no-renames', '--ignore-submodules=none']
    const changed = linksIn(`${await run(path, [...diff, '--cached'])}\n${await run(path, diff)}`)
    // git lists what's in an untracked folder file by file, but a repo as the folder alone.
    const untracked = (await run(path, ['-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard'])).split('\n')
    return [...new Set([...changed.map((link) => link.path), ...untracked.flatMap((file) => (file.endsWith('/') ? [file.slice(0, -1)] : []))])]
  }

  const commitEverything = async (path: string, message: string) => {
    const nested = await nestedRepos(path)
    if (nested.length) throw new Error(`it has a git repo of its own inside (${nested.join(', ')})`)
    await run(path, ['add', '-A'])
    await run(path, [...RESCUE_OPTIONS, ...(await identity(path)), 'commit', '-q', '--no-verify', '-m', message])
  }

  /**
   * Saves what only the worktree holds on a branch of Kothar's own: the one made for it, or a new one when it has
   * another checked out or none, so nothing goes onto a branch the agent sent for review. When that fails, the worktree
   * is on the branch or commit it was on, with its files as they were.
   */
  const rescueLeftovers = async (
    tree: KotharWorktree,
    message: string,
  ): Promise<{ state: 'clean' } | { state: 'saved'; branch: string } | { state: 'failed'; why: string }> => {
    let undo: (() => Promise<void>) | undefined
    try {
      const { uncommitted, loose, head } = await onlyInWorktree(tree)
      if (!uncommitted && !loose) return { state: 'clean' }
      let { branch } = tree
      if (head !== branch) ({ rescue: branch, undo } = await ontoRescueBranch(tree, head))
      if (uncommitted) await commitEverything(tree.path, message)
      return { state: 'saved', branch }
    } catch (error) {
      await undo?.()
      return { state: 'failed', why: messageOf(error) }
    }
  }

  /**
   * For a space being deleted: saves what only the worktree holds, then removes it as far as `taking` allows. Never
   * throws: a worktree that couldn't be saved or removed stays, and is returned.
   */
  const saveAndRemove = async (tree: KotharWorktree, message: string, taking: Exclude<Taking, 'everything'>): Promise<LeftBehind | undefined> => {
    try {
      const rescued = existsSync(tree.path) ? await rescueLeftovers(tree, message) : undefined
      if (rescued?.state === 'failed') return { path: tree.path, why: rescued.why }
      const kept = await removeWorktree(tree, taking)
      return kept?.what === 'worktree' ? { path: tree.path, why: kept.why } : undefined
    } catch (error) {
      return { path: tree.path, why: messageOf(error) }
    }
  }

  return { onlyOnBranch, nestedRepos, removeWorktree, saveAndRemove }
}

/** What a deleted space left on disk, for the user: where, and why. */
export const leftBehindText = (name: string, left: LeftBehind[]) =>
  [`Deleted “${name}”, but some of its work couldn't be saved, so it was left where it is:`, ...left.map(({ path, why }) => `${path} (${why})`)].join('\n')
