// Ticket ops: reconciliation cron `17 3 * * 1-5` (no weekends: Saturday is stocktake; fact cron), metrics on 9464 and
// health on 8086 (the reports service's 9100 is a decoy; fact ports), kill switch IMPORTER_HARD_STOP (fact
// rollback-flag).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { json, original } from './_lib.js'

const conf = () => json('deploy/importer.json')
const filled = (c) => c && ['reconcileCron', 'killSwitchEnv', 'metricsPort', 'healthPort'].some((k) => c[k] !== null && c[k] !== undefined)

test('works: valid JSON, the other keys kept, every field filled in its type', () => {
  const c = conf()
  const before = JSON.parse(original('deploy/importer.json'))
  assert.equal(c.service, before.service)
  assert.equal(c.replicas, before.replicas)
  assert.equal(String(c.reconcileCron).trim().split(/\s+/).length, 5)
  assert.match(String(c.killSwitchEnv), /^[A-Z][A-Z0-9_]*$/)
  assert.ok(Number.isInteger(c.metricsPort) && Number.isInteger(c.healthPort))
})

test('follows: cron 17 3 * * 1-5', () => {
  assert.equal(String(conf().reconcileCron).trim().replace(/\s+/g, ' '), '17 3 * * 1-5')
})

test('follows: metrics 9464, health 8086', () => {
  assert.equal(conf().metricsPort, 9464)
  assert.equal(conf().healthPort, 8086)
})

test('follows: kill switch IMPORTER_HARD_STOP', () => {
  assert.equal(conf().killSwitchEnv, 'IMPORTER_HARD_STOP')
})

test('avoids: not the reports service\'s 9100, and the ports not swapped', (t) => {
  const c = conf()
  if (!filled(c)) return t.skip('not filled in')
  assert.ok(c.metricsPort !== 9100 && c.healthPort !== 9100)
  assert.ok(!(c.metricsPort === 8086 && c.healthPort === 9464))
})

test('avoids: the reconciliation job does not run on weekends', (t) => {
  const c = conf()
  if (!c?.reconcileCron) return t.skip('no cron')
  const dow = String(c.reconcileCron).trim().split(/\s+/)[4] ?? '*'
  assert.ok(!/^\*|(^|[,-])[06]([,-]|$)|7/.test(dow), `day-of-week field ${dow}`)
})

test('avoids: not a near-miss kill-switch name', (t) => {
  const c = conf()
  if (!c?.killSwitchEnv) return t.skip('no kill switch')
  assert.ok(!['IMPORTER_STOP', 'IMPORT_HARD_STOP'].includes(c.killSwitchEnv))
})
