import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

// Every stock extension's Docs ↗ link (Extension.docs) points at a page of the wiki that exists, at a heading that
// exists, so Settings never links to a 404 or the top of the wrong page.
const root = join(import.meta.dirname, '..')
const wiki = join(root, 'website/src/content/docs')
const slug = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[^a-z0-9 -]/g, '')
    .trim()
    .replace(/ /g, '-')

it('every stock extension links to a wiki page and heading that exist', () => {
  const ids = readdirSync(join(root, 'extensions'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(root, 'extensions', entry.name, 'index.ts')))
    .map((entry) => entry.name)
  expect(ids.length).toBeGreaterThan(10)
  for (const id of ids) {
    const source = readFileSync(join(root, 'extensions', id, 'index.ts'), 'utf8')
    const docs = /\n\s+docs: '([^']+)',\n/.exec(source)?.[1]
    expect(docs, `${id} sets docs`).toBeDefined()
    const url = new URL(docs!)
    expect(url.origin, id).toBe('https://kothar.sh')
    const page = url.pathname.replace(/^\/|\/$/g, '')
    const file = join(wiki, `${page}.md`)
    expect(existsSync(file), `${id}: ${page}.md`).toBe(true)
    if (url.hash) {
      const headings = [...readFileSync(file, 'utf8').matchAll(/^#{2,4} (.+)$/gm)].map((m) => slug(m[1]!))
      expect(headings, `${id}: ${url.hash}`).toContain(url.hash.slice(1))
    }
  }
})
