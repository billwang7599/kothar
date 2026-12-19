// The window loads some core files (package.json exports shared and catalog-check). In `npm run dev`, Vite gives a
// node: module a stand-in that throws when its bindings are read, so one of these files reaching node:fs, even
// through another file, leaves the window blank. This walks their imports and fails on any node: module.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const LOADED_BY_THE_WINDOW = ['shared.ts', 'catalog-check.ts']

// The modules a file imports or re-exports at run time (type-only ones vanish when the code runs).
function runtimeImports(source: string): string[] {
  const found: string[] = []
  const statement = /^\s*(import|export)\s+(type\s+)?(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/gm
  for (const match of source.matchAll(statement)) if (!match[2]) found.push(match[3]!)
  return found
}

function nodeImportsReachedFrom(entry: string): string[] {
  const seen = new Set<string>()
  const bad: string[] = []
  const visit = (file: string, path: string[]) => {
    if (seen.has(file)) return
    seen.add(file)
    for (const spec of runtimeImports(readFileSync(file, 'utf8'))) {
      if (spec.startsWith('node:')) bad.push([...path, spec].join(' → '))
      else if (spec.startsWith('.')) visit(join(dirname(file), spec), [...path, spec.replace(/^\.\//, '')])
    }
  }
  visit(join(here, entry), [entry])
  return bad
}

test.each(LOADED_BY_THE_WINDOW)('%s reaches no node: module, so the window loads in npm run dev', (entry) => {
  expect(nodeImportsReachedFrom(entry)).toEqual([])
})

test('the walk sees a node: import through a re-export chain', () => {
  expect(runtimeImports("import { a } from './util.ts'\nimport type { B } from 'node:fs'\nexport { c } from 'node:path'")).toEqual(['./util.ts', 'node:path'])
})
