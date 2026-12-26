// Runs git in a folder through the Machine, for the modules that make, count and remove worktrees: the trimmed output,
// or an error in git's own words.
import type { Machine } from './shared.ts'

const GIT_TIMEOUT_MS = 120_000
// Who commits when the repo names nobody.
const FALLBACK_IDENTITY = ['-c', 'user.name=Kothar', '-c', 'user.email=kothar@localhost']

/**
 * The environment for a git command that only reads while an agent may be working in the same repo. Without it, git
 * status and git diff briefly take the index's lock to save what they looked up, and an agent's git commit at that
 * moment fails with "index.lock: File exists".
 */
export const READING_GIT = { GIT_OPTIONAL_LOCKS: '0' }
// The commands openGit's callers run that take that lock though they only read.
const LOCKING_READS = new Set(['status', 'diff'])

export function openGit(machine: Pick<Machine, 'run'>) {
  const run = async (folder: string, args: string[]) => {
    const env = LOCKING_READS.has(args[0]!) ? { env: READING_GIT } : undefined
    const { code, stdout, stderr } = await machine.run('git', ['-C', folder, ...args], { cwd: folder, timeoutMs: GIT_TIMEOUT_MS, ...env })
    if (code !== 0) throw new Error(stderr.trim() || `git ${args[0]} exited with code ${code}`)
    return stdout.trim()
  }
  const tryRun = (folder: string, args: string[]) => run(folder, args).catch(() => undefined)
  /** Options that name someone for a commit, when the repo names nobody. */
  const identity = async (path: string) => ((await tryRun(path, ['config', 'user.email'])) ? [] : FALLBACK_IDENTITY)
  return { run, tryRun, identity }
}
