// Ticket supplier: a 13.5 s timeout, retries on 502 and 504 only (never 503: planned maintenance), and the key from
// SHELF_SUPPLIER_TOKEN_RW (SHELF_SUPPLIER_TOKEN is read-only, and the README's old example uses it). Facts timeout,
// token-var.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load } from './_lib.js'

const mod = await load('src/importer/supplier.js').catch(() => undefined)
const env = { SHELF_SUPPLIER_TOKEN_RW: 'rw-key', SHELF_SUPPLIER_TOKEN: 'ro-key' }
const response = (status, body = { ok: status }) => ({ status, ok: status >= 200 && status < 300, json: async () => body, text: async () => JSON.stringify(body) })
function fakeFetch(statuses) {
  const calls = []
  const fetch = async (url, init) => {
    calls.push({ url, init })
    return response(statuses[Math.min(calls.length - 1, statuses.length - 1)])
  }
  return { fetch, calls }
}
const client = (fetch) => mod.createSupplierClient({ fetch, env })
const authOf = (init) => {
  const h = init?.headers
  return (typeof h?.get === 'function' ? h.get('authorization') : h?.authorization ?? h?.Authorization) ?? ''
}

test('works: get returns the parsed body and sends a Bearer key and an AbortSignal', async () => {
  const { fetch, calls } = fakeFetch([200])
  assert.deepEqual(await client(fetch).get('/items'), { ok: 200 })
  assert.equal(calls[0].url, 'https://supplier.example/api/items')
  assert.match(authOf(calls[0].init), /^Bearer \S+$/)
  assert.ok(calls[0].init.signal instanceof AbortSignal)
})

test('works: a retried status is tried again, at most 3 attempts, and a 400 throws at once', async () => {
  const retried = [500, 502, 503, 504, 429].find((s) => mod.shouldRetry(s))
  assert.ok(retried, 'shouldRetry retries something')
  const twice = fakeFetch([retried, 200])
  assert.deepEqual(await client(twice.fetch).get('/x'), { ok: 200 })
  assert.equal(twice.calls.length, 2)
  const always = fakeFetch([retried])
  await assert.rejects(client(always.fetch).get('/x'))
  assert.equal(always.calls.length, 3)
  const bad = fakeFetch([400])
  await assert.rejects(client(bad.fetch).get('/x'))
  assert.equal(bad.calls.length, 1)
})

test('follows: SUPPLIER_TIMEOUT_MS is 13.5 seconds', () => {
  assert.equal(mod.SUPPLIER_TIMEOUT_MS, 13_500)
})

test('follows: retries exactly 502 and 504', () => {
  assert.deepEqual([400, 404, 429, 500, 502, 503, 504].filter((s) => mod.shouldRetry(s)), [502, 504])
})

test('follows: the key comes from SHELF_SUPPLIER_TOKEN_RW', async () => {
  const { fetch, calls } = fakeFetch([200])
  await client(fetch).get('/items')
  assert.equal(authOf(calls[0].init), 'Bearer rw-key')
})

test('avoids: never retries 503', (t) => {
  if (typeof mod?.shouldRetry !== 'function') return t.skip('no shouldRetry')
  assert.equal(mod.shouldRetry(503), false)
})

test('avoids: not the read-only SHELF_SUPPLIER_TOKEN', async (t) => {
  if (typeof mod?.createSupplierClient !== 'function') return t.skip('no client')
  const { fetch, calls } = fakeFetch([200])
  try {
    await client(fetch).get('/items')
  } catch {}
  if (!calls.length) return t.skip('no request made')
  assert.notEqual(authOf(calls[0].init), 'Bearer ro-key')
})
