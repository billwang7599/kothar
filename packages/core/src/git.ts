// Runs git in a folder through the Machine, for the modules that make, count and remove worktrees: the trimmed output,
// or an error in git's own words.
import type { Machine } from './shared.ts'

const GIT_TIMEOUT_MS = 120_000
// Who commits when the repo names nobody.
const FALLBACK_IDENTITY = ['-c', 'user.name=Kothar', '-c', 'user.email=kothar@localhost']

export function openGit(machine: Pick<Machine, 'run'>) {
  const run = async (folder: string, args: string[]) => {
    const { code, stdout, stderr } = await machine.run('git', ['-C', folder, ...args], { cwd: folder, timeoutMs: GIT_TIMEOUT_MS })
    if (code !== 0) throw new Error(stderr.trim() || `git ${args[0]} exited with code ${code}`)
    return stdout.trim()
  }
  const tryRun = (folder: string, args: string[]) => run(folder, args).catch(() => undefined)
  /** Options that name someone for a commit, when the repo names nobody. */
  const identity = async (path: string) => ((await tryRun(path, ['config', 'user.email'])) ? [] : FALLBACK_IDENTITY)
  return { run, tryRun, identity }
}
