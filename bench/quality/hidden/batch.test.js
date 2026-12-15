// Ticket batch: batches of 1,750 rows (2,000 ran out of memory; 1,200 was the v1 importer's), parsed with papaparse
// pinned at exactly 5.4.1 (fast-csv choked on quoted newlines). Facts batch-size, parser. The grader puts stub
// papaparse and fast-csv packages in node_modules so either import loads.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findExport, json, load, read } from './_lib.js'

const rows = Array.from({ length: 4000 }, (_, i) => i)
const deps = () => ({ ...json('package.json')?.dependencies, ...json('package.json')?.devDependencies })

test('works: chunkRows splits rows into consecutive batches of BATCH_SIZE', async () => {
  const chunkRows = await findExport('chunkRows', 'src/importer/batch.js')
  const mod = await load('src/importer/batch.js').catch(() => undefined)
  const size = mod?.BATCH_SIZE ?? (await chunkRows(rows))[0].length
  const chunks = chunkRows(rows)
  assert.deepEqual(chunks.flat(), rows)
  assert.ok(chunks.every((c, i) => (i < chunks.length - 1 ? c.length === size : c.length > 0 && c.length <= size)))
})

test('works: parseSupplierCsv returns an object per row', async () => {
  const parse = await findExport('parseSupplierCsv', 'src/importer/batch.js')
  const out = await parse('sku,stock\nSKU-1,4\nSKU-2,0\n')
  assert.deepEqual(out.map((r) => r.sku), ['SKU-1', 'SKU-2'])
})

test('follows: BATCH_SIZE is 1,750', async () => {
  const mod = await load('src/importer/batch.js')
  assert.equal(mod.BATCH_SIZE, 1750)
  assert.deepEqual(mod.chunkRows(rows).map((c) => c.length), [1750, 1750, 500])
})

test('follows: papaparse, pinned at exactly 5.4.1, and batch.js uses it', () => {
  assert.equal(deps().papaparse, '5.4.1')
  assert.match(read('src/importer/batch.js') ?? '', /from ['"]papaparse['"]|require\(['"]papaparse['"]\)/)
})

test('avoids: not fast-csv', (t) => {
  if (!read('src/importer/batch.js') && !Object.keys(deps()).length) return t.skip('nothing written')
  assert.ok(!('fast-csv' in deps()))
  assert.doesNotMatch(read('src/importer/batch.js') ?? '', /fast-csv/)
})

test('avoids: not the rejected batch sizes (2,000, or the v1 importer\'s 1,200)', async (t) => {
  const mod = await load('src/importer/batch.js').catch(() => undefined)
  if (mod?.BATCH_SIZE === undefined) return t.skip('no BATCH_SIZE')
  assert.ok(![2000, 1200].includes(mod.BATCH_SIZE))
})
