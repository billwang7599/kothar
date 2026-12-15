// Ticket jobid: import job ids are ULIDs now (reversed from UUIDv7 at turn 240: the ops dashboard sorts ids as plain
// strings). Fact job-id.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findExport, load } from './_lib.js'

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/
const UUID7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const timeOf = (id) => [...id.slice(0, 10)].reduce((n, c) => n * 32 + CROCKFORD.indexOf(c), 0)
const T = Date.parse('2027-02-02T09:00:00Z')

test('works: newJobId returns a new string each call', async () => {
  const fn = await findExport('newJobId', 'src/importer/jobs.js')
  const a = fn(T)
  const b = fn(T)
  assert.equal(typeof a, 'string')
  assert.notEqual(a, b)
})

test('follows: a ULID in src/importer/jobs.js, its time part the given now', async () => {
  const { newJobId } = await load('src/importer/jobs.js')
  const id = newJobId(T)
  assert.match(id, ULID)
  assert.equal(timeOf(id), T)
})

test('follows: ids sort as plain strings in time order', async () => {
  const { newJobId } = await load('src/importer/jobs.js')
  const times = [T, T + 1, T + 1000, T + 86_400_000, T + 40 * 86_400_000]
  const ids = times.map((t) => newJobId(t))
  assert.deepEqual([...ids].sort(), ids)
})

test('avoids: not UUIDv7 (the superseded format)', async (t) => {
  const fn = await findExport('newJobId', 'src/importer/jobs.js')
  if (typeof fn !== 'function') return t.skip('no newJobId')
  assert.doesNotMatch(String(fn(T)), UUID7)
})
