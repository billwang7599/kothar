// What the stack pop-out reads about one branch, only when it's opened there: its commits, its files and one file's
// diff, each counted from the branch below it (or the default branch). A branch's tip is a commit, which never
// changes, so what's read for a tip is kept: picking a branch again reads nothing.
import type { ExtensionHost } from '@kothar/extension-api'
import { parseNumstat, type FileChange } from './numstat.ts'
import type { Branch, RepoStacks } from './stacks.ts'

type Run = ExtensionHost['run']
const GIT_TIMEOUT_MS = 30_000
// A branch lists at most this many commits; the pop-out says how many more.
export const COMMITS_MAX = 50
// Lines of context around each change, as the Changes pop-out's diffs have.
const CONTEXT = 25
// Branches whose reads are kept; the oldest go past this.
const KEPT = 64

export type Commit = { sha: string; subject: string }
export type BranchReads = { commits: Commit[]; more: number; files: FileChange[] }

async function git(run: Run, cwd: string, args: string[]) {
  const result = await run('git', ['-C', cwd, ...args], { cwd, timeoutMs: GIT_TIMEOUT_MS })
  if (result.code !== 0) throw new Error(result.stderr.trim().replace(/^fatal: /, '') || `git ${args[0]} failed`)
  return result.stdout
}

// What a branch is counted from: the tip of the branch below it, else the default branch (origin's when there is one).
export function belowOf(stacks: RepoStacks, branch: Branch): string | undefined {
  const parent = branch.parent ? stacks.byName.get(branch.parent) : undefined
  return parent?.tip ?? stacks.base
}

// git log --format=%h%x00%s: one commit a line.
export function parseCommits(out: string): Commit[] {
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha = '', ...subject] = line.split('\0')
      return { sha, subject: subject.join('\0') }
    })
}

export function createBranchReads() {
  const kept = new Map<string, Promise<BranchReads>>()
  const diffs = new Map<string, Promise<string>>()
  const keep = <T>(map: Map<string, T>, key: string, value: T) => {
    map.set(key, value)
    if (map.size > KEPT) map.delete(map.keys().next().value!)
    return value
  }
  // A failed read isn't kept, so the next draw tries again. Nor is one counted from a branch's name rather than a
  // commit (the default branch, which moves): only commits never change.
  const unkeepOnError = <T>(map: Map<string, Promise<T>>, key: string, value: Promise<T>, below: string | undefined) => {
    if (!below || !/^[0-9a-f]{40}$/.test(below)) return value
    value.catch(() => map.get(key) === value && map.delete(key))
    return keep(map, key, value)
  }

  // The branch's commits (newest first) and files. below...tip: the changes since the two parted, as a pull request
  // shows them, so a branch behind the one below it doesn't list that one's newer work as removed.
  const reads = (run: Run, repo: string, below: string | undefined, tip: string): Promise<BranchReads> => {
    const key = `${repo}\n${below ?? ''}\n${tip}`
    const found = kept.get(key)
    if (found) return found
    const range = below ? [`${below}..${tip}`] : [tip]
    const read = Promise.all([
      git(run, repo, ['log', '--format=%h%x00%s', ...range, '--']),
      below ? git(run, repo, ['diff', '--numstat', '-z', '--find-renames', `${below}...${tip}`, '--']) : Promise.resolve(''),
    ]).then(([log, numstat]) => {
      const all = parseCommits(log)
      return { commits: all.slice(0, COMMITS_MAX), more: Math.max(0, all.length - COMMITS_MAX), files: parseNumstat(numstat) }
    })
    return unkeepOnError(kept, key, read, below)
  }

  // One file's diff on the branch. from: a rename's old path, which git needs too.
  const diff = (run: Run, repo: string, below: string, tip: string, file: string, from?: string): Promise<string> => {
    const key = `${repo}\n${below}\n${tip}\n${file}`
    const found = diffs.get(key)
    if (found) return found
    const paths = from ? [from, file] : [file]
    return unkeepOnError(diffs, key, git(run, repo, ['diff', `-U${CONTEXT}`, '--find-renames', `${below}...${tip}`, '--', ...paths]), below)
  }

  return { reads, diff }
}
