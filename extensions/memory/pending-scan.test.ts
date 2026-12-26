import { describe, expect, it } from 'vitest'
import type { CompletionRequest, MemoryMessage } from '@kothar/extension-api'
import { openSummaries, type Summaries } from './tree.ts'
import { openCompactor, openPendingScan, pendingOf } from './compactor.ts'

// The compactor scans only past what's already summarized (openPendingScan), so a turn costs the same however long
// the chat. These check it finds exactly what a whole scan finds, through growth, new and dropped summaries, and
// messages cut back and written again, and that it reads only the new part of a long chat.

// A small deterministic random source, so a failure can be run again.
function randomOf(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

// One turn: the user's message, a tool call and its output, and a reply; some messages are too long for a line of
// their own, so they need a summary, and some turns have no tool calls.
function turnOf(t: number, random: () => number, stamp: () => string): Omit<MemoryMessage, 'id'>[] {
  const long = (words: string) => `${words} `.repeat(4 + Math.floor(random() * 12))
  const turn: Omit<MemoryMessage, 'id'>[] = [{ kind: 'user', at: stamp(), text: random() < 0.4 ? long(`ask ${t}`) : `ask ${t}` }]
  if (random() < 0.7) {
    turn.push({ kind: 'tool', at: stamp(), text: `Bash {"command":"run ${t}"}` })
    turn.push({ kind: 'echo', at: stamp(), text: `output ${t}`.repeat(30) })
  }
  turn.push({ kind: random() < 0.1 ? 'note' : 'talk', at: stamp(), text: random() < 0.5 ? long(`reply ${t} about module ${t % 7}`) : `reply ${t}` })
  return turn
}

function chatWriter(seed: number) {
  const random = randomOf(seed)
  let clock = Date.UTC(2026, 11, 1, 9)
  const stamp = () => new Date((clock += 1000)).toISOString()
  const messages: MemoryMessage[] = []
  let t = 0
  return {
    random,
    messages: () => messages,
    turn() {
      for (const message of turnOf(t++, random, stamp)) messages.push({ ...message, id: messages.length } as MemoryMessage)
    },
    // Cuts the chat back to `length` messages (an undo, or messages deleted from the end): the next ones are new.
    cut(length: number) {
      messages.length = length
    },
  }
}

const store = () => {
  let stored = ''
  return openSummaries({ read: () => stored, append: (text) => (stored += text), write: (text) => (stored = text) })
}

describe('openPendingScan', () => {
  it('finds exactly the blocks a whole scan finds, as the chat grows, summaries come and go and messages are cut', () => {
    for (const seed of [1, 2, 3]) {
      const chat = chatWriter(seed)
      const { random } = chat
      const summaries = store()
      const scan = openPendingScan()
      for (let step = 0; step < 500; step++) {
        const roll = random()
        if (roll < 0.02 && chat.messages().length > 8) {
          // Messages cut back: their summaries go, as Memory drops them.
          const length = Math.floor(chat.messages().length * (0.5 + random() / 2))
          chat.cut(length)
          summaries.drop(({ id, n }) => id + n > length)
        } else if (roll < 0.04) {
          // Summaries dropped somewhere in the middle (a forget), leaving the messages.
          const from = Math.floor(random() * chat.messages().length)
          summaries.drop(({ id, n }) => id + n > from)
        } else if (roll < 0.06) {
          // A summary written for a block that already has a line (an older Kothar, or a summary read back from disk).
          const messages = chat.messages()
          const n = 2 ** Math.floor(random() * 4)
          const id = Math.floor((random() * messages.length) / n) * n
          if (id + n <= messages.length) summaries.add([{ id, n, text: `again ${id}+${n}`, at: messages[id + n - 1]!.at }])
        } else {
          chat.turn()
        }
        const messages = chat.messages()
        const expected = pendingOf(messages, summaries)
        expect(scan.pending('chat', messages, summaries)).toEqual(expected)
        // Summarize some of what's ready, some with lines too long to merge, as the compactor would.
        const done = expected.filter(() => random() < 0.6)
        summaries.add(done.map(({ id, n }) => ({ id, n, text: `s ${id}+${n}`.padEnd(random() < 0.2 ? 400 : 20, '.'), at: messages[id + n - 1]!.at })))
        expect(scan.pending('chat', messages, summaries)).toEqual(pendingOf(messages, summaries))
      }
    }
  })

  it('scans again from the start for another Summaries, or once forgotten', () => {
    const chat = chatWriter(7)
    for (let t = 0; t < 40; t++) chat.turn()
    const messages = chat.messages()
    const first = store()
    const scan = openPendingScan()
    first.add(pendingOf(messages, first).map(({ id, n }) => ({ id, n, text: `s ${id}+${n}`, at: messages[id + n - 1]!.at })))
    scan.pending('chat', messages, first)
    // Read again from disk (a restart, or the file rewritten): another Summaries with none of those summaries.
    const second = store()
    expect(scan.pending('chat', messages, second)).toEqual(pendingOf(messages, second))
    scan.forget('chat')
    expect(scan.pending('chat', messages, first)).toEqual(pendingOf(messages, first))
  })
})

// Writes each summary at 60% of its allowed length, as budget.test.ts does, but leaves some items out of a reply (by
// key and try), so items are retried and some end as fallbacks.
function summarizer() {
  const tries = new Map<string, number>()
  return async (request: CompletionRequest) => {
    const items = [...request.prompt.matchAll(/<item key="([^"]+)"[^>]*max_chars="(\d+)"/g)]
    const kept = items.filter(([, key]) => {
      const tried = (tries.get(key!) ?? 0) + 1
      tries.set(key!, tried)
      const [id, n] = key!.split('+').map(Number)
      return (id! * 7 + n! * 3) % 11 !== 0 || tried > 3
    })
    return JSON.stringify({ summaries: kept.map(([, key, max]) => ({ key, text: `summary of ${key} `.padEnd(Math.floor(Number(max) * 0.6), '.') })) })
  }
}

// A long chat compacted turn by turn, as budget.test.ts drives it. fresh: hand the compactor a new Summaries object
// each time it asks (the same summaries underneath), so its scan can't keep anything and reads the whole chat each
// time, as before openPendingScan.
async function compactTurns(turns: number, fresh: boolean) {
  const chat = chatWriter(11)
  for (let t = 0; t < turns; t++) chat.turn()
  const all = chat.messages().slice()
  let stored = ''
  const summaries = openSummaries({ read: () => stored, append: (text) => (stored += text), write: (text) => (stored = text) })
  let messages: MemoryMessage[] = []
  const compactor = openCompactor({
    chat: () => ({ messages, summaries: fresh ? { ...summaries } : summaries }),
    complete: summarizer(),
    debounceMs: 0,
    retryBaseMs: 0,
    retryMaxMs: 0,
  })
  // Each turn ends where the next user's message starts; the last takes the rest.
  for (let end = 0; end >= 0; ) {
    end = all.findIndex((m, id) => id > end && m.kind === 'user')
    messages = all.slice(0, end < 0 ? all.length : end)
    compactor.touch('chat')
    await compactor.whenIdle()
  }
  compactor.close()
  return stored
}

describe('the compactor on a long chat', () => {
  it('writes the same summaries, in the same order, as a whole scan each time', async () => {
    const scanned = await compactTurns(600, false)
    const whole = await compactTurns(600, true)
    expect(scanned.split('\n').length).toBeGreaterThan(300)
    expect(scanned).toBe(whole)
  }, 60_000)

  it('reads only the new messages each turn, not the whole chat', async () => {
    const chat = chatWriter(5)
    for (let t = 0; t < 600; t++) chat.turn()
    const all = chat.messages().slice()
    const summaries = store()
    let reads = 0
    // Counts every summary looked up: a whole scan looks one up for nearly every block of the chat.
    const counted: Summaries = {
      ...summaries,
      get: (id, n) => {
        reads++
        return summaries.get(id, n)
      },
    }
    let messages: MemoryMessage[] = []
    const compactor = openCompactor({ chat: () => ({ messages, summaries: counted }), complete: summarizer(), debounceMs: 0, retryBaseMs: 0, retryMaxMs: 0 })
    const perTurn: number[] = []
    for (let end = 0; end >= 0; ) {
      end = all.findIndex((m, id) => id > end && m.kind === 'user')
      messages = all.slice(0, end < 0 ? all.length : end)
      reads = 0
      compactor.touch('chat')
      await compactor.whenIdle()
      perTurn.push(reads)
    }
    compactor.close()
    expect(messages.length).toBeGreaterThan(1_500)
    // A whole scan reads about two per message each time it looks (thousands here); the last turns read a few dozen.
    expect(Math.max(...perTurn.slice(-50))).toBeLessThan(300)
  }, 60_000)
})
