import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

// Every built-in extension's source, tests aside.
function sources() {
  const found: { path: string; text: string }[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$|test-|-kit\.ts$/.test(name)) found.push({ path, text: readFileSync(path, 'utf8') })
    }
  }
  for (const name of readdirSync(import.meta.dirname)) {
    const dir = join(import.meta.dirname, name)
    if (statSync(dir).isDirectory() && name !== 'node_modules') walk(dir)
  }
  return found
}

// One empty-state shape everywhere: a title with no full stop, a line of text, at most one button.
it('empty states are titled without a full stop', () => {
  for (const { path, text } of sources()) {
    for (const [, title] of text.matchAll(/type: 'empty',\s*title: '([^']*)'/g)) expect(title, path).not.toMatch(/\.$/)
  }
})

it('a tab row opens its popup; no tab carries a separate Open … button for it', () => {
  for (const { path, text } of sources()) expect(text, path).not.toMatch(/label: 'Open map'/)
})
