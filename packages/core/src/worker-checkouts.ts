// Workers' own checkouts: a worker in a space with git folders works on a branch of its own, in a worktree of its own
// in the space's work folder (<work>/<space>/workers/<worker id>/<repo>), so workers running side by side never edit
// the same files. Each is made in code from the space checkout's current commit, before the worker's first session
// (design rule 10), and the space's optional setup script runs in it then, again before each turn until it succeeds.
//
// A worker is removed once it reports, so what its branch holds is kept on the space, not the worker: chat.json's
// `workerBranches`, by worker id. While the worker runs the entry is `working`; once it's gone, or a restart cut it off,
// an entry with changes waits for review (`review`, or `kept` once the user says to leave it), and one without any is
// removed with its worktree and branch. One cut off and carried on is `working` again.
//
// Review is Merge (or Squash) into the space's branch, Discard, or Keep. A worker may instead move its worktree onto a
// branch of its own that it sends for review (a pull request on top of others): its work goes in through that review,
// so Merge and Squash refuse and Done removes its copy, keeping that branch; one that's pushed with nothing left
// uncommitted lets its copy go by itself, unless commits it left on its first branch are found nowhere else. Merge
// brings in nothing but the worker's own commits, and only into the space's checkout on its own branch. Nothing here
// deletes work nobody saw (worktree-removal.ts has the rule and does the removing): Merge commits what's uncommitted
// first (and refuses a worktree in the middle of a conflict, or with a git repo of its own inside), Discard is only
// ever asked for and never deletes a branch the worker sent, Done refuses while anything is uncommitted or unpushed,
// and deleting the space saves what's left in each worktree on a branch first.
//
// This module makes the worktrees and settles, discards and removes them. What a worker changed is counted in
// subagent-changes.ts, merging is subagent-merge.ts, and the words for both are subagent-review-text.ts.
import { existsSync, mkdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { subagentName, type ChatInfo, type Machine, type WorkerBranch, type WorkerRepo, type WorkerRepoChanges, type Worktree } from './shared.ts'
import { freeName } from './checkouts.ts'
import { openGit } from './git.ts'
import { hasChanges, nameOf, openSubagentChanges, SUBAGENT_BRANCH_PREFIX, type PullRequestOf } from './subagent-changes.ts'
import { openSubagentMerge, type MergeHow, type MergeResult } from './subagent-merge.ts'
import { messageOf } from './util.ts'
import { openWorktreeRemoval, type Kept, type LeftBehind } from './worktree-removal.ts'

const SETUP_TIMEOUT_MS = 15 * 60_000
// How much of a setup script's output its note keeps: the end, where errors are.
const SETUP_OUTPUT_MAX_CHARS = 4000
export const WORKERS_DIR = 'workers'
const SLUG_MAX_CHARS = 30

// done: a worker that sent its work for review on a branch of its own is finished with: its copy goes, its branch stays.
export type ReviewAction = MergeHow | 'discard' | 'keep' | 'done'
const REVIEW_ACTIONS = ['merge', 'squash', 'discard', 'keep', 'done'] as const satisfies readonly ReviewAction[]
export const isReviewAction = (value: unknown): value is ReviewAction => REVIEW_ACTIONS.includes(value as ReviewAction)

/** What the worker checkouts need of a space: its saved info, kept with updateSpace. */
type Space = { info: ChatInfo }
type Worker = { info: Pick<ChatInfo, 'id' | 'name'> }

const slugOf = (text: string, fallback: string) =>
  text.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, SLUG_MAX_CHARS).replace(/^-|-$/g, '') || fallback

export function openWorkerCheckouts<S extends Space>(deps: {
  machine: Pick<Machine, 'run'>
  now: () => Date
  /** Saves the space's workerBranches in its chat.json (and tells the window). */
  saveBranches: (space: S, branches: Record<string, WorkerBranch> | undefined) => void
  /** Optional (gh): a moved worker's count is then its pull request's. Without it, everything is counted offline. */
  pullRequestOf?: PullRequestOf
}) {
  const { machine, now, saveBranches, pullRequestOf } = deps

  const { run } = openGit(machine)
  const { onlyOnBranch, nestedRepos, removeWorktree, saveAndRemove } = openWorktreeRemoval({ machine })
  const { workOf, changesOfRepo, changesOf } = openSubagentChanges({ machine, onlyOnBranch, pullRequestOf })

  const branchesOf = (space: S) => space.info.workerBranches ?? {}
  const save = (space: S, id: string, entry: WorkerBranch | undefined) => {
    const { [id]: _, ...rest } = branchesOf(space)
    const next = entry ? { ...rest, [id]: entry } : rest
    saveBranches(space, Object.keys(next).length ? next : undefined)
  }

  /** The worker's entry, for deciding on its changes. Refused while it's running. */
  const waiting = (space: S, workerId: string) => {
    const entry = branchesOf(space)[workerId]
    if (!entry) throw new Error('That subagent has no changes waiting')
    if (entry.state === 'working') throw new Error('That subagent is still running. Stop it first, or wait for its report')
    return entry
  }

  /**
   * Whether a worker that moved its worktree onto a branch of its own can let its copy go: nothing uncommitted there,
   * and every commit of its own on a remote. Undefined when it can; else why not, in plain words.
   */
  const whyNotDone = (name: string, c: WorkerRepoChanges) => {
    if (c.uncommitted) return `Subagent "${name}" left ${c.uncommitted} change${c.uncommitted === 1 ? '' : 's'} not committed in its worktree of ${basename(c.folder)}, so it was kept`
    if (c.unpushed) return `Subagent "${name}" has ${c.unpushed} commit${c.unpushed === 1 ? '' : 's'} in ${basename(c.folder)} not pushed anywhere yet, so its worktree was kept`
    return undefined
  }

  // Its worktrees go, and its own branches when they hold nothing found nowhere else; branches it moved to stay. Returns
  // the repos where something stayed.
  const letGo = async (entry: WorkerBranch) => {
    const stayed: { repo: WorkerRepo; kept: Kept }[] = []
    for (const repo of entry.repos) {
      const kept = await removeWorktree(repo, 'unless-lost')
      if (kept) stayed.push({ repo, kept })
    }
    return stayed
  }

  // One thing at a time per worker: a worker carried on while its worktree is being settled or reviewed waits for that,
  // then gets its worktree (or a new one), so nothing is removed under a session.
  const busy = new Map<string, Promise<unknown>>()
  const oneAtATime = <T>(workerId: string, act: () => Promise<T>): Promise<T> => {
    const before = busy.get(workerId)
    const run = before ? before.then(act) : act()
    const over: Promise<unknown> = run
      .catch(() => undefined)
      .then(() => {
        if (busy.get(workerId) === over) busy.delete(workerId)
      })
    busy.set(workerId, over)
    return run
  }

  const mergeWaiting = openSubagentMerge<S>({ machine, waiting, save, workOf, changesOf, onlyOnBranch, nestedRepos, removeWorktree })

  return {
    /**
     * The worker's own worktree of folder, made now from the space checkout's current commit if it has none.
     * needsSetup: the space's setup script has yet to finish in it (runSetup). inPlace: the space's checkout is
     * the folder itself (edited in place), so the copy starts from its last commit and merges back into it.
     */
    checkoutOf: (
      space: S,
      worker: Worker,
      folder: string,
      spaceCheckout: Worktree,
      workDir: string,
      inPlace = false,
    ): Promise<{ worktree: Worktree; needsSetup: boolean }> => oneAtATime(worker.info.id, async () => {
      const id = worker.info.id
      const hasSetup = !!space.info.setupScript?.trim()
      const entry: WorkerBranch = branchesOf(space)[id] ?? {
        name: subagentName(worker.info.name).name,
        createdAt: now().toISOString(),
        state: 'working',
        repos: [],
      }
      const saved = entry.repos.find((r) => r.folder === folder)
      if (saved && existsSync(saved.path)) {
        // Its work waited for review after a restart cut it off, and it's carried on now.
        if (entry.state !== 'working') save(space, id, { ...entry, state: 'working' })
        return { worktree: { path: saved.path, branch: saved.branch, from: saved.into }, needsSetup: hasSetup && saved.needsSetup === true }
      }
      try {
        const base = await run(spaceCheckout.path, ['rev-parse', 'HEAD'])
        const branches = (await run(folder, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/'])).split('\n')
        let repo: WorkerRepo
        if (saved && branches.includes(saved.branch)) {
          // The worktree went (deleted by hand); its branch is still there, so it's checked out again.
          await run(folder, ['worktree', 'prune'])
          mkdirSync(join(saved.path, '..'), { recursive: true })
          await run(folder, ['worktree', 'add', saved.path, saved.branch])
          repo = { ...saved, ...(hasSetup && { needsSetup: true as const }) }
        } else {
          const spaceSlug = slugOf(space.info.name, 'space')
          const branch = freeName(`${SUBAGENT_BRANCH_PREFIX}${spaceSlug}/${id}-${slugOf(worker.info.name, 'task')}`, (b) => branches.includes(b))
          const taken = entry.repos.map((r) => r.path)
          const path = freeName(join(workDir, basename(folder)), (p) => taken.includes(p) || existsSync(p))
          mkdirSync(workDir, { recursive: true })
          await run(folder, ['worktree', 'add', '--no-track', '-b', branch, path, base])
          repo = { folder, path, branch, base, into: spaceCheckout.branch, ...(inPlace && { inPlace: true as const }), ...(hasSetup && { needsSetup: true as const }) }
        }
        save(space, id, { ...entry, state: 'working', repos: [...entry.repos.filter((r) => r.folder !== folder), repo] })
        return { worktree: { path: repo.path, branch: repo.branch, from: repo.into }, needsSetup: hasSetup && repo.needsSetup === true }
      } catch (error) {
        throw new Error(`Couldn't make a worktree of ${folder} for this subagent: ${messageOf(error)}`)
      }
    }),

    /**
     * Runs the space's setup script in the worker's worktree of folder, which no longer needs it once it succeeds.
     * Returns the end of its output. stop ends it and every process it started; a settle or removal waits for that.
     */
    runSetup: (space: S, workerId: string, folder: string, script: string, stop?: AbortSignal) => oneAtATime(workerId, async () => {
      // Stopped while this waited its turn: the machine only hears a stop that comes once the script runs.
      stop?.throwIfAborted()
      const path = branchesOf(space)[workerId]!.repos.find((r) => r.folder === folder)!.path
      const { code, stdout, stderr } = await machine.run('/bin/sh', ['-c', script], { cwd: path, timeoutMs: SETUP_TIMEOUT_MS, ...(stop && { signal: stop }) })
      const output = `${stdout}${stderr ? `${stdout ? '\n' : ''}${stderr}` : ''}`.trimEnd()
      const tail = output.length > SETUP_OUTPUT_MAX_CHARS ? `…${output.slice(-SETUP_OUTPUT_MAX_CHARS)}` : output
      const entry = branchesOf(space)[workerId]
      if (code === 0 && entry) {
        save(space, workerId, { ...entry, repos: entry.repos.map((r) => (r.folder === folder ? (({ needsSetup: _, ...ready }) => ready)(r) : r)) })
      }
      return { ok: code === 0, code, output: tail }
    }),

    /** The worker's changes so far, saved on its entry. Undefined for a worker without its own checkouts. */
    async summarize(space: S, workerId: string) {
      const entry = branchesOf(space)[workerId]
      if (!entry) return undefined
      const changes = await changesOf(entry)
      const current = branchesOf(space)[workerId]
      if (current) save(space, workerId, { ...current, changes })
      return { ...entry, changes }
    },

    /**
     * The worker is gone (it reported, was deleted, or a restart dropped it) or no longer runs (a restart cut it off):
     * its entry waits for review, or goes with its worktrees and branches when it changed nothing. runs: asked once
     * it's this call's turn; a worker carried on since is left alone.
     */
    settle: (space: S, workerId: string, runs?: () => boolean) => oneAtATime(workerId, async () => {
      const entry = branchesOf(space)[workerId]
      if (!entry || entry.state !== 'working' || runs?.()) return entry
      const waits = (change: Partial<WorkerBranch> = {}) => {
        const settled: WorkerBranch = { ...entry, ...change, state: 'review' }
        save(space, workerId, settled)
        return settled
      }
      const changes = await changesOf(entry).catch(() => undefined)
      // A count that fails says nothing about the work. While a worktree is still there, or its repo can't be reached,
      // everything stays as it is.
      if (!changes && entry.repos.some((repo) => existsSync(repo.path) || !existsSync(repo.folder))) return waits()
      // It sent all its work for review on branches of its own, pushed, with nothing left behind: that review is where
      // its work goes in.
      const sent = changes?.every((c) => c.head !== undefined && !c.leftOnBranch && !whyNotDone(nameOf(entry), c))
      if (hasChanges(changes) && !sent) return waits({ changes })
      const repos = (await letGo(entry)).map(({ repo }) => repo)
      if (repos.length) return waits({ repos, changes: await changesOf({ ...entry, repos }).catch(() => []) })
      save(space, workerId, undefined)
      return undefined
    }),

    /** Merges or squashes the worker's branches into the space's (subagent-merge.ts). */
    merge: (space: S, workerId: string, how: MergeHow): Promise<MergeResult> => oneAtATime(workerId, () => mergeWaiting(space, workerId, how)),

    /** Removes the worker's worktrees and branches, and whatever they held. Only on the user's say. */
    discard: (space: S, workerId: string) => oneAtATime(workerId, async () => {
      const entry = waiting(space, workerId)
      // A branch it moved to and sent for review is never deleted, but what's on it only here would be left behind.
      for (const repo of entry.repos) {
        // With the repo itself gone there is nothing left to push from, and git can't count it.
        if (!existsSync(repo.path) || !existsSync(repo.folder)) continue
        const c = await changesOfRepo(repo)
        if (c.head !== undefined && c.unpushed) {
          throw new Error(
            `Subagent "${nameOf(entry)}" has ${c.unpushed} commit${c.unpushed === 1 ? '' : 's'} in ${basename(repo.folder)} not pushed anywhere yet. ` +
              'Nothing was discarded. Push them, or Keep its worktree',
          )
        }
      }
      // Only its own branch goes (removeWorktree), never the one its worktree moved to.
      for (const repo of entry.repos) await removeWorktree(repo, 'everything')
      save(space, workerId, undefined)
    }),

    /**
     * The worker sent its work for review on branches of its own and that's where it goes in: its copies go, its
     * own branches too unless they hold commits found nowhere else (returned), and the branches it sent stay. Refuses,
     * keeping everything, while anything there is uncommitted or not pushed.
     */
    done: (space: S, workerId: string) => oneAtATime(workerId, async () => {
      const entry = waiting(space, workerId)
      for (const repo of entry.repos) {
        if (!existsSync(repo.path)) continue
        const c = await changesOfRepo(repo)
        if (c.head === undefined) {
          throw new Error(`Subagent "${nameOf(entry)}"'s work in ${basename(repo.folder)} is on its own branch, not sent for review. Merge, Keep or Discard it`)
        }
        const why = whyNotDone(nameOf(entry), c)
        if (why) throw new Error(why)
      }
      const stayed = await letGo(entry)
      const still = stayed.filter(({ kept }) => kept.what === 'worktree')
      if (still.length) {
        save(space, workerId, { ...entry, repos: still.map(({ repo }) => repo) })
        throw new Error(`Subagent "${nameOf(entry)}"'s worktree of ${basename(still[0]!.repo.folder)} was kept: ${still[0]!.kept.why}`)
      }
      save(space, workerId, undefined)
      return stayed.map(({ repo }) => repo.branch)
    }),

    /** Leaves the worker's branches as they are, out of the way, for the user to deal with later. */
    keep(space: S, workerId: string) {
      const entry = waiting(space, workerId)
      save(space, workerId, { ...entry, state: 'kept' })
    },

    /**
     * The space is being deleted: each worker's worktree goes, after what only it holds is saved on a branch, and a
     * branch stays while it holds commits found nowhere else. Returns the worktrees that couldn't be saved, left as they
     * are; one that can't doesn't hold up the others.
     */
    async removeAll(space: S): Promise<LeftBehind[]> {
      const left: LeftBehind[] = []
      for (const workerId of Object.keys(branchesOf(space))) {
        await oneAtATime(workerId, async () => {
          const entry = branchesOf(space)[workerId]
          for (const repo of entry?.repos ?? []) {
            const kept = await saveAndRemove(repo, `${nameOf(entry!)}: work left uncommitted`, 'unless-lost')
            if (kept) left.push(kept)
          }
        })
      }
      return left
    },
  }
}

/** A worker's own folder in its space's work folder, where its worktrees go. */
export const workerWorkDirOf = (spaceWorkDir: string, workerId: string) => join(spaceWorkDir, WORKERS_DIR, workerId)
