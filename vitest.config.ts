import { cpus } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { configDefaults, defineConfig } from 'vitest/config'

// bench/ is its own npm project with node:test tests (and a sandbox repo with hidden tests the bench grades with);
// it runs from its own folder (cd bench && npm test), not in the root suite.
//
// testTimeout/hookTimeout: a backstop for a hung test, not a speed check. Vitest's 5 s cut off honest tests (git
// worktrees, real child processes, long jsdom renders) on a busy computer, the full suite beside other work. A test
// that checks how fast something is uses a fake clock or measures it itself.
//
// maxWorkers: as many test runners as there are idle cores right now, up to Vitest's own default (one fewer than the
// cores) and down to 2. Run beside other work at the full count, tests that start a whole core or extension host waited
// for a turn on the CPU until the 30 s backstop cut them off. Idle is measured over a quarter second as the run starts,
// not from the load average, which still counts a run that just ended for a minute or two (the next run got 2 runners
// on a quiet computer and took twice as long). `--maxWorkers` on the command line still wins.
async function idleCores() {
  const times = () => cpus().map((cpu) => cpu.times)
  const before = times()
  await wait(250)
  return times().reduce((idle, after, i) => {
    const was = before[i]!
    const total = Object.values(after).reduce((a, b) => a + b, 0) - Object.values(was).reduce((a, b) => a + b, 0)
    return idle + (total > 0 ? (after.idle - was.idle) / total : 1)
  }, 0)
}

export default defineConfig(async () => {
  const cores = cpus().length
  const maxWorkers = Math.max(2, Math.min(cores - 1, Math.round(await idleCores())))
  return { test: { exclude: [...configDefaults.exclude, 'bench/**'], testTimeout: 30_000, hookTimeout: 30_000, maxWorkers } }
})
