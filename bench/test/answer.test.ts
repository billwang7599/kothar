// The answer step reads tool calls the ways models write them, and a repeat of an answer is its own recording.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseCalls } from '../src/answer.ts'
import { keyOf } from '../src/model-cache.ts'

// Tags built from parts, so this file holds no literal tool-call markup.
const tag = (name: string, ns = '') => ({ open: (attr: string) => `<${ns}${name} name="${attr}">`, close: `</${ns}${name}>` })
const NS = ['ant', 'ml:'].join('')

test('tool calls by text, in each form models use, and an answer is not one', () => {
  const calls = [{ name: 'search', input: { query: 'zod' } }, { name: 'zoom', input: { id: 320, n: 32 } }]
  assert.deepEqual(parseCalls('search {"query": "zod"}\nzoom {"id": 320, "n": 32}'), calls)
  const invoke = tag('invoke')
  assert.deepEqual(parseCalls(`${invoke.open('search')}{"query": "zod"}${invoke.close}\n${invoke.open('zoom')}{"id": 320, "n": 32}${invoke.close}`), calls)
  assert.deepEqual(parseCalls(`<${NS}search {"query": "zod"}\n\`zoom(320, 32)\``), calls)

  // A tag per input, namespaced or not; a block whose opening tag was lost is named by its inputs.
  const inv = tag('invoke', NS)
  const param = tag('parameter', NS)
  const plain = tag('parameter')
  const tagged =
    `\n${param.open('query')}zod${param.close}\n${inv.close}\n` +
    `${invoke.open('zoom')}\n${plain.open('id')}320${plain.close}\n${plain.open('n')}32${plain.close}\n${invoke.close}\n`
  assert.deepEqual(parseCalls(tagged), calls)

  assert.equal(parseCalls('**(a)** `config/importers/bulk/v2/settings.local.json`'), undefined)
  assert.equal(parseCalls('search {"query": "zod"}\nAnd the answer is 42.'), undefined)
  assert.equal(parseCalls(''), undefined)
})

test('a repeat keys apart from the first answer, which keys as it always did', () => {
  const request = { model: 'm', system: 's', prompt: 'p' }
  assert.equal(keyOf({ ...request, run: 0, answer: true }), keyOf(request))
  assert.notEqual(keyOf({ ...request, run: 1 }), keyOf(request))
  assert.notEqual(keyOf({ ...request, run: 1 }), keyOf({ ...request, run: 2 }))
})
