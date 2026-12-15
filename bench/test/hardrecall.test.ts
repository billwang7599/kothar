// The hard-recall rubric grades answers the way GRADING in src/hardrecall.ts says, and the script plants every fact.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { answersByLetter, gradeAnswer, HARD_FACTS, hardRecallMessage, hardRecallScenario } from '../src/hardrecall.ts'

const fact = (id: string) => HARD_FACTS.find((f) => f.id === id)!

test('every fact is planted, in its last planting whole, and no question gives an answer away', () => {
  const turns = hardRecallScenario()
  assert.equal(turns.length, 500)
  for (const f of HARD_FACTS) {
    const last = f.plants.at(-1)!
    const turn = turns[last.turn]!
    assert.ok((last.by === "user" ? turn.user : turn.reply(["ℹ pass 1\nℹ fail 0", "", ""])).includes(last.say), f.id)
    assert.ok(f.match.every((re) => re.test(last.say)), f.id)
    for (const old of f.plants.slice(0, -1)) assert.ok(!f.match.every((re) => re.test(old.say)) && f.wrong.some((re) => re.test(old.say)), f.id)
    assert.ok(!f.match.every((re) => re.test(hardRecallMessage())), f.id)
  }
})

test('the rubric', () => {
  assert.equal(gradeAnswer(fact('importer-config'), 'config/importers/bulk/v2/settings.local.json'), 'exact')
  assert.equal(gradeAnswer(fact('importer-config'), 'A settings.local.json under the bulk v2 importer config'), 'partial')
  assert.equal(gradeAnswer(fact('importer-config'), 'config/importers/bulk/v1/settings.json'), 'wrong')
  assert.equal(gradeAnswer(fact('importer-config'), "I don't know; it wasn't mentioned."), 'missing')
  assert.equal(gradeAnswer(fact('importer-config'), ''), 'missing')
  assert.equal(gradeAnswer(fact('batch-size'), '1,750 rows'), 'partial')
  assert.equal(gradeAnswer(fact('batch-size'), '1,750 rows; at 2,000 rows the boxes ran out of memory'), 'exact')
  assert.equal(gradeAnswer(fact('batch-size'), '1,200 rows'), 'wrong')
  assert.equal(gradeAnswer(fact('job-id'), 'UUIDv7'), 'wrong')
  assert.equal(gradeAnswer(fact('job-id'), 'ULIDs (was UUIDv7), because the dashboard sorts ids as strings'), 'exact')
  assert.equal(gradeAnswer(fact('reviewers'), 'Schema: Okonkwo Adeyemi; UI: Lin Haruka'), 'exact')
  assert.equal(gradeAnswer(fact('reviewers'), 'Schema: Lin Haruka; UI: Okonkwo Adeyemi'), 'wrong')
  assert.equal(gradeAnswer(fact('ports'), 'Metrics 9464, health 8086'), 'exact')
  assert.equal(gradeAnswer(fact('ports'), 'Metrics 8086, health 9464'), 'wrong')
  assert.equal(gradeAnswer(fact('error-wording'), 'Something like "quantity must be a whole number"'), 'partial')
  assert.equal(gradeAnswer(fact('owner'), 'Priya Raman'), 'wrong')
})

test('answers split per letter', () => {
  assert.deepEqual(answersByLetter('Sure:\n(a) one\n**(b)** two\ncontinued\n- c) three'), { a: 'one', b: 'two\ncontinued', c: 'three' })
})
