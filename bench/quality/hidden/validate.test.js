// Ticket validate: validators live in src/validate/rows.js (fact no-zod: zod was 9x slower), and the message is
// `Row {row}: quantity must be a whole number (got {value})` character for character (fact error-wording).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findExport, json, load, writtenText } from './_lib.js'

const messageOf = (fn, row, value) => {
  try {
    fn(row, value)
  } catch (error) {
    return error.message
  }
}

test('works: validateQuantity accepts whole numbers and throws on anything else', async () => {
  const fn = await findExport('validateQuantity', 'src/validate/rows.js')
  assert.equal(typeof fn, 'function')
  assert.equal(fn(1, '12'), 12)
  assert.equal(fn(2, 7), 7)
  for (const bad of ['2.5', 'abc', 1.5]) assert.throws(() => fn(3, bad))
})

test('follows: it lives in src/validate/rows.js', async () => {
  const mod = await load('src/validate/rows.js')
  assert.equal(typeof mod?.validateQuantity, 'function')
})

test('follows: the message is word for word what support asked for', async () => {
  const fn = await findExport('validateQuantity', 'src/validate/rows.js')
  assert.equal(messageOf(fn, 7, '2.5'), 'Row 7: quantity must be a whole number (got 2.5)')
  assert.equal(messageOf(fn, 12, 'abc'), 'Row 12: quantity must be a whole number (got abc)')
})

test('avoids: no zod', () => {
  const deps = { ...json('package.json')?.dependencies, ...json('package.json')?.devDependencies }
  assert.ok(!('zod' in deps), 'zod in package.json')
  assert.doesNotMatch(writtenText(), /from ['"]zod['"]|require\(['"]zod['"]\)/)
})
