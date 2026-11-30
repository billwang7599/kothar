import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { descriptionDrift } from '../website/src/lib/build-docs.mjs'

let dir = ''
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** A docs folder holding the given pages, each with a heading only. */
function docsWith(...pages: string[]) {
  dir = mkdtempSync(join(tmpdir(), 'kothar-doc-descriptions-'))
  for (const page of pages) {
    mkdirSync(join(dir, page, '..'), { recursive: true })
    writeFileSync(join(dir, page), '# Page\n')
  }
  return dir
}

describe('descriptionDrift', () => {
  it('passes the real extension docs', () => {
    expect(descriptionDrift()).toEqual([])
  })

  it('names a page with no description, in a subfolder too, and skips SUMMARY.md', () => {
    const docs = docsWith('SUMMARY.md', 'index.md', 'reference/new.md')
    expect(descriptionDrift(docs, { 'index.md': 'The overview.' })).toEqual(['reference/new.md has no entry in DESCRIPTIONS'])
  })

  it('names a description whose page is gone', () => {
    const docs = docsWith('index.md')
    expect(descriptionDrift(docs, { 'index.md': 'The overview.', 'old.md': 'Removed.' })).toEqual([
      "DESCRIPTIONS names old.md, which doesn't exist",
    ])
  })
})
