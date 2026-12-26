// What a subagent changed in its own worktrees, counted with git: which commits are its own, how many files and lines,
// and what they sit on top of. Read-only: nothing here changes a repo.
import { existsSync } from 'node:fs'
import { openGit } from './git.ts'
import { subagentName, type Machine, type WorkerBranch, type WorkerRepo, type WorkerRepoChanges } from './shared.ts'

// A subagent's own branch: kothar-subagent/<space>/<id>-<task>. Branches made before the rename keep kothar-worker/ and
// still count as subagents' wherever one is recognized.
export const SUBAGENT_BRANCH_PREFIX = 'kothar-subagent/'
const OLD_SUBAGENT_BRANCH_PREFIX = 'kothar-worker/'
const isSubagentBranch = (branch: string) => branch.startsWith(SUBAGENT_BRANCH_PREFIX) || branch.startsWith(OLD_SUBAGENT_BRANCH_PREFIX)
// git's empty tree: what a repo's first commit is counted from.
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

/** The pull request a branch is up for (gh), if any: what it merges into, and its title and number. */
export type PullRequestOf = (path: string, branch: string) => Promise<{ base: string; title: string; number: number } | undefined>

// A subagent's short name in what Kothar says and commits, also for one named before names were cut at a word.
export const nameOf = (entry: Pick<WorkerBranch, 'name'>) => subagentName(entry.name).name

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

export function openSubagentChanges(deps: {
  machine: Pick<Machine, 'run'>
  /** How many commits only the worker's own branch holds (worktree-removal.ts). */
  onlyOnBranch: (repo: WorkerRepo) => Promise<number>
  /** Optional (gh): a moved worker's count is then its pull request's. Without it, everything is counted offline. */
  pullRequestOf?: PullRequestOf
}) {
  const { machine, onlyOnBranch, pullRequestOf } = deps
  const { run, tryRun } = openGit(machine)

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

  const changesOf = async (entry: WorkerBranch) => Promise.all(entry.repos.map((repo) => changesOfRepo(repo)))

  return { workOf, changesOfRepo, changesOf }
}
