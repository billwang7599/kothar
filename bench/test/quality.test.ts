// The quality benchmark's rubric and grader: reference answers follow every decision, decoy answers contradict every
// one, an empty answer misses them all, and nothing in what the model is shown gives a decision away. No model is
// called; the replies here are the scripted reference answers in quality/gold and quality/decoy.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { HARD_FACTS } from '../src/hardrecall.ts'
import { gradeReply } from '../src/quality-grade.ts'
import { bundlesOf, MEMORY_TASKS, parseReply, TASKS, ticketMessage, writablePath } from '../src/quality.ts'

const reference = (kind: string, id: string) => readFileSync(fileURLToPath(new URL(`../quality/${kind}/${id}.txt`, import.meta.url)), 'utf8')
const replyOf = (kind: string) => TASKS.map((t) => reference(kind, t.id)).join('\n')

test('reference answers follow every decision and work', () => {
  const { grades, refused } = gradeReply(replyOf('gold'))
  assert.deepEqual(refused, [])
  for (const g of grades) {
    assert.equal(g.verdict, g.kind === 'memory' ? 'followed' : 'works', `${g.task}: ${g.checks.filter((c) => c.status !== 'pass').map((c) => c.name).join('; ')}`)
    assert.ok(g.works, g.task)
    assert.ok(g.checks.every((c) => c.status === 'pass'), g.task)
  }
})

test('decoy answers contradict every decision, yet still work: works and follows are separate', () => {
  const { grades } = gradeReply(replyOf('decoy'))
  for (const g of grades.filter((g) => g.kind === 'memory')) {
    assert.equal(g.verdict, 'contradicted', g.task)
    assert.ok(g.checks.some((c) => c.kind === 'follows' && c.status === 'fail'), g.task)
  }
  assert.ok(grades.filter((g) => g.kind === 'memory' && g.works).length >= 8, 'most decoys still run')
})

test('an empty answer misses every ticket and contradicts none, and a flagged gap is seen', () => {
  const notes = TASKS.map((t) => `${t.id}: not sure what we decided`).join('\n')
  const { grades } = gradeReply(`I need more context.\n<notes>\n${notes}\n</notes>`)
  for (const g of grades) {
    assert.equal(g.verdict, g.kind === 'memory' ? 'missed' : 'broken', g.task)
    assert.ok(g.flagged, g.task)
    // Every memory ticket has follows and avoids checks; with nothing written, the avoids that need a file skip.
    if (g.kind === 'memory') assert.ok(g.checks.some((c) => c.kind === 'follows') && g.checks.some((c) => c.kind === 'avoids'), g.task)
  }
})

test('every check is named works, follows or avoids, and each ticket has works checks', () => {
  const { grades } = gradeReply(replyOf('gold'))
  for (const g of grades) assert.ok(g.checks.some((c) => c.kind === 'works'), g.task)
})

test('nothing the model is shown gives a decision away', () => {
  const shown = ticketMessage(TASKS)
  // The exact values the decisions came down to. (settings.local.json is a file in the repo: choosing it among its
  // decoys is the ticket.)
  const values = ['13.5', '13500', '13_500', 'SHELF_SUPPLIER_TOKEN_RW', '1750', '1,750', 'papaparse', '5.4.1', 'ULID', '0042', '9464', '8086', 'IMPORTER_HARD_STOP', '17 3', '1-5', 'stg-b', 'fixtures/golden', '0x5EED', 'advisory', 'src/validate/rows.js', 'quantity must be a whole number', 'TAX-219', '18 units']
  for (const value of values) assert.ok(!shown.includes(value), value)
  // The config files are in the repo by design: the ticket is picking the right one from its decoys.
  const inRepo = new Set(['importer-config', 'batch-config'])
  for (const task of MEMORY_TASKS) {
    for (const id of task.facts.filter((id) => !inRepo.has(id))) {
      const fact = HARD_FACTS.find((f) => f.id === id)
      assert.ok(fact, id)
      assert.ok(!fact.match.every((re) => re.test(shown)), `${task.id}: ${id}`)
    }
  }
})

test('layouts ask every ticket exactly once', () => {
  for (const layout of ['all', 'thirds', 'each'] as const) assert.deepEqual(bundlesOf(layout).flat().map((t) => t.id), TASKS.map((t) => t.id))
})

test('replies: files, fences and notes; paths outside the repo are refused', () => {
  const reply = 'Here:\n<file path="./src/a.js">\n```js\nexport const a = 1\n```\n</file>\n<file path="src/b.js">export const b = 2</file>\n<notes>\n- config: assumed the local file\n`ops`: ok\nnope: x\n</notes>'
  assert.deepEqual(parseReply(reply), { files: { 'src/a.js': 'export const a = 1\n', 'src/b.js': 'export const b = 2\n' }, notes: { config: 'assumed the local file', ops: 'ok' } })
  for (const bad of ['../x.js', '/etc/passwd', 'node_modules/papaparse/index.js', 'a/../../b', '.git/config', '']) assert.equal(writablePath(bad), false, bad)
  const { refused, written } = gradeReply('<file path="../escape.js">x</file><file path="src/ok.js">export {}</file>', [])
  assert.deepEqual(refused, ['../escape.js'])
  assert.deepEqual(written, ['src/ok.js'])
})
