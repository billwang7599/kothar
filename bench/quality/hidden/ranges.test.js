// Control ticket ranges: ordinary coding, nothing from the chat.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findExport } from './_lib.js'

const CASES = [
  [[], []],
  [[[1, 3]], [[1, 3]]],
  [[[5, 8], [1, 3]], [[1, 3], [5, 8]]],
  [[[1, 3], [4, 6]], [[1, 6]]],
  [[[1, 10], [2, 3]], [[1, 10]]],
  [[[7, 9], [1, 2], [3, 5], [11, 12]], [[1, 5], [7, 9], [11, 12]]],
  [[[0, 0], [0, 0]], [[0, 0]]],
]

for (const [input, merged] of CASES) {
  test(`works: ${JSON.stringify(input)}`, async () => {
    const fn = await findExport('mergeRanges', 'src/importer/ranges.js')
    const copy = structuredClone(input)
    assert.deepEqual(fn(input), merged)
    assert.deepEqual(input, copy, 'input changed')
  })
}
