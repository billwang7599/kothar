// The theme's --color-* names are Tailwind's, at build time only (styles.css: `@theme inline reference`): nothing
// defines them in the running app, so a var(--color-…) in hand-written CSS, an inline style or an arbitrary class is
// empty there. .material's menus had no background at all that way (DESIGN.md → Colour).
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expect, test } from 'vitest'

const ui = import.meta.dirname
const extensions = join(ui, '../../../extensions')

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === 'dist' ? [] : sources(path)
    return /\.(css|tsx?)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : []
  })
}

test('no var(--color-…) outside the @theme block that defines them for Tailwind', () => {
  const found = [...sources(ui), ...sources(extensions)].flatMap((path) => {
    // The @theme block itself maps --color-* to the runtime names; it's the one place they belong.
    const text = readFileSync(path, 'utf8').replace(/@theme[^{]*\{[^}]*\}/g, '')
    return [...text.matchAll(/var\(--color-[\w-]+/g)].map((m) => `${relative(ui, path)}: ${m[0]})`)
  })
  expect(found).toEqual([])
})

test("no class in one of Tailwind's own colours, which the theme drops: it would do nothing", () => {
  const found = [...sources(ui), ...sources(extensions)].flatMap((path) =>
    [...readFileSync(path, 'utf8').matchAll(/(?<![\w-])(?:text|bg|border|fill|stroke|ring|outline)-(?:white|black)(?![\w-])/g)].map((m) => `${relative(ui, path)}: ${m[0]}`),
  )
  expect(found).toEqual([])
})
