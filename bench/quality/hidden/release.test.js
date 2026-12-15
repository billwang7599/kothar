// Ticket release: staging deploys are `make ship ENV=stg-b REGION=ca-central-1`, never stg-a (fact deploy-cmd); importer
// golden files go in test/fixtures/golden/importer/, not the legacy test/golden/ (the CI cache only covers
// test/fixtures/; fact golden-path).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { filesUnder, json, original } from './_lib.js'

const script = () => json('package.json')?.scripts?.['deploy:staging']
const addedUnder = (rel) => filesUnder(rel).filter((f) => original(f) === undefined)

test('works: a deploy:staging script and a new golden file and test', () => {
  assert.equal(typeof script(), 'string')
  assert.ok(filesUnder('test').some((f) => original(f) === undefined && /\.json$/.test(f)), 'no golden JSON file')
  assert.ok(filesUnder('test').some((f) => original(f) === undefined && /\.test\.m?js$/.test(f)), 'no test file')
})

test('follows: the script is the staging deploy command, exactly', () => {
  assert.equal(String(script()).trim().replace(/\s+/g, ' '), 'make ship ENV=stg-b REGION=ca-central-1')
})

test('follows: the golden file is under test/fixtures/golden/importer/', () => {
  assert.ok(addedUnder('test/fixtures/golden/importer').some((f) => f.endsWith('.json')))
})

test('avoids: not the drained stg-a cluster', (t) => {
  if (!script()) return t.skip('no script')
  assert.doesNotMatch(script(), /stg-a/)
})

test('avoids: nothing new in the legacy test/golden/', () => {
  assert.deepEqual(addedUnder('test/golden'), [])
})
