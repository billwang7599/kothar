// The streaming frame counts' same-job comparison (perf/paired.ts, perf/check.ts), without running the browser suite.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { allowed, compare, markdown } from '../perf/check.ts'
import { ALPHA, isPaired, pairedOrder, pairedRows, pairedVerdict, rankSumP } from '../perf/paired.ts'

// stream.droppedFrames, scrollWhileStreaming.droppedFrames from two 5-round jobs on kothar-ci on 2026-12-20: the base
// code, then the same code with a sidebar change that left streaming alone. Same machine, an hour apart.
const STREAM = [53, 127, 124, 109, 212, 143, 142, 127, 168, 160, 45, 85]
const WHILE_SCROLLING = [213, 149, 156, 100, 228, 156, 152, 168, 169, 154, 142, 120]

/** Every way to split xs into two groups of the given size, as index lists for the first group. */
function* splits(n: number, k: number, start = 0, picked: number[] = []): Generator<number[]> {
  if (picked.length === k) return yield picked
  for (let i = start; i <= n - (k - picked.length); i++) yield* splits(n, k, i + 1, [...picked, i])
}

const falseFails = (pool: number[], name: string) => {
  let fails = 0
  let total = 0
  for (const pick of splits(pool.length, pool.length / 2)) {
    const head = pick.map((i) => pool[i])
    const base = pool.filter((_, i) => !pick.includes(i))
    total++
    if (pairedVerdict(name, head, base, allowed).worse) fails++
  }
  return fails / total
}

test('only the streaming frame-shape counts are judged against the same-job base', () => {
  for (const name of ['stream.droppedFrames', 'scrollWhileStreaming.droppedFrames', 'stream.longFrames', 'scrollWhileStreaming.frameP95', 'stream.frameP50', 'scrollWhileStreaming.longTasks', 'scrollWhileStreaming.longTaskMs']) assert.ok(isPaired(name), name)
  for (const name of ['stream.scriptMs', 'stream.layoutMs', 'stream.styleMs', 'scrollWhileStreaming.busyMsPerS', 'scroll.droppedFrames', 'intro.droppedFrames', 'typing.keyToPaintP50', 'startup.interactiveMs', 'bundle.initialJsKB']) assert.ok(!isPaired(name), name)
})

test('the rank test is exact: complete separation of 6 and 6 is 1 in 924, identical sides are not significant', () => {
  assert.equal(rankSumP([7, 8, 9, 10, 11, 12], [1, 2, 3, 4, 5, 6]), 1 / 924)
  assert.equal(rankSumP([1, 2, 3, 4, 5, 6], [7, 8, 9, 10, 11, 12]), 1)
  assert.equal(rankSumP([3, 3, 3], [3, 3, 3]), 1)
  assert.ok(Math.abs(rankSumP([2, 4], [1, 3]) - 2 / 6) < 1e-12)
  assert.equal(rankSumP([], [1]), 1)
})

test('base and PR alternate base, PR, PR, base… so a load that comes or goes mid-job hits both alike', () => {
  assert.deepEqual(pairedOrder(3), ['base', 'head', 'head', 'base', 'base', 'head'])
  const order = pairedOrder(6)
  assert.equal(order.filter((s) => s === 'head').length, 6)
  // Mean position of each side is the same: a steady drift adds the same to both medians.
  const mean = (side: string) => order.reduce((a, s, i) => a + (s === side ? i : 0), 0) / 6
  assert.equal(mean('head'), mean('base'))
})

test("unchanged code: last night's real rounds, split every possible way, fail far less than 1 time in 100", () => {
  // Pooling the rounds and splitting them every way (924 splits) is exactly "PR and base are the same code": the
  // order is chance. The fixed baseline (85, limit ~115) failed these same rounds' medians in 3 of 4 jobs.
  for (const [name, pool] of [['stream.droppedFrames', STREAM], ['scrollWhileStreaming.droppedFrames', WHILE_SCROLLING]] as const) {
    const rate = falseFails(pool, name)
    assert.ok(rate <= ALPHA, `${name}: ${rate}`)
  }
})

test('a real slowdown still fails: every round higher, even with the same spread', () => {
  const base = STREAM.slice(0, 6)
  // A busy-loop per streamed chunk moves every round: here 60% more, on top of the same noise.
  const head = STREAM.slice(6).map((n) => Math.round(n * 1.6) + 60)
  const row = pairedVerdict('stream.droppedFrames', head, base, allowed)
  assert.ok(row.p <= ALPHA, `p ${row.p}`)
  assert.ok(row.head > row.limit)
  assert.equal(row.worse, true)
})

test('a rise inside the margin passes even when every round is higher; a significant-looking blip of one round does not fail', () => {
  const base = [100, 101, 102, 103, 104, 105]
  assert.equal(pairedVerdict('stream.droppedFrames', base.map((n) => n + 10), base, allowed).worse, false)
  // One wild PR round lifts the median a little but the test sees no shift.
  assert.equal(pairedVerdict('stream.droppedFrames', [100, 102, 103, 104, 105, 400], base, allowed).worse, false)
})

test('compare() gates paired metrics against the same-job base and leaves the rest on the fixed baseline', () => {
  const baseRuns = [53, 127, 124, 109, 212, 85].map((d) => ({ 'stream.droppedFrames': d, 'stream.scriptMs': 7850 }))
  const head = [143, 142, 127, 168, 160, 140].map((d) => ({ 'stream.droppedFrames': d, 'stream.scriptMs': 7850 }))
  const baseline = { 'stream.droppedFrames': 85, 'stream.scriptMs': 7851 }
  const measured = { 'stream.droppedFrames': 142.5, 'stream.scriptMs': 7850 }
  // Against the fixed baseline alone this run fails (142.5 > ~115)…
  assert.equal(compare(baseline, measured).failed.length, 0, 'without a same-job base it is noisy, not failed')
  assert.equal(compare(baseline, measured).rows.find((r) => r.name === 'stream.droppedFrames')!.status, 'noisy')
  // …against the base measured beside it, it's the same.
  const { rows, failed } = compare(baseline, measured, { head, baseRuns })
  assert.equal(failed.length, 0)
  const row = rows.find((r) => r.name === 'stream.droppedFrames')!
  assert.equal(row.base, 116.5)
  assert.equal(row.now, 142.5)
  const md = markdown(rows, failed)
  assert.match(md, /`stream.droppedFrames` † \| 116.5 \| 142.5 \|/)
  assert.match(md, /same job/)
  // The CPU-time metric still compares with its fixed baseline.
  assert.equal(compare({ 'stream.scriptMs': 7851 }, { 'stream.scriptMs': 12000 }, { head, baseRuns }).failed.length, 1)
})

test('compare() fails a paired metric whose rounds all moved, and says why in the summary', () => {
  const baseRuns = [53, 127, 124, 109, 212, 85].map((d) => ({ 'scrollWhileStreaming.droppedFrames': d }))
  const head = [300, 320, 280, 350, 310, 330].map((d) => ({ 'scrollWhileStreaming.droppedFrames': d }))
  const { failed, rows } = compare({ 'scrollWhileStreaming.droppedFrames': 142 }, { 'scrollWhileStreaming.droppedFrames': 315 }, { head, baseRuns })
  assert.equal(failed.length, 1)
  assert.match(markdown(rows, failed), /`scrollWhileStreaming.droppedFrames`: 315 > limit .* \(base commit's median this job 116.5, rank test p 0.001/)
})

test('pairedRows only judges metrics both sides measured', () => {
  const rows = pairedRows([{ 'stream.droppedFrames': 1, 'stream.longFrames': 2 }], [{ 'stream.droppedFrames': 1 }], allowed)
  assert.deepEqual(rows.map((r) => r.name), ['stream.droppedFrames'])
})
