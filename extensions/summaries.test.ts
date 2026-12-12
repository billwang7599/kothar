import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

// Every built-in extension sets the one short line its row in Settings → Extensions shows (Extension.summary): plain
// words, about 50 characters, no full stop, so the row stays one line and a new user sees what it's for at a glance.
it('every built-in extension has a short summary for its Settings row', () => {
  const ids = readdirSync(import.meta.dirname, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  const summaries = ids.map((id) => {
    // A bundled community extension's source is its release's main.mjs (extensions/bundled.json).
    const index = join(import.meta.dirname, id, 'index.ts')
    const source = readFileSync(existsSync(index) ? index : join(import.meta.dirname, id, 'main.mjs'), 'utf8')
    return { id, summary: source.match(/^\s*summary: ['"](.+?)['"],$/m)?.[1] }
  })
  expect(summaries.filter((s) => !s.summary).map((s) => s.id)).toEqual([])
  for (const { id, summary } of summaries) {
    expect(summary!.length, id).toBeLessThanOrEqual(55)
    expect(summary, id).not.toMatch(/[.:;]$/)
  }
})
