import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

// Every icon each built-in extension's panels wear, read from its source (tests aside).
function iconsByExtension() {
  const icons = new Map<string, Set<string>>()
  const root = import.meta.dirname
  for (const extension of readdirSync(root)) {
    const dir = join(root, extension)
    if (!statSync(dir).isDirectory()) continue
    const walk = (folder: string) => {
      for (const name of readdirSync(folder)) {
        const path = join(folder, name)
        if (statSync(path).isDirectory()) walk(path)
        else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
          for (const [, icon] of readFileSync(path, 'utf8').matchAll(/\bicon: '([a-z-]+)'/g)) {
            icons.set(extension, (icons.get(extension) ?? new Set()).add(icon!))
          }
        }
      }
    }
    walk(dir)
  }
  return icons
}

it('no two built-in extensions wear the same icon, so each reads as itself in the sidebars', () => {
  const owners = new Map<string, string[]>()
  for (const [extension, icons] of iconsByExtension()) for (const icon of icons) owners.set(icon, [...(owners.get(icon) ?? []), extension])
  expect(owners.get('brain')).toEqual(['memory'])
  expect(owners.get('layers')).toEqual(['artifacts'])
  expect([...owners].filter(([, extensions]) => extensions.length > 1)).toEqual([])
})
