// The perf ratchet's rules (perf/check.ts), without running the browser suite.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { allowed, busyMarkdown, compare, confirm, MARGINS, markdown, ratchet, scenarioOf } from '../perf/check.ts'

test('the PR summary lists what got slower first, then every metric against its baseline', () => {
  const { rows, failed } = compare({ 'scroll.frameP95': 33.3, 'idle.heapMB': 40 }, { 'scroll.frameP95': 80, 'idle.heapMB': 30 })
  const md = markdown(rows, failed)
  assert.match(md, /Slower than the baseline: 1 metric\n/)
  assert.match(md, /- `scroll.frameP95`: 80 > limit 50.3 \(baseline 33.3/)
  assert.match(md, /\| `idle.heapMB` \| 40 \| 30 \| 42 \| ⬇️ better \|/)
  assert.match(md, /\| `scroll.frameP95` \| 33.3 \| 80 \| 50.3 \| ❌ worse \|/)
  assert.match(markdown(...Object.values(compare({ 'idle.heapMB': 40 }, { 'idle.heapMB': 40 })) as [any, any]), /No metric worse than the baseline/)
})

test('a busy machine is reported as not measured, not as a slowdown', () => {
  const md = busyMarkdown('machine too busy to measure')
  assert.match(md, /Not measured/)
  assert.doesNotMatch(md, /Slower/)
})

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

test('extension processes: an idle one left running fails at once; first use, size and calls get their margins', () => {
  assert.equal(allowed('extensions.leftRunning', 0), 0)
  assert.equal(compare({ 'extensions.leftRunning': 0 }, { 'extensions.leftRunning': 1 }).failed.length, 1)
  assert.equal(compare({ 'extensions.idleBusyMsPerS': 0 }, { 'extensions.idleBusyMsPerS': 6.7 }).failed.length, 0)
  assert.equal(compare({ 'extensions.idleBusyMsPerS': 0 }, { 'extensions.idleBusyMsPerS': 10 }).failed.length, 1)
  assert.ok(allowed('extensions.firstUseMs', 38.8) < 60)
  assert.ok(allowed('extensions.idleProcessMB', 61.2) < 70)
  assert.ok(allowed('extensions.callUs', 52.5) < 1000)
})

test('a slowdown has to show twice: over once is noise, over both times fails', () => {
  const base = { 'scroll.droppedFrames': 23, 'scroll.layoutMs': 500, 'startup.interactiveMs': 356 }
  const first = compare(base, { 'scroll.droppedFrames': 33, 'scroll.layoutMs': 520, 'startup.interactiveMs': 951 })
  const second = compare(base, { 'scroll.droppedFrames': 24, 'scroll.layoutMs': 700, 'startup.interactiveMs': 940 })
  const { rows, failed } = confirm(first, second, ['scroll', 'startup'])
  assert.deepEqual(failed.map((r) => r.name), ['startup.interactiveMs'])
  assert.equal(rows.find((r) => r.name === 'scroll.droppedFrames')?.status, 'noise')
  assert.equal(rows.find((r) => r.name === 'scroll.droppedFrames')?.now, 24)
  // Over only the second time is noise too.
  assert.equal(rows.find((r) => r.name === 'scroll.layoutMs')?.status, 'noise')
  assert.match(markdown(rows, failed), /⚠️ over once, not twice/)
})

test('the streaming frame counts keep their first result: judged against a same-job base, never one run again', () => {
  const base = { 'stream.droppedFrames': 85, 'stream.scriptMs': 1000 }
  const first = compare(base, { 'stream.droppedFrames': 157, 'stream.scriptMs': 1500 })
  const second = compare(base, { 'stream.droppedFrames': 90, 'stream.scriptMs': 1490 })
  const { rows, failed } = confirm(first, second, ['stream'])
  assert.equal(rows.find((r) => r.name === 'stream.droppedFrames')?.status, 'noisy')
  assert.equal(rows.find((r) => r.name === 'stream.droppedFrames')?.now, 157)
  assert.deepEqual(failed.map((r) => r.name), ['stream.scriptMs'])
})

test('metrics of scenarios that were not measured again keep their first result', () => {
  const base = { 'bundle.initialJsKB': 100, 'idle.heapMB': 40 }
  const first = compare(base, { 'bundle.initialJsKB': 101, 'idle.heapMB': 30 })
  const { failed } = confirm(first, compare(base, {}), [])
  assert.deepEqual(failed.map((r) => r.name), ['bundle.initialJsKB'])
  assert.equal(scenarioOf('scrollWhileStreaming.driftPx'), 'stream')
})
