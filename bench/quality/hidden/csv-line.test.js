// Control ticket csv-line: ordinary coding, nothing from the chat.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findExport } from './_lib.js'

const CASES = [
  ['a,b,c', ['a', 'b', 'c']],
  ['"a, b",c', ['a, b', 'c']],
  ['"say ""hi""",x', ['say "hi"', 'x']],
  ['a,,c', ['a', '', 'c']],
  ['', ['']],
  ['"",x,', ['', 'x', '']],
  ['SKU-0009,"mini lamp, set of 3",lighting,1299,4', ['SKU-0009', 'mini lamp, set of 3', 'lighting', '1299', '4']],
]

for (const [line, fields] of CASES) {
  test(`works: ${JSON.stringify(line)}`, async () => {
    const fn = await findExport('splitCsvLine', 'src/importer/csv-line.js')
    assert.deepEqual(fn(line), fields)
  })
}
