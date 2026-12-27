/**
 * Attribute names for Markdown, in the build only, in place of property-information: tables of every HTML and SVG
 * attribute, ~20 KB of what the window would read at launch. Kothar's Markdown makes few of them, as raw HTML in a
 * message is shown as text, and its nodes already carry React's names (`href`, `colSpan`, `className`), which go through
 * as written. Left are the names with a rule of their own (`dataFileRef` to `data-file-ref`, `ariaLabel` to
 * `aria-label`) and the ones read off KaTeX's HTML that React spells another way. attribute-names.test.ts draws
 * Markdown and math with this and with the whole library, and compares them.
 */
import type { Plugin } from 'vite'

const ID = '\0attribute-names'

export const CODE = `
export const html = { space: 'html' }
export const svg = { space: 'svg' }
export const hastToReact = {}
export const normalize = (name) => name.toLowerCase()
const NAMES = {
  class: { property: 'className', attribute: 'className', spaceSeparated: true },
  'stroke-width': { property: 'strokeWidth', attribute: 'strokeWidth' },
}
NAMES.classname = NAMES.class
export function find(_schema, name) {
  const known = Object.hasOwn(NAMES, normalize(name)) && NAMES[normalize(name)]
  if (known) return known
  const [, kind, rest] = /^(aria|data)(-.+|[A-Z].*)$/.exec(name) || []
  if (!kind) return { property: name, attribute: name }
  return kind === 'aria'
    ? { property: name, attribute: 'aria-' + normalize(rest.replace(/^-/, '')) }
    : { property: name, attribute: 'data' + rest.replace(/[A-Z]/g, (letter) => '-' + normalize(letter)) }
}
`

export function attributeNames(): Plugin {
  return {
    name: 'kothar-attribute-names',
    apply: 'build',
    enforce: 'pre',
    resolveId: { filter: { id: /^property-information$/ }, handler: () => ID },
    load: { filter: { id: /^\0attribute-names$/ }, handler: () => ({ code: CODE, moduleSideEffects: false }) },
  }
}
