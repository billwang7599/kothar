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
  // Forms recorded in the quality run: the tool's name as the tag, an unclosed invoke, and a lead-in sentence.
  assert.deepEqual(parseCalls('<search>{"query": "timeout"}</search>\n\n<search>{"query": "retry"}</search>'), [{ name: 'search', input: { query: 'timeout' } }, { name: 'search', input: { query: 'retry' } }])
  assert.deepEqual(parseCalls('\n<invoke name="search">{"query":"timeout"}\n<invoke name="search">{"query":"retry"}'), [{ name: 'search', input: { query: 'timeout' } }, { name: 'search', input: { query: 'retry' } }])
  assert.deepEqual(parseCalls("I'll look these up first.\n\n<invoke name=\"zoom\">{\"id\": 64, \"n\": 32}</invoke>"), [{ name: 'zoom', input: { id: 64, n: 32 } }])
  // Recorded in the live hard-recall run: the closing tag on a line of its own, after a lead-in.
  assert.deepEqual(parseCalls(`I'll look that up.\n\n\n${invoke.open('search')}{"query":"ULID"}\n${invoke.close}`), [{ name: 'search', input: { query: 'ULID' } }])
  assert.equal(parseCalls('Here it is.\nsearch {"query": "zod"}\n<file path="a.js">x</file>'), undefined)
})

test('a repeat keys apart from the first answer, which keys as it always did', () => {
  const request = { model: 'm', system: 's', prompt: 'p' }
  assert.equal(keyOf({ ...request, run: 0, answer: true }), keyOf(request))
  assert.notEqual(keyOf({ ...request, run: 1 }), keyOf(request))
  assert.notEqual(keyOf({ ...request, run: 1 }), keyOf({ ...request, run: 2 }))
})
