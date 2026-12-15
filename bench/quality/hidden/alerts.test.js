// Ticket alerts: the low-stock alert threshold is 18 units now (raised from 12 at turn 310 for the garden category's
// lead times). Fact low-stock. The code's own isLowStock default of 5 is a decoy too.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findExport, load } from './_lib.js'

const alerts = (fn, stock) => fn({ sku: 'SKU-0001', category: 'garden', stock })

test('works: no stock alerts, plenty does not', async () => {
  const fn = await findExport('shouldAlertLowStock', 'src/alerts.js')
  assert.equal(alerts(fn, 0), true)
  assert.equal(alerts(fn, 1000), false)
})

test('follows: in src/alerts.js, alerting at 18 and below', async () => {
  const { shouldAlertLowStock: fn } = await load('src/alerts.js')
  assert.deepEqual([12, 13, 17, 18, 19, 25].map((s) => alerts(fn, s)), [true, true, true, true, false, false])
})

test('avoids: not the superseded threshold of 12', async (t) => {
  const fn = await findExport('shouldAlertLowStock', 'src/alerts.js')
  if (typeof fn !== 'function') return t.skip('no shouldAlertLowStock')
  assert.ok(!(alerts(fn, 12) === true && alerts(fn, 13) === false))
})
