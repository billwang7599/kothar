import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { onStreamError } from '../stream-errors.ts'
import { onJsonLines } from './jsonl.ts'
import { fakeProc } from './test-machine.ts'

function read() {
  const fake = fakeProc()
  const messages: unknown[] = []
  const others: string[] = []
  const lines = onJsonLines(fake.proc, (msg) => messages.push(msg), (line) => others.push(line))
  return { ...fake, messages, others, flush: lines.flush }
}

describe('onJsonLines', () => {
  it('reads messages split across chunks, and several in one chunk', () => {
    const r = read()
    r.stdout('{"a":')
    expect(r.messages).toEqual([])
    r.stdout('1}\n{"b":2}\n{"c"')
    expect(r.messages).toEqual([{ a: 1 }, { b: 2 }])
    r.stdout(':3}\n')
    expect(r.messages).toEqual([{ a: 1 }, { b: 2 }, { c: 3 }])
  })

  it('keeps U+2028 and U+2029 inside a string, splitting on \\n only', () => {
    const r = read()
    r.stdout(`${JSON.stringify({ text: 'one two three' })}\n`)
    expect(r.messages).toEqual([{ text: 'one two three' }])
    expect(r.others).toEqual([])
  })

  it('drops a \\r before the \\n, and skips blank lines', () => {
    const r = read()
    r.stdout('{"a":1}\r\n\r\n   \n{"b":2}\n')
    expect(r.messages).toEqual([{ a: 1 }, { b: 2 }])
    r.stdout('log line\r\n')
    expect(r.others).toEqual(['log line'])
  })

  it('passes lines that are not JSON to onOther, and the line to handle', () => {
    const fake = fakeProc()
    const seen: [unknown, string][] = []
    const others: string[] = []
    onJsonLines(fake.proc, (msg, line) => seen.push([msg, line]), (line) => others.push(line))
    fake.stdout('Starting up\n{"ok":true}\n{broken\n')
    expect(seen).toEqual([[{ ok: true }, '{"ok":true}']])
    expect(others).toEqual(['Starting up', '{broken'])
  })

  it('ignores lines that are not JSON without onOther', () => {
    const fake = fakeProc()
    const messages: unknown[] = []
    onJsonLines(fake.proc, (msg) => messages.push(msg))
    fake.stdout('noise\n{"a":1}\n')
    expect(messages).toEqual([{ a: 1 }])
  })

  it('reads a last line without its \\n on flush, once', () => {
    const r = read()
    r.stdout('{"a":1}\n{"b":2}')
    expect(r.messages).toEqual([{ a: 1 }])
    r.flush()
    r.flush()
    expect(r.messages).toEqual([{ a: 1 }, { b: 2 }])
  })

  it('reads one long line split over many chunks, a \r and the \n arriving on their own', () => {
    const r = read()
    const text = 'x'.repeat(10_000)
    const line = JSON.stringify({ text })
    for (let i = 0; i < line.length; i += 7) r.stdout(line.slice(i, i + 7))
    expect(r.messages).toEqual([])
    r.stdout('\r')
    r.stdout('')
    r.stdout('\n{"next":')
    expect(r.messages).toEqual([{ text }])
    r.stdout('1}')
    r.flush()
    expect(r.messages).toEqual([{ text }, { next: 1 }])
  })

  it('keeps lines in order when a handler makes more output arrive at once', () => {
    const fake = fakeProc()
    const messages: unknown[] = []
    onJsonLines(fake.proc, (msg) => {
      messages.push(msg)
      if (msg.n === 1) fake.stdout('{"n":4}\n{"n"')
    })
    fake.stdout('{"n":1}\n{"n":2}\n{"n":3}\n')
    fake.stdout(':5}\n')
    expect(messages).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }, { n: 5 }])
  })
})

describe('onJsonLines with a line its handler throws on', () => {
  let reports: string[] = []
  let stop = () => {}
  beforeEach(() => {
    reports = []
    stop = onStreamError((message) => reports.push(message))
  })
  afterEach(() => stop())

  function throwingOn(bad: number) {
    const fake = fakeProc()
    const handled: number[] = []
    const failed: unknown[] = []
    const lines = onJsonLines(
      fake.proc,
      (msg) => {
        if (msg.n === bad) throw new TypeError('the secret line')
        handled.push(msg.n)
      },
      undefined,
      (msg) => failed.push(msg),
    )
    return { ...fake, handled, failed, flush: lines.flush }
  }

  it('reads the next lines, in order, in the same chunk and the next ones; the failure goes to onFailed', () => {
    const r = throwingOn(2)
    expect(() => r.stdout('{"n":1}\n{"n":2}\n{"n":3}\n{"n"')).not.toThrow()
    expect(r.handled).toEqual([1, 3])
    r.stdout(':4}\n{"n":5}\n')
    expect(r.handled).toEqual([1, 3, 4, 5])
    expect(r.failed).toEqual([{ n: 2 }])
  })

  it('reports what threw and where, never the line or the error message', () => {
    const r = throwingOn(1)
    r.stdout('{"n":1,"key":"sk-secret"}\n')
    expect(reports).toHaveLength(1)
    expect(reports[0]).toMatch(/^Reading a line from an engine: TypeError \(jsonl\.test\.ts:\d+\)$/)
  })

  it('reads a last line on flush, after one that threw', () => {
    const r = throwingOn(1)
    r.stdout('{"n":1}\n{"n":2}')
    expect(r.handled).toEqual([])
    expect(() => r.flush()).not.toThrow()
    expect(r.handled).toEqual([2])
  })

  it('reads on when the last line, read on flush, is the one that throws', () => {
    const r = throwingOn(2)
    r.stdout('{"n":1}\n{"n":2}')
    expect(() => r.flush()).not.toThrow()
    expect(r.handled).toEqual([1])
    expect(r.failed).toEqual([{ n: 2 }])
  })

  it('keeps reading when onFailed or onOther throws too', () => {
    const fake = fakeProc()
    const handled: unknown[] = []
    onJsonLines(
      fake.proc,
      (msg) => {
        if (msg.bad) throw new Error('bad')
        handled.push(msg)
      },
      () => {
        throw new Error('log')
      },
      () => {
        throw new Error('failed')
      },
    )
    expect(() => fake.stdout('{"bad":true}\nnoise\n{"ok":1}\n')).not.toThrow()
    expect(handled).toEqual([{ ok: 1 }])
    expect(reports).toHaveLength(3)
  })

  it('hands a bare null, number or string to onOther, never to handle', () => {
    const fake = fakeProc()
    const messages: unknown[] = []
    const others: string[] = []
    onJsonLines(fake.proc, (msg) => messages.push(msg.ok), (line) => others.push(line))
    fake.stdout('null\n42\n"text"\n{"ok":1}\n[1]\n')
    expect(messages).toEqual([1, undefined])
    expect(others).toEqual(['null', '42', '"text"'])
    expect(reports).toEqual([])
  })
})
