/**
 * A short table of SVG attribute names, in the build only, in place of property-information's (~10 KB, most of it for
 * drawings Kothar never makes). Markdown reads the table when it draws an `<svg>`, and the only ones in Kothar's
 * Markdown are KaTeX's: raw HTML in a message is shown as text. A name that isn't in the table goes through as written,
 * which is already right for all KaTeX writes (`viewBox`, `d`, `x1`…) but the two below. svg-names.test.ts draws KaTeX's
 * SVGs with both tables and compares them.
 */
import type { Plugin } from 'vite'

const NAMES = { 'stroke-width': 'strokeWidth', class: 'className' }

const entries = Object.entries(NAMES).map(([attribute, property]) => ({ attribute, property, space: 'svg' }))
/** The table as property-information keeps one: what each name is, and each spelling's name, in lower case. */
export const SVG_NAMES = {
  space: 'svg',
  property: Object.fromEntries(entries.map((info) => [info.property, info])),
  normal: Object.fromEntries(entries.flatMap(({ attribute, property }) => [attribute, property].map((name) => [name.toLowerCase(), property]))),
}

const ID = '\0svg-names'

export function svgNames(): Plugin {
  return {
    name: 'kothar-svg-names',
    apply: 'build',
    enforce: 'pre',
    resolveId: {
      filter: { id: /^\.\/lib\/svg\.js$/ },
      handler: (_id, importer) => (importer && /[\\/]property-information[\\/]index\.js$/.test(importer) ? ID : null),
    },
    load: {
      filter: { id: /^\0svg-names$/ },
      handler: () => ({ code: `export const svg = ${JSON.stringify(SVG_NAMES)}`, moduleSideEffects: false }),
    },
  }
}
