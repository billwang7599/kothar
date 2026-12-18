import { configDefaults, defineConfig } from 'vitest/config'

// bench/ is its own npm project with node:test tests (and a sandbox repo with hidden tests the bench grades with);
// it runs from its own folder (cd bench && npm test), not in the root suite.
//
// testTimeout/hookTimeout: a backstop for a hung test, not a speed check. Vitest's 5 s cut off honest tests (git
// worktrees, real child processes, long jsdom renders) on a busy computer, the full suite beside other work. A test
// that checks how fast something is uses a fake clock or measures it itself.
export default defineConfig({
  test: { exclude: [...configDefaults.exclude, 'bench/**'], testTimeout: 30_000, hookTimeout: 30_000 },
})
