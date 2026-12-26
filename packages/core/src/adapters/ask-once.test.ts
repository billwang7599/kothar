import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askOnce, type Asking } from './ask-once.ts'
import { fakeProc } from './test-machine.ts'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const TIMEOUT_MS = 1000

// Asks for a word: a line { word } answers, { more } asks for another line, { bad } fails.
function asked() {
  const fake = fakeProc()
  const seen: any[] = []
  const settled: string[] = []
  const answer = askOnce<string>(fake.proc, {
    timeoutMs: TIMEOUT_MS,
    ask: { ask: 'word' },
    onMessage(msg, { send, finish }: Asking<string>) {
      seen.push(msg)
      if (msg.more) send({ ask: 'more' })
      if (msg.word) finish(() => msg.word)
      if (msg.bad) {
        finish(() => {
          throw new Error(msg.bad)
        })
      }
    },
    onExit: (code, stderrTail) => `exit ${code} ${stderrTail}`,
    onTimeout: () => 'timeout',
  })
  answer.then(
    (value) => settled.push(value),
    (error) => settled.push(`failed: ${error.message}`),
  )
  const say = (msg: object) => fake.stdout(JSON.stringify(msg) + '\n')
  // What the asking has settled with, once every promise that can settle has.
  const outcome = async () => {
    await vi.advanceTimersByTimeAsync(0)
    return settled
  }
  return { ...fake, seen, say, outcome }
}

const ENDED_ONCE = ['closed', 'killed']

describe('askOnce', () => {
  it('sends the question, then gives the answer and ends the process', async () => {
    const s = asked()
    expect(s.written).toEqual(['{"ask":"word"}\n'])
    s.say({ log: 'starting' })
    expect(await s.outcome()).toEqual([])
    expect(s.ended).toEqual([])
    s.say({ word: 'yes' })
    expect(await s.outcome()).toEqual(['yes'])
    expect(s.ended).toEqual(ENDED_ONCE)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('can send more before the answer, in the same tick', () => {
    const s = asked()
    s.say({ more: true })
    expect(s.written).toEqual(['{"ask":"word"}\n', '{"ask":"more"}\n'])
    expect(s.ended).toEqual([])
  })

  it('fails with what the result throws, and still ends the process', async () => {
    const s = asked()
    s.say({ bad: 'signed out' })
    expect(await s.outcome()).toEqual(['failed: signed out'])
    expect(s.ended).toEqual(ENDED_ONCE)
  })

  it("times out once, and doesn't read an answer that comes after", async () => {
    const s = asked()
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1)
    expect(await s.outcome()).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(await s.outcome()).toEqual(['timeout'])
    expect(s.ended).toEqual(ENDED_ONCE)
    s.say({ more: true })
    s.say({ word: 'late' })
    s.exit(0)
    expect(await s.outcome()).toEqual(['timeout'])
    expect(s.seen).toEqual([])
    expect(s.written).toHaveLength(1)
    expect(s.ended).toEqual(ENDED_ONCE)
  })

  it('keeps the answer when the timeout is due at the same moment, whichever comes first', async () => {
    const answered = asked()
    vi.advanceTimersByTime(TIMEOUT_MS - 1)
    answered.say({ word: 'just in time' })
    vi.advanceTimersByTime(1)
    expect(await answered.outcome()).toEqual(['just in time'])
    expect(answered.ended).toEqual(ENDED_ONCE)

    // Both before any promise callback runs: the timeout was first.
    const late = asked()
    vi.advanceTimersByTime(TIMEOUT_MS)
    late.say({ word: 'too late' })
    expect(await late.outcome()).toEqual(['timeout'])
    expect(late.ended).toEqual(ENDED_ONCE)
  })

  it('gives the exit when the process stops before it answers, and drops the timeout', async () => {
    const s = asked()
    s.exit(3, 'no login')
    expect(await s.outcome()).toEqual(['exit 3 no login'])
    expect(s.ended).toEqual(ENDED_ONCE)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS)
    expect(await s.outcome()).toEqual(['exit 3 no login'])
    expect(s.ended).toEqual(ENDED_ONCE)
  })

  it('takes an answer with no newline from a process that then stops', async () => {
    const s = asked()
    s.stdout('{"word":"last"}')
    s.exit(0)
    expect(await s.outcome()).toEqual(['last'])
    expect(s.ended).toEqual(ENDED_ONCE)
  })

  it('takes only the first of two answers in one chunk', async () => {
    const s = asked()
    s.stdout('{"word":"one"}\n{"word":"two"}\n')
    expect(await s.outcome()).toEqual(['one'])
    expect(s.seen).toEqual([{ word: 'one' }])
    expect(s.ended).toEqual(ENDED_ONCE)
  })
})
