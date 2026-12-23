/**
 * Stands in for `@ungap/structured-clone` in the build (vite.config.ts). Markdown's mdast-util-to-hast imports that
 * polyfill, which calls the browser's own structuredClone whenever it exists, as it always does in Kothar's window, and
 * only falls back to its own ~3 KB copy elsewhere. Markdown calls it with one argument, never the polyfill's own
 * `json`/`lossy` options, so this is the same call without the unused copy.
 */
export default function clone<T>(value: T): T {
  return structuredClone(value)
}
