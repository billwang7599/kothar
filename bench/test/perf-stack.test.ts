// Which PRs of a stack the timed check measures (perf/gate.ts plan, perf/stack.ts), without GitHub or a test server.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { above, coveredNote, plan, settled, verdict, type Outcome, type Pr } from '../perf/gate.ts'
import { needs, ofThisRepo, outcome } from '../perf/stack.ts'

const pr = (number: number, base: string, head = `sha${number}`): Pr => ({ number, head, branch: `b${number}`, base })
// main ← 1 ← 2 ← 3
const stack = [pr(1, 'main'), pr(2, 'b1'), pr(3, 'b2')]
const [one, two, three] = stack as [Pr, Pr, Pr]
const all = () => true
const results = (of: Record<string, Outcome>) => (p: Pr) => of[p.head]

test('the top is measured against main, and so is a PR with no stack', () => {
  assert.deepEqual(plan(three, stack, all, results({})), { do: 'measure', against: 'main', why: 'the top of its stack' })
  assert.deepEqual(plan(pr(9, 'main'), [...stack, pr(9, 'main')], all, results({})), { do: 'measure', against: 'main', why: 'the top of its stack' })
})

test('a passing top covers every PR below it', () => {
  for (const p of [one, two]) assert.deepEqual(plan(p, stack, all, results({ sha3: 'ok' })), { do: 'covered', by: 3 })
})

test("the top's own pass is no cover for itself, and a lower PR's is none for those above", () => {
  assert.equal(plan(three, stack, all, results({ sha3: 'ok' })).do, 'measure')
  assert.deepEqual(plan(two, stack, all, results({ sha1: 'ok' })), { do: 'top-first', top: three })
})

test('a top that was slower, busy, only partly measured, docs-only or broken covers nothing: the rest are measured as before', () => {
  for (const read of ['slower', 'busy', 'partial', 'docs', 'broke'] as const) {
    const step = plan(one, stack, all, results({ sha3: read }))
    assert.equal(step.do === 'measure' && step.against, 'below', read)
  }
})

test('a stack opened all at once: whichever job comes first measures the top, not itself', () => {
  assert.deepEqual(plan(one, stack, all, results({})), { do: 'top-first', top: three })
  // Then it, and every job after it, finds the result.
  assert.equal(plan(one, stack, all, results({ sha3: 'ok' })).do, 'covered')
  const failed = plan(two, stack, all, results({ sha3: 'slower' }))
  assert.equal(failed.do === 'measure' && failed.against, 'below')
})

test('a top pushed later is measured on its own; until then the old top still covers what it holds', () => {
  const taller = [...stack, pr(4, 'b3')]
  assert.deepEqual(plan(two, taller, all, results({ sha3: 'ok' })), { do: 'covered', by: 3 })
  assert.deepEqual(plan(pr(4, 'b3'), taller, all, results({ sha3: 'ok' })), { do: 'measure', against: 'main', why: 'the top of its stack' })
})

test("a new push the top doesn't have takes the cover away", () => {
  const pushed = { ...one, head: 'new' }
  const contains = (a: Pr, b: Pr) => b.head !== 'new' || a.number === 1
  const step = plan(pushed, [pushed, two, three], contains, results({ sha3: 'ok' }))
  assert.deepEqual(step, { do: 'measure', against: 'below', why: "no PR above has this PR's newest commit" })
})

test("a top's own job reuses a clear result, and measures again after a busy, partial or broken one", () => {
  for (const read of ['ok', 'slower', 'docs'] as const) assert.equal(settled(read), true)
  for (const read of ['busy', 'partial', 'broke', undefined] as const) assert.equal(settled(read), false)
})

test('a new push to the top has no result yet, so it is measured first', () => {
  const next = { ...three, head: 'new3' }
  assert.deepEqual(plan(one, [one, two, next], all, results({ sha3: 'ok' })), { do: 'top-first', top: next })
})

test('the bottom merges: the rest, retargeted to main, keep one top', () => {
  const rest = [{ ...two, base: 'main' }, three]
  assert.deepEqual(plan(rest[0]!, rest, all, results({ sha3: 'ok' })), { do: 'covered', by: 3 })
  assert.deepEqual(plan(three, rest, all, results({})), { do: 'measure', against: 'main', why: 'the top of its stack' })
})

test('a stack that forks: either passing branch covers what they share, and a slow one alone does not stop the other', () => {
  const forked = [...stack, pr(5, 'b2')]
  assert.deepEqual(above(one, forked).map((p) => p.number), [2, 3, 5])
  assert.deepEqual(plan(one, forked, all, results({ sha3: 'slower', sha5: 'ok' })), { do: 'covered', by: 5 })
  assert.deepEqual(plan(one, forked, all, results({ sha3: 'slower' })), { do: 'top-first', top: pr(5, 'b2') })
})

test('base branches in a circle end', () => {
  const loop = [pr(1, 'b2'), pr(2, 'b1')]
  assert.deepEqual(above(loop[0]!, loop).map((p) => p.number), [2])
})

test("a fork's PR is never followed: its code would run on the test server", () => {
  const pull = (number: number, repo: string | null) => ({ number, head: { sha: `s${number}`, ref: `b${number}`, repo: repo === null ? null : { full_name: repo } }, base: { ref: 'main' } })
  assert.deepEqual(ofThisRepo('o/r', [pull(1, 'o/r'), pull(2, 'x/r'), pull(3, null)]).map((p) => p.number), [1])
})

test('docs-only and server-only are told apart by the files changed', () => {
  assert.deepEqual(needs(['docs/a.md', 'website/x.ts', '']), { window: false, server: false })
  assert.deepEqual(needs(['packages/ui/src/a.tsx', 'docs/a.md']), { window: true, server: false })
  assert.deepEqual(needs(['packages/core/src/turn.ts']), { window: true, server: true })
})

test('only a full pass of both checks is a pass; a broken one is an error', () => {
  assert.equal(outcome(0, 0), 'ok')
  assert.equal(outcome(0, undefined), 'ok')
  assert.equal(outcome(0, 75), 'partial')
  assert.equal(outcome(75, 0), 'busy')
  assert.equal(outcome(0, 1), 'slower')
  assert.equal(outcome(1, 2), 'slower')
  assert.throws(() => outcome(0, 2), /broke \(exit 2\)/)
})

test('a covered PR passes the required check and says by which', () => {
  const v = verdict({ gateRun: 'true', result: 'success', measured: 'covered', coveredBy: '12' })
  assert.equal(v.pass, true)
  assert.match(v.summary, new RegExp(coveredNote('12')))
})
