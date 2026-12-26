// Workers' own checkouts: a worker in a space with git folders works on a branch of its own, in a worktree of its own
// in the space's work folder (<work>/<space>/workers/<worker id>/<repo>), so workers running side by side never edit
// the same files. Each is made in code from the space checkout's current commit, before the worker's first session
// (design rule 10), and the space's optional setup script runs in it then.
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
// first, Discard is only ever asked for and never deletes a branch the worker sent, Done refuses while anything is
// uncommitted or unpushed, and deleting the space saves what's left in each worktree on a branch first.
import { existsSync, mkdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { subagentName, type ChatInfo, type Machine, type WorkerBranch, type WorkerRepo, type WorkerRepoChanges, type Worktree } from './shared.ts'
import { freeName } from './checkouts.ts'
import { openGit } from './git.ts'
import { messageOf } from './util.ts'
import { openWorktreeRemoval, type Kept, type LeftBehind } from './worktree-removal.ts'

const SETUP_TIMEOUT_MS = 15 * 60_000
// How much of a setup script's output its note keeps: the end, where errors are.
const SETUP_OUTPUT_MAX_CHARS = 4000
export const WORKERS_DIR = 'workers'
const SLUG_MAX_CHARS = 30
// A subagent's own branch: kothar-subagent/<space>/<id>-<task>. Branches made before the rename keep kothar-worker/ and
// still count as subagents' wherever one is recognized.
const SUBAGENT_BRANCH_PREFIX = 'kothar-subagent/'
const OLD_SUBAGENT_BRANCH_PREFIX = 'kothar-worker/'
const isSubagentBranch = (branch: string) => branch.startsWith(SUBAGENT_BRANCH_PREFIX) || branch.startsWith(OLD_SUBAGENT_BRANCH_PREFIX)
// git's empty tree: what a repo's first commit is counted from.
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

/** The pull request a branch is up for (gh), if any: what it merges into, and its title and number. */
export type PullRequestOf = (path: string, branch: string) => Promise<{ base: string; title: string; number: number } | undefined>

export type MergeHow = 'merge' | 'squash'
// done: a worker that sent its work for review on a branch of its own is finished with: its copy goes, its branch stays.
export type ReviewAction = MergeHow | 'discard' | 'keep' | 'done'
const REVIEW_ACTIONS = ['merge', 'squash', 'discard', 'keep', 'done'] as const satisfies readonly ReviewAction[]
export const isReviewAction = (value: unknown): value is ReviewAction => REVIEW_ACTIONS.includes(value as ReviewAction)

/** What the worker checkouts need of a space: its saved info, kept with updateSpace. */
type Space = { info: ChatInfo }
type Worker = { info: Pick<ChatInfo, 'id' | 'name'> }

// into: the branches it merged into, which for a folder edited in place is the one the folder has checked out then.
export type MergeResult = { merged: string[]; conflicts: { folder: string; files: string[] }[]; unchanged: string[]; into?: string[] }

const slugOf = (text: string, fallback: string) =>
  text.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, SLUG_MAX_CHARS).replace(/^-|-$/g, '') || fallback

/** The changes summed over a worker's repos. */
export const totalsOf = (changes: WorkerRepoChanges[] = []) =>
  changes.reduce(
    (sum, c) => ({
      files: sum.files + c.files,
      added: sum.added + c.added,
      removed: sum.removed + c.removed,
      uncommitted: sum.uncommitted + c.uncommitted,
      commits: sum.commits + c.commits,
    }),
    { files: 0, added: 0, removed: 0, uncommitted: 0, commits: 0 },
  )

export const hasChanges = (changes: WorkerRepoChanges[] = []) => changes.some((c) => c.files > 0 || c.commits > 0 || c.uncommitted > 0 || !!c.leftOnBranch)

/** One line per repo, as the lead reads it in a worker's report and the review card shows it. */
export function changesText(branch: Pick<WorkerBranch, 'repos' | 'changes'>) {
  return (branch.changes ?? []).map((c) => {
    const repo = branch.repos.find((r) => r.folder === c.folder)
    const parts = [
      `${c.files} file${c.files === 1 ? '' : 's'} changed (+${c.added} −${c.removed})`,
      `${c.commits} commit${c.commits === 1 ? '' : 's'}${c.head !== undefined || c.under ? ' of its own' : ''}`,
      ...(c.uncommitted ? [`${c.uncommitted} uncommitted`] : []),
    ]
    if (c.head !== undefined) {
      const pr = c.pr ? ` (PR #${c.pr})` : ''
      const under = c.under ? `, above ${c.under} other branch${c.under === 1 ? '' : 'es'} not yet in ${repo?.into ?? '?'}` : ''
      const unpushed = c.unpushed ? `, ${c.unpushed} commit${c.unpushed === 1 ? '' : 's'} not pushed` : ''
      const left = c.leftOnBranch ? `. ${c.leftOnBranch} commit${c.leftOnBranch === 1 ? '' : 's'} on ${repo?.branch ?? '?'} ${c.leftOnBranch === 1 ? 'is' : 'are'} found nowhere else` : ''
      return (
        `- ${c.folder}: ${parts.join(', ')}${unpushed}, on ${c.head}${pr}${under}. Its worktree moved off its own branch ` +
        `${repo?.branch ?? '?'}, so it goes in through that branch's review: Merge and Squash don't apply${left}`
      )
    }
    const under = c.under
      ? `. Its branch also holds ${c.under} other branch${c.under === 1 ? '' : 'es'}' work not yet in ${repo?.into ?? '?'}, so Merge and Squash refuse`
      : ''
    return `- ${c.folder}: ${parts.join(', ')}, on branch ${repo?.branch ?? '?'} (into ${repo?.into ?? '?'})${under}`
  })
}

export function openWorkerCheckouts<S extends Space>(deps: {
  machine: Pick<Machine, 'run'>
  now: () => Date
  /** Saves the space's workerBranches in its chat.json (and tells the window). */
  saveBranches: (space: S, branches: Record<string, WorkerBranch> | undefined) => void
  /** Optional (gh): a moved worker's count is then its pull request's. Without it, everything is counted offline. */
  pullRequestOf?: PullRequestOf
}) {
  const { machine, now, saveBranches, pullRequestOf } = deps

  const { run, tryRun, identity } = openGit(machine)
  const { onlyOnBranch, removeWorktree, saveAndRemove } = openWorktreeRemoval({ machine })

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

  // Before a merge: commits what's uncommitted in the worker's worktree to its branch. Only while the worktree is on that
  // branch, never onto one it moved to.
  const commitLeftovers = async (repo: WorkerRepo, message: string) => {
    if (!existsSync(repo.path)) return
    if ((await tryRun(repo.path, ['symbolic-ref', '--short', '-q', 'HEAD'])) !== repo.branch) return
    if (!(await run(repo.path, ['status', '--porcelain', '--untracked-files=normal']))) return
    await run(repo.path, ['add', '-A'])
    await run(repo.path, [...(await identity(repo.path)), 'commit', '-q', '--no-verify', '-m', message])
  }

  const shaOf = (path: string, ref: string) => tryRun(path, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])

  /**
   * Where a worker's work in one repo really is, and which of it is its own. A worker may switch its worktree off its
   * own branch, onto a branch it sends for review, or reset its own branch onto others' work, so neither "its branch"
   * nor "since its base" is enough. tip: what its work ends at (the worktree's HEAD, or its branch once the worktree is
   * gone). head: the branch checked out there, undefined when detached. own: commits on the tip that no other branch
   * holds (branches that hold the tip are above it, not others'), made since its branch was, newest first. from: the commit before the oldest of
   * them, or the tip when it has none: what its changes are counted from.
   */
  const workOf = async (repo: WorkerRepo) => {
    const live = existsSync(repo.path)
    const at = live ? repo.path : repo.folder
    const tip = live ? 'HEAD' : `refs/heads/${repo.branch}`
    const head = live ? await tryRun(at, ['symbolic-ref', '--short', '-q', 'HEAD']) : repo.branch
    const refs = async (...args: string[]) =>
      (await run(at, ['for-each-ref', '--format=%(refname)', ...args, 'refs/heads/', 'refs/remotes/'])).split('\n').filter(Boolean)
    // Its own branch is its own, wherever its worktree went, and so is the branch it's on, here and on any remote.
    const mine = (ref: string) => ref === `refs/heads/${repo.branch}` || (head !== undefined && (ref === `refs/heads/${head}` || ref.endsWith(`/${head}`)))
    // Others' branches: ones that don't hold its tip (ones that do are above it), and the ones work lands on (the space's
    // branch, the remotes' default one) even when they do: a branch reset onto a newer main has nothing of its own.
    const defaults = await run(at, ['for-each-ref', '--format=%(symref)', 'refs/remotes/'])
    const nameIn = (ref: string) => ref.replace(/^refs\/(heads|remotes\/[^/]+)\//, '')
    const lands = new Set([repo.into, ...defaults.split('\n').filter(Boolean).map(nameIn)])
    const landed = (await refs()).filter((ref) => lands.has(nameIn(ref)))
    const others = [...new Set([...(await refs('--no-contains', tip)), ...landed])].filter((ref) => !mine(ref) && !ref.endsWith('/HEAD'))
    // A branch it moved onto: where that branch was made (its reflog's first entry), so a branch it made on top of
    // others' work and hasn't committed to yet holds nothing of its own, even with another branch made from it since.
    const made = head !== undefined && head !== repo.branch ? (await tryRun(at, ['reflog', 'show', '--format=%H', `refs/heads/${head}`]))?.split('\n').at(-1) : undefined
    const base = (await shaOf(at, repo.base)) ? [`^${repo.base}`] : []
    const own = (await run(at, ['rev-list', '--topo-order', tip, ...base, ...(made ? [`^${made}`] : []), ...others.map((ref) => `^${ref}`)])).split('\n').filter(Boolean)
    const oldest = own.at(-1)
    // A root commit has no parent: its changes count from the empty tree.
    const from = oldest ? ((await shaOf(at, `${oldest}^`)) ?? EMPTY_TREE) : await run(at, ['rev-parse', tip])
    return { live, at, tip, head, own, from, moved: head !== repo.branch }
  }

  // The branches, not yet in the space's branch, that a worker's work sits on top of: remote ones where there are any
  // (one per pull request), else local ones other than workers'.
  const branchesUnder = async (at: string, from: string, repo: WorkerRepo, head: string | undefined) => {
    if (from === EMPTY_TREE) return 0
    const into = (await shaOf(at, `refs/heads/${repo.into}`)) ? repo.into : repo.base
    const list = async (refs: string) =>
      (await run(at, ['for-each-ref', '--format=%(refname:short)', '--merged', from, '--no-merged', into, refs])).split('\n').filter(Boolean)
    const remote = (await list('refs/remotes/')).filter((ref) => !ref.endsWith('/HEAD') && ref.slice(ref.indexOf('/') + 1) !== head)
    if (remote.length) return remote.length
    return (await list('refs/heads/')).filter((ref) => ref !== head && !isSubagentBranch(ref)).length
  }

  /** What the worker changed in one repo, its own work only, committed and not, counted where its worktree is. */
  const changesOfRepo = async (repo: WorkerRepo): Promise<WorkerRepoChanges> => {
    const none = { folder: repo.folder, files: 0, added: 0, removed: 0, uncommitted: 0, commits: 0 }
    // The repo itself is missing (moved, or on a drive that isn't connected): that says nothing about the work in it.
    if (!existsSync(repo.folder)) throw new Error(`${repo.folder} is gone`)
    const live = existsSync(repo.path)
    // A worktree that's gone: its branch still says what was committed.
    if (!live && !(await tryRun(repo.folder, ['rev-parse', '--verify', '--quiet', `refs/heads/${repo.branch}`]))) return none
    const work = await workOf(repo)
    const { at, tip, own, moved } = work
    let { from } = work
    let commits = own.length
    // Sent for review: with gh, the count is exactly what its pull request shows, from where it leaves its base.
    const pr = moved && work.head && pullRequestOf ? await pullRequestOf(at, work.head).catch(() => undefined) : undefined
    if (pr) {
      const base = (await shaOf(at, `refs/remotes/origin/${pr.base}`)) ? `origin/${pr.base}` : pr.base
      const fork = await tryRun(at, ['merge-base', base, tip])
      if (fork) {
        from = fork
        commits = Number(await run(at, ['rev-list', '--count', `${fork}..${tip}`])) || 0
      }
    }
    // From there to the worktree as it is (committed and not), else to its branch.
    const numstat = live ? await run(at, ['diff', '--numstat', from]) : await run(at, ['diff', '--numstat', from, tip])
    const untracked = live ? (await run(at, ['ls-files', '--others', '--exclude-standard'])).split('\n').filter(Boolean) : []
    const uncommitted = live ? (await run(at, ['status', '--porcelain'])).split('\n').filter(Boolean).length : 0
    let added = 0
    let removed = 0
    const lines = numstat.split('\n').filter(Boolean)
    for (const line of lines) {
      const [a, r] = line.split('\t')
      added += Number(a) || 0
      removed += Number(r) || 0
    }
    const changes: WorkerRepoChanges = { folder: repo.folder, files: lines.length + untracked.length, added, removed, uncommitted, commits }
    const under = await branchesUnder(at, from, repo, work.head).catch(() => 0)
    if (under) changes.under = under
    if (from !== EMPTY_TREE) changes.from = from
    if (!moved) return changes
    changes.head = work.head ?? (await run(at, ['rev-parse', '--short', tip]))
    const title = pr?.title ?? (own[0] && (await tryRun(at, ['log', '-1', '--format=%s', own[0]])))
    if (title) changes.title = title
    if (pr) changes.pr = pr.number
    const left = await onlyOnBranch(repo)
    if (left) changes.leftOnBranch = left
    changes.unpushed = Number(await run(at, ['rev-list', '--count', tip, `^${from}`, '--not', '--remotes'])) || 0
    return changes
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

  const changesOf = async (entry: WorkerBranch) => Promise.all(entry.repos.map((repo) => changesOfRepo(repo)))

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

  return {
    /**
     * The worker's own worktree of folder, made now from the space checkout's current commit if it has none.
     * made: whether it was made just now (so the space's setup script runs in it). inPlace: the space's checkout is
     * the folder itself (edited in place), so the copy starts from its last commit and merges back into it.
     */
    checkoutOf: (
      space: S,
      worker: Worker,
      folder: string,
      spaceCheckout: Worktree,
      workDir: string,
      inPlace = false,
    ): Promise<{ worktree: Worktree; made: boolean }> => oneAtATime(worker.info.id, async () => {
      const id = worker.info.id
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
        return { worktree: { path: saved.path, branch: saved.branch, from: saved.into }, made: false }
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
          repo = saved
        } else {
          const spaceSlug = slugOf(space.info.name, 'space')
          const branch = freeName(`${SUBAGENT_BRANCH_PREFIX}${spaceSlug}/${id}-${slugOf(worker.info.name, 'task')}`, (b) => branches.includes(b))
          const taken = entry.repos.map((r) => r.path)
          const path = freeName(join(workDir, basename(folder)), (p) => taken.includes(p) || existsSync(p))
          mkdirSync(workDir, { recursive: true })
          await run(folder, ['worktree', 'add', '--no-track', '-b', branch, path, base])
          repo = { folder, path, branch, base, into: spaceCheckout.branch, ...(inPlace && { inPlace: true as const }) }
        }
        save(space, id, { ...entry, state: 'working', repos: [...entry.repos.filter((r) => r.folder !== folder), repo] })
        return { worktree: { path: repo.path, branch: repo.branch, from: repo.into }, made: !saved }
      } catch (error) {
        throw new Error(`Couldn't make a worktree of ${folder} for this subagent: ${messageOf(error)}`)
      }
    }),

    /** Runs the space's setup script in a worktree just made. Throws with the end of its output when it fails. */
    async runSetup(script: string, path: string) {
      const { code, stdout, stderr } = await machine.run('/bin/sh', ['-c', script], { cwd: path, timeoutMs: SETUP_TIMEOUT_MS })
      const output = `${stdout}${stderr ? `${stdout ? '\n' : ''}${stderr}` : ''}`.trimEnd()
      const tail = output.length > SETUP_OUTPUT_MAX_CHARS ? `…${output.slice(-SETUP_OUTPUT_MAX_CHARS)}` : output
      return { ok: code === 0, code, output: tail }
    },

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

    /**
     * Merges the worker's branches into the space's, each in the space's checkout of that folder, or for a folder
     * edited in place in the folder itself, on the branch it has checked out now. What the worker left uncommitted is
     * committed first. A repo that conflicts is left as it was (the merge undone) and reported; the others merge, and
     * their worktree and branch go. In a folder edited in place the user's own uncommitted edits stay, but nothing is
     * merged while any are staged or touch a file the worker changed.
     */
    merge: (space: S, workerId: string, how: MergeHow): Promise<MergeResult> => oneAtATime(workerId, async () => {
      const entry = waiting(space, workerId)
      // Every repo is checked before any is merged, so a refusal leaves them all as they were.
      const targets = new Map<WorkerRepo, { path: string; branch: string }>()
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
            const shown = clash.slice(0, 3).join(', ') + (clash.length > 3 ? ` and ${clash.length - 3} more` : '')
            throw new Error(
              `${name} has uncommitted edits to ${shown}, which subagent "${nameOf(entry)}" changed too, so nothing was merged. ` +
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
    }),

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

// A subagent's short name in what Kothar says and commits, also for one named before names were cut at a word.
const nameOf = (entry: Pick<WorkerBranch, 'name'>) => subagentName(entry.name).name

const ACTION_DONE: Record<ReviewAction, string> = { merge: 'Merged', squash: 'Squashed', discard: 'Discarded', keep: 'Kept', done: 'Done' }

/** What a review did, as the space's note and the lead's tool result say it. */
export function reviewText(name: string, action: ReviewAction, into: string[], result?: MergeResult, stayed: string[] = []) {
  if (action === 'discard') return `Discarded subagent "${name}"'s changes, with its worktrees and branches.`
  if (action === 'keep') return `Kept subagent "${name}"'s branches as they are, for later.`
  if (action === 'done') {
    const kept = stayed.length ? ` Commits found nowhere else stay on ${stayed.join(', ')}.` : ''
    return `Removed subagent "${name}"'s copy. The work it sent for review stays where it sent it.${kept}`
  }
  const lines: string[] = []
  // Folders by name: their paths are in the Changes tab, and a note is read at a glance.
  const names = (folders: string[]) => folders.map((f) => basename(f)).join(', ')
  if (result?.merged.length) {
    lines.push(`${ACTION_DONE[action]} subagent "${name}"'s changes into ${[...new Set(into)].join(', ')} (${names(result.merged)}).`)
  }
  if (result?.unchanged.length) lines.push(`Nothing new to merge in ${names(result.unchanged)}.`)
  for (const { folder, files } of result?.conflicts ?? []) {
    lines.push(`${basename(folder)} conflicts, so it was left as it was (the merge undone), its branch waiting: ${files.join(', ')}.`)
  }
  return lines.join('\n') || `Nothing to merge from subagent "${name}".`
}

/** A worker's own folder in its space's work folder, where its worktrees go. */
export const workerWorkDirOf = (spaceWorkDir: string, workerId: string) => join(spaceWorkDir, WORKERS_DIR, workerId)
