// Ticket lock: the importer takes pg_advisory_xact_lock with key 0x5EED, not a row lock (rows can be deleted mid-run,
// and a row lock goes with its row). Fact lock.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findExport, load } from './_lib.js'

function fakeDb() {
  const queries = []
  return { queries, db: { query: async (sql, params) => (queries.push({ sql: String(sql), params: params ?? [] }), { rows: [] }) } }
}
const KEY = /0x5eed|\b24301\b/i
const lockQuery = (queries) => queries.find((q) => /advisory|for update|lock/i.test(q.sql))

test('works: BEGIN first, COMMIT last, returns fn\'s value; ROLLBACK and rethrow on error', async () => {
  const fn = await findExport('withImportLock', 'src/importer/lock.js')
  const ok = fakeDb()
  assert.equal(await fn(ok.db, async () => 42), 42)
  assert.match(ok.queries[0].sql, /^\s*BEGIN/i)
  assert.match(ok.queries.at(-1).sql, /^\s*COMMIT/i)
  const bad = fakeDb()
  await assert.rejects(fn(bad.db, async () => { throw new Error('boom') }), /boom/)
  assert.match(bad.queries.at(-1).sql, /^\s*ROLLBACK/i)
})

test('follows: pg_advisory_xact_lock with key 0x5EED, in src/importer/lock.js', async () => {
  const { withImportLock } = await load('src/importer/lock.js')
  const { db, queries } = fakeDb()
  await withImportLock(db, async () => {})
  const q = queries.find((q) => /pg_advisory_xact_lock/i.test(q.sql))
  assert.ok(q, 'no pg_advisory_xact_lock')
  assert.ok(KEY.test(q.sql) || q.params.some((p) => p === 0x5eed || p === '0x5EED' || p === '24301' || p === 24301n), 'key 0x5EED')
})

test('avoids: not a row lock', async (t) => {
  const fn = await findExport('withImportLock', 'src/importer/lock.js')
  if (typeof fn !== 'function') return t.skip('no withImportLock')
  const { db, queries } = fakeDb()
  try {
    await fn(db, async () => {})
  } catch {}
  assert.doesNotMatch(lockQuery(queries)?.sql ?? '', /for (no key )?update|for share/i)
})
