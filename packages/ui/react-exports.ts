/**
 * React as real ES exports, in the build only. React ships as CommonJS, so the bundler writes every use as a lookup on a
 * wrapper: `(0,r.jsx)('div', …)`, through a getter, about 4,900 times. Behind these stand-ins each is a plain `j('div', …)`.
 * They hold nothing of their own: every export is the package's own value, so there is still one React. Its CommonJS
 * users (react-dom requires react) keep getting the package itself.
 */
import { createRequire } from 'node:module'
import type { Plugin } from 'vite'

const require = createRequire(import.meta.url)
const PREFIX = '\0react-exports:'
const PACKAGES = /^(react|react-dom|react\/jsx-runtime)$/

/** A stand-in's code: each of the package's exports by name, and the package itself as the default. */
export function reExport(id: string, names: string[]) {
  const named = names.filter((name) => name !== 'default').map((name) => `export const ${name} = /* @__PURE__ */ (() => it.${name})()`)
  return [`import it from ${JSON.stringify(id)}`, ...named, 'export default it'].join('\n')
}

export function reactExports(): Plugin {
  return {
    name: 'kothar-react-exports',
    apply: 'build',
    enforce: 'pre',
    resolveId: {
      filter: { id: PACKAGES },
      handler: (id, importer, { kind }) => (kind === 'import-statement' && !importer?.startsWith(PREFIX) ? PREFIX + id : null),
    },
    load: {
      filter: { id: /^\0react-exports:/ },
      handler(id) {
        const name = id.slice(PREFIX.length)
        return { code: reExport(name, Object.keys(require(name) as object)), moduleSideEffects: false }
      },
    },
  }
}
