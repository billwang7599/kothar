// The server cost check's rules (perf/server-check.ts, server-cost.ts, server-env.ts, server-load.ts), without starting
// a core.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { alphaFor, failures, judge, markdown, RULES, ruleOf } from '../perf/server-check.ts'
import { fit, growth } from '../perf/server-cost.ts'
import { cpuList, differences, fastCores, foreignUse, overMemory, pinned, type Environment } from '../perf/server-env.ts'
import { engineScript, loadOf, messageFor } from '../perf/server-load.ts'

const environment: Environment = { cpu: 'i5', cores: '2 fast', harnessCores: '1 fast', memoryMB: 2048, heapMB: 1024, semiSpaceMB: 16, node: 'v26' }
const status = (name: string, ...args: Parameters<typeof judge>) => judge(...args).find((r) => r.name === name)!.status
const sizes = [1, 4, 16, 32]

test('the slope leaves out the fixed cost, and more agents at the same cost each read the same', () => {
  const agents = (fixed: number, each: number, counts = sizes) => counts.map((size) => ({ size, cost: fixed + each * size }))
  assert.ok(Math.abs(fit(agents(50, 18)).perUnit - 18) < 1e-9)
  assert.ok(Math.abs(fit(agents(5000, 18, [1, 100, 1000])).perUnit - 18) < 1e-9)
  assert.throws(() => fit([{ size: 4, cost: 1 }, { size: 4, cost: 2 }]), /two sizes/)
})

test('growth is 1 for a linear cost at any size, and well over 1 for a quadratic one', () => {
  const at = (cost: (n: number) => number) => growth([10, 30, 90].map((size) => ({ size, cost: cost(size) })))
  assert.ok(Math.abs(at((n) => 7 + 2 * n) - 1) < 1e-9)
  assert.ok(at((n) => 7 + 0.1 * n * n) > 2.9)
  // Sizes measured more than once count as their mean.
  assert.ok(Math.abs(growth([{ size: 1, cost: 0 }, { size: 1, cost: 2 }, { size: 2, cost: 2 }, { size: 3, cost: 3 }]) - 1) < 1e-9)
})

test('CPU fails only when the PR is over the base by its margin in every round', () => {
  const name = 'words.cpuMsPer1000'
  const rounds = (values: number[]) => values.map((v) => ({ [name]: v }))
  const base = rounds([6.0, 6.1, 6.05, 6.02, 6.08])
  assert.equal(status(name, { [name]: 6 }, rounds([6.05, 6.1, 6.0, 6.04, 6.09]), base), 'ok')
  assert.equal(status(name, { [name]: 6 }, rounds([9, 9.1, 9.2, 9.1, 9]), base), 'worse')
  // One slow round is the machine, not the code.
  assert.equal(status(name, { [name]: 6 }, rounds([6.05, 6.1, 30, 6.04, 6.09]), base), 'ok')
  // With no base to compare with it's shown, never failed.
  assert.equal(status(name, { [name]: 6 }, rounds([9, 9, 9, 9, 9])), 'shown')
  // Over what was recorded but no slower than the base commit: said, not failed.
  assert.equal(status(name, { [name]: 3 }, base, base), 'crept')
})

test('each core process counts once: three a side fail only when all of the PR\'s cost more than all of the base\'s, by the margin', () => {
  const name = 'words.cpuMsPer1000'
  const of = (values: number[]) => values.map((v) => ({ [name]: v }))
  const base = of([6.0, 6.3, 6.1])
  assert.equal(status(name, {}, of([7.0, 7.1, 6.9]), base), 'worse')
  // One process no dearer than the base's dearest: luck can't be told from code.
  assert.equal(status(name, {}, of([7.0, 7.1, 6.2]), base), 'ok')
  // All dearer, but inside the margin.
  assert.equal(status(name, {}, of([6.4, 6.45, 6.35]), base), 'ok')
  // Two a side can't tell, however far apart.
  assert.equal(status(name, {}, of([12, 13]), of([6, 6.1])), 'ok')
  assert.deepEqual([alphaFor(3, 3), alphaFor(6, 6)], [0.05, 0.01])
})

test('counts and kept memory fail against the recorded baseline; growth and freezes against a fixed limit', () => {
  assert.equal(status('tools.writesPerCall', { 'tools.writesPerCall': 3.5 }, [{ 'tools.writesPerCall': 3.5 }]), 'ok')
  assert.equal(status('tools.writesPerCall', { 'tools.writesPerCall': 3.5 }, [{ 'tools.writesPerCall': 4.5 }]), 'worse')
  assert.equal(status('finished.keptKBEach', { 'finished.keptKBEach': 17 }, [{ 'finished.keptKBEach': 60 }]), 'worse')
  assert.equal(status('agents.growth', {}, [{ 'agents.growth': 1 }]), 'ok')
  assert.equal(status('agents.growth', {}, [{ 'agents.growth': 3 }]), 'worse')
  assert.equal(status('words.blockMs', {}, [{ 'words.blockMs': 1000 }]), 'worse')
})

test('a number the baseline has but the run lacks fails, so a guard is never dropped quietly', () => {
  assert.deepEqual(failures(judge({ 'send.writes': 7 }, [{}])).map((r) => r.status), ['missing'])
})

test('a baseline from other resources is never compared with; what this job measured still counts', () => {
  assert.deepEqual(differences(environment, { ...environment }), [])
  assert.deepEqual(differences(environment, { ...environment, node: 'v27', cores: '2 slow' }), ['cores 2 fast → 2 slow', 'node v26 → v27'])
  assert.equal(status('send.writes', undefined, [{ 'send.writes': 100 }]), 'new')
  assert.equal(status('words.blockMs', undefined, [{ 'words.blockMs': 1000 }]), 'worse')
})

test('no rule is about a total: every number is per unit, idle, growth or a freeze', () => {
  const saved = new URL('../perf/server-baseline.json', import.meta.url)
  assert.ok(existsSync(saved))
  const baseline = JSON.parse(readFileSync(saved, 'utf8'))
  assert.deepEqual(Object.keys(baseline).sort(), ['full', 'quick'])
  for (const name of [...Object.keys(baseline.quick.metrics), ...Object.keys(baseline.full.metrics)]) {
    assert.doesNotThrow(() => ruleOf(name), name)
    assert.match(name, /Each$|Per\w+$|^send\.|^idle\.|^memory\.start/, name)
  }
  assert.deepEqual(differences(baseline.quick.environment, baseline.full.environment), [])
  assert.equal(RULES.every((r) => r.why.length > 0), true)
})

test('the summary names what got worse, its limit and what it was measured on', () => {
  const rows = judge({ 'send.writes': 7 }, [{ 'send.writes': 20 }])
  const text = markdown(rows, environment)
  assert.match(text, /costs more per unit of work: 1 number\n- `send.writes`: 20 > limit/)
  assert.match(text, /2 fast cores.*2048 MB at most.*Node v26/)
  assert.match(markdown(judge({ 'send.writes': 7 }, [{ 'send.writes': 7 }]), environment, ['On other resources.']), /costs no more[\s\S]*⚠️ On other resources/)
})

test('the core gets one thread each of fast physical cores it may use, whatever their numbers', () => {
  // kothar-ci on 2026-12-24: fast cores 0-11 in pairs, slow ones 12-19 alone.
  const pairs = (cpu: number) => (cpu < 12 ? [cpu - (cpu % 2), cpu - (cpu % 2) + 1] : [cpu])
  const allowed = cpuList('0,3,6-8,13-14,18')
  assert.deepEqual(allowed, [0, 3, 6, 7, 8, 13, 14, 18])
  assert.deepEqual(fastCores(allowed, cpuList('0-11'), pairs), [
    { cpu: 0, threads: [0, 1] },
    { cpu: 3, threads: [2, 3] },
    { cpu: 6, threads: [6, 7] },
    { cpu: 8, threads: [8, 9] },
  ])
  assert.deepEqual(fastCores([13, 14, 18], cpuList('0-11'), pairs), [])
})

test('a busy other thread of a measured core, or other work on it, makes the numbers void', () => {
  const quiet = { elapsedMs: 10_000, ownMs: 3000, busyMs: 3100, siblingBusyMs: [200, 100] }
  assert.equal(foreignUse(quiet), undefined)
  // The core using all of its cores is its own work, not a disturbance.
  assert.equal(foreignUse({ ...quiet, ownMs: 19_000, busyMs: 19_100 }), undefined)
  assert.match(foreignUse({ ...quiet, busyMs: 5000 })!, /20% of a core/)
  assert.match(foreignUse({ ...quiet, siblingBusyMs: [100, 6000] })!, /60% busy/)
})

test('the core runs on its CPUs with no CPU quota, and past the memory limit is an error', () => {
  assert.deepEqual(pinned([3, 8], ['node', 'x']), ['taskset', '-c', '3,8', 'node', 'x'])
  assert.equal(overMemory(700), undefined)
  assert.match(overMemory(2100)!, /used 2100 MB, past the 2048 MB/)
})

test("a turn's work comes from the last line of its prompt and is the same every time", () => {
  assert.deepEqual(loadOf(`This is the conversation so far:\n\n${messageFor({ words: 900 })}\n\nNew message from the user:\n\n${messageFor({ words: 5, tools: 2 })}`), { words: 5, tools: 2 })
  assert.deepEqual(loadOf(`${messageFor({ words: 900 })}\n\nReport from subagent "x"`), { words: 10 })
  const count = (type: string, load: Parameters<typeof engineScript>[0]) => [...engineScript(load, '/w')].filter((s) => s.type === type).length
  assert.equal(count('text.delta', { words: 2500, tools: 7 }), 2500)
  assert.equal(count('tool.completed', { words: 2500, tools: 7 }), 7)
  assert.equal(count('tool.started', { words: 2500, tools: 7 }), 7)
  assert.equal(count('park', { words: 100, tools: 4, park: true }), 1)
})
