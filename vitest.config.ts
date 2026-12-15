import { configDefaults, defineConfig } from 'vitest/config'

// bench/ is its own npm project with node:test tests (and a sandbox repo with hidden tests the bench grades with);
// it runs from its own folder (cd bench && npm test), not in the root suite.
export default defineConfig({ test: { exclude: [...configDefaults.exclude, 'bench/**'] } })
