// The perf ratchet's rules (perf/check.ts), without running the browser suite.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { allowed, compare, MARGINS, ratchet } from '../perf/check.ts'

test('a metric over its margin fails; within it passes', () => {
  const limit = allowed('scroll.frameP95', 33.3)
  assert.ok(limit > 33.3)
  assert.equal(compare({ 'scroll.frameP95': 33.3 }, { 'scroll.frameP95': limit }).failed.length, 0)
  assert.equal(compare({ 'scroll.frameP95': 33.3 }, { 'scroll.frameP95': limit + 0.1 }).failed.length, 1)
})

test('drift may not grow past a pixel of rounding', () => {
  assert.equal(compare({ 'scroll.driftPx': 0 }, { 'scroll.driftPx': 1 }).failed.length, 0)
  assert.equal(compare({ 'scroll.driftPx': 0 }, { 'scroll.driftPx': 2 }).failed.length, 1)
})

test('bundle bytes have no fractional slack', () => {
  assert.equal(compare({ 'bundle.initialJsKB': 100 }, { 'bundle.initialJsKB': 100.6 }).failed.length, 1)
})

test('a metric the baseline has but the run lacks fails, so a guard is never dropped quietly', () => {
  const { failed } = compare({ 'idle.heapMB': 40 }, {})
  assert.deepEqual(failed.map((r) => r.status), ['missing'])
})

test('update lowers what improved past its margin, keeps noise and what got worse, adds new metrics, never raises', () => {
  // scroll.layouts: 20% or 5, so 200 may move to 160 but not to 170.
  const next = ratchet({ 'scroll.layouts': 200, 'stream.layouts': 200, 'typing.layouts': 200 }, { 'scroll.layouts': 150, 'stream.layouts': 170, 'typing.layouts': 230, 'idle.heapMB': 15 })
  assert.deepEqual(next, { 'scroll.layouts': 150, 'stream.layouts': 200, 'typing.layouts': 200, 'idle.heapMB': 15 })
})

test('every metric in baseline.json has a margin rule of its own, not the default', () => {
  const { metrics } = JSON.parse(readFileSync(new URL('../perf/baseline.json', import.meta.url), 'utf8'))
  const unmatched = Object.keys(metrics).filter((name) => !MARGINS.some((m) => m.test.test(name)))
  assert.deepEqual(unmatched, [])
})
