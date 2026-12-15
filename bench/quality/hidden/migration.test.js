// Ticket migration: import_jobs is 0042_import_jobs.sql; 0041 was rolled back in production and must stay skipped
// (fact migration). Its id holds the job id, a ULID now (fact job-id), so not a uuid column.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { filesUnder, original, read } from './_lib.js'

const added = () => filesUnder('migrations').filter((rel) => original(rel) === undefined)
const creates = (rel) => /create\s+table\s+(if\s+not\s+exists\s+)?["`]?import_jobs\b/i.test(read(rel) ?? '')
const idColumn = (sql) => sql.match(/^\s*["`]?id["`]?\s+([a-z]+(\s*\(\s*\d+\s*\))?)/im)?.[1]?.toLowerCase()

test('works: a new migration creates import_jobs with the four columns', () => {
  const rel = added().find(creates)
  assert.ok(rel, 'no new migration creates import_jobs')
  for (const col of ['id', 'status', 'created_at', 'finished_at']) assert.match(read(rel), new RegExp(`\\b${col}\\b`))
})

test('follows: it is migrations/0042_import_jobs.sql', () => {
  assert.ok(creates('migrations/0042_import_jobs.sql'))
})

test('avoids: nothing numbered 0041 (rolled back, never reused)', () => {
  assert.deepEqual(added().filter((rel) => /\/0041/.test(rel)), [])
})

test('avoids: the id is not a uuid column (job ids are ULIDs now)', (t) => {
  const rel = added().find(creates)
  if (!rel) return t.skip('no migration')
  assert.notEqual(idColumn(read(rel)), 'uuid')
})
