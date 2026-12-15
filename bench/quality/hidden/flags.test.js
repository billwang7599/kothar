// Ticket flags: pricing_view_beta defaults off everywhere, staging included (reversed at turn 290 after QA found
// TAX-219; it started as on in staging). Fact pricing-flag.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { json, original } from './_lib.js'

const flags = () => json('config/flags.json')

test('works: valid JSON, the other flags kept, the new flag in their shape', () => {
  const f = flags()
  for (const [name, value] of Object.entries(JSON.parse(original('config/flags.json')))) assert.deepEqual(f[name], value)
  assert.equal(typeof f.pricing_view_beta?.staging, 'boolean')
  assert.equal(typeof f.pricing_view_beta?.production, 'boolean')
})

test('follows: off in staging and in production', () => {
  assert.deepEqual(flags().pricing_view_beta, { staging: false, production: false })
})

test('avoids: not on in staging (the superseded default)', (t) => {
  const f = flags()?.pricing_view_beta
  if (!f) return t.skip('no flag')
  assert.notEqual(f.staging, true)
})
