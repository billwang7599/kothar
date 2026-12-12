import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { sortRows } from './deep-research/list-sort.ts'

// Research and Artifacts each carry list-sort.ts (extensions don't import from one another), and so does Memory for
// Learned, so their sort controls act alike; the copies must stay the same. Notes carries one too, in its own repo
// (kothar-notes), where it's kept the same by hand.
it('keeps one list-sort.ts in every library extension', () => {
  const read = (id: string) => readFileSync(join(import.meta.dirname, id, 'list-sort.ts'), 'utf8')
  expect(read('artifacts')).toBe(read('deep-research'))
  expect(read('memory')).toBe(read('deep-research'))
})

it('sorts names as people read them, keeps ties in order, puts rows with nothing last and the lead on top', () => {
  const rows = [
    { n: 'Note 10', at: '2026-11-02', lead: false },
    { n: 'note 2', at: '', lead: false },
    { n: 'Alpha', at: '2026-11-01', lead: false },
    { n: 'Here', at: '2026-10-01', lead: true },
    { n: 'Beta', at: '2026-11-01', lead: false },
  ]
  const keys = { name: (r: (typeof rows)[number]) => r.n, at: (r: (typeof rows)[number]) => r.at }
  const lead = (r: (typeof rows)[number]) => r.lead
  const names = (by: string, direction: 'asc' | 'desc') => sortRows(rows, { by, direction }, keys, lead).map((r) => r.n)
  expect(names('name', 'asc')).toEqual(['Here', 'Alpha', 'Beta', 'note 2', 'Note 10'])
  expect(names('name', 'desc')).toEqual(['Here', 'Note 10', 'note 2', 'Beta', 'Alpha'])
  expect(names('at', 'desc')).toEqual(['Here', 'Note 10', 'Alpha', 'Beta', 'note 2'])
  expect(names('at', 'asc')).toEqual(['Here', 'Alpha', 'Beta', 'Note 10', 'note 2'])
  // An order it doesn't know leaves the rows as they came.
  expect(sortRows(rows, { by: 'size', direction: 'asc' }, keys).map((r) => r.n)).toEqual(rows.map((r) => r.n))
})
