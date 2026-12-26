// Every kind of model call Memory makes, when it fails because Kothar is offline or the computer slept through it:
// neither counts as a failure, so the work waits and runs again. Tidy and the upgrade, which the user starts, have no
// queue to wait in. A scripted model only; no real model is called.
import type { CompletionRequest, ExtensionContext, ExtensionStorage, MemoryMessage } from '@kothar/extension-api'
import { describe, expect, it } from 'vitest'
import { LEARNED_FILE, queueMerge, readLines, readState } from './learned.ts'
import { openLearnedQueue } from './learned-queue.ts'
import { runTidy } from './learned-tidy.ts'
import { openRollingCompactor, readRolling, ROLLING_STEP_CHARS } from './rolling.ts'
import { MESSAGE_MAX_CHARS, openSummaries, summaryFileOf, TAIL_MAX_CHARS } from './tree.ts'
import { openCompactor } from './compactor.ts'
import { learnedUpgrade } from './upgrade.ts'

const at = '2026-12-25T00:00:00.000Z'

const memoryStorage = (files: Record<string, string> = {}) => {
  const kept = new Map(Object.entries(files))
  const storage: ExtensionStorage = {
    dir: '/nowhere',
    read: (name) => kept.get(name),
    write: (name, text) => void kept.set(name, text),
    append: (name, text) => void kept.set(name, (kept.get(name) ?? '') + text),
    remove: (name) => void kept.delete(name),
    list: () => [],
  }
  return storage
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

// A model whose first call fails with `kind`, then answers. Offline lasts until back().
function model(kind: 'offline' | 'slept', answer: (request: CompletionRequest) => string) {
  const calls: CompletionRequest[] = []
  const waiting: (() => void)[] = []
  return {
    calls,
    waiting: () => waiting.length,
    back: () => waiting.splice(0).forEach((resolve) => resolve()),
    whenOnline: () => new Promise<void>((resolve) => waiting.push(resolve)),
    async complete(request: CompletionRequest) {
      calls.push(request)
      if (calls.length === 1) throw Object.assign(new Error(kind === 'offline' ? "You're offline" : 'The computer slept'), { kind })
      return answer(request)
    },
  }
}

type Failing = { onFailure(reason: string): void; debounceMs: number; retryBaseMs: number }
type Job = { touch(chatId: string): void; whenIdle(): Promise<void>; close(): void }
// Each background job: how it starts, a good reply, and whether its work is still waiting to be done.
const jobs: Record<string, { answer(request: CompletionRequest): string; open(m: ReturnType<typeof model>, options: Failing): { job: Job; waits(): boolean } }> = {
  'a summary of the tree': {
    answer: ({ prompt }) => JSON.stringify({ summaries: [...prompt.matchAll(/<item key="([^"]+)"/g)].map(([, key]) => ({ key, text: `summary of ${key}` })) }),
    open(m, options) {
      const messages: MemoryMessage[] = [{ id: 0, at, kind: 'user', text: 'Tell me everything. '.repeat(100) }]
      const summaries = openSummaries(summaryFileOf(memoryStorage()))
      return {
        job: openCompactor({ ...options, chat: () => ({ messages, summaries }), complete: m.complete, whenOnline: m.whenOnline, minChars: 1 }),
        waits: () => summaries.get(0, 1) === undefined,
      }
    },
  },
  'a fold of the rolling summary': {
    answer: () => 'All of it, folded',
    open(m, options) {
      // Enough for a full tail and one step past it.
      const count = Math.ceil((TAIL_MAX_CHARS + ROLLING_STEP_CHARS) / MESSAGE_MAX_CHARS) + 1
      const messages: MemoryMessage[] = Array.from({ length: count }, (_, id) => ({ id, at, kind: 'user', text: 'x'.repeat(MESSAGE_MAX_CHARS) }))
      const storage = memoryStorage()
      return {
        job: openRollingCompactor({ ...options, chat: () => ({ messages, storage }), complete: m.complete, whenOnline: m.whenOnline, minChars: 1 }),
        waits: () => readRolling(storage, messages) === undefined,
      }
    },
  },
  'the notice pass': {
    answer: () => JSON.stringify({ lines: [{ text: 'Always use tabs', from: [0] }] }),
    open(m, options) {
      const messages: MemoryMessage[] = [{ id: 0, at, kind: 'user', text: 'Always use tabs' }]
      const storage = memoryStorage()
      return {
        job: openLearnedQueue({ ...options, chat: () => ({ messages, storage, notices: true }), complete: m.complete, whenOnline: m.whenOnline, noticeInstructions: () => '', changed() {} }),
        waits: () => !readLines(storage).length && readState(storage).cursor === undefined,
      }
    },
  },
  "a learned rule's check": {
    answer: () => JSON.stringify({ topic: 'Style', same: [1] }),
    open(m, options) {
      const storage = memoryStorage({ [LEARNED_FILE]: '## Style\n- Use tabs (from 0)\n- Always use tabs (from 2)\n' })
      queueMerge(storage, 'Always use tabs')
      const queue = openLearnedQueue({
        ...options,
        mergeDebounceMs: 0,
        chat: () => ({ messages: [], storage, notices: false }),
        complete: m.complete,
        whenOnline: m.whenOnline,
        noticeInstructions: () => '',
        changed() {},
      })
      return {
        job: { ...queue, touch: queue.merge },
        waits: () => readState(storage).merging?.length === 1 && readLines(storage).length === 2,
      }
    },
  },
}

describe.each(Object.entries(jobs))('%s', (_name, { answer, open }) => {
  it('made offline waits until Kothar is back online, then runs again, and warns about nothing', async () => {
    const m = model('offline', answer)
    const failures: string[] = []
    const { job, waits } = open(m, { onFailure: (reason) => void failures.push(reason), debounceMs: 0, retryBaseMs: 0 })
    let idle = false
    job.touch('c1')
    const done = job.whenIdle().then(() => (idle = true))
    await expect.poll(() => m.waiting() || idle).toBeTruthy()
    await settle()
    expect(idle).toBe(false)
    expect(m.calls).toHaveLength(1)
    expect(waits()).toBe(true)
    m.back()
    await done
    expect(waits()).toBe(false)
    // The same call, made again.
    expect(m.calls).toHaveLength(2)
    expect(m.calls[1]).toEqual(m.calls[0])
    expect(failures).toEqual([])
    job.close()
  })

  it('the computer slept through runs again at once, and warns about nothing', async () => {
    const m = model('slept', answer)
    const failures: string[] = []
    const { job, waits } = open(m, { onFailure: (reason) => void failures.push(reason), debounceMs: 0, retryBaseMs: 60_000 })
    job.touch('c1')
    await job.whenIdle()
    expect(waits()).toBe(false)
    expect(m.calls).toHaveLength(2)
    expect(m.calls[1]).toEqual(m.calls[0])
    expect(failures).toEqual([])
    job.close()
  })
})

describe('what the user starts themselves', () => {
  const tidied = ({ prompt }: CompletionRequest) =>
    JSON.stringify({ lines: [...prompt.matchAll(/^- (.*?) \(from ([\d, ]+)\)$/gm)].map(([, text, from]) => ({ text, from: from!.split(', ').map(Number), topic: 'Style' })) })
  const lines = [
    { text: 'Use tabs', from: [0], topic: 'Style' },
    { text: 'Always use tabs', from: [2], topic: 'Style' },
  ]

  it('Tidy offline says a topic failed, with one call, and leaves its rules as they were', async () => {
    const m = model('offline', tidied)
    expect(await runTidy(lines, { complete: m.complete })).toEqual({ lines, failed: 1, removed: [] })
    expect(m.calls).toHaveLength(1)
  })

  it('Tidy asks again for a call the computer slept through', async () => {
    const m = model('slept', tidied)
    expect(await runTidy(lines, { complete: m.complete })).toEqual({ lines, failed: 0, removed: [] })
    expect(m.calls).toHaveLength(2)
  })

  it('the upgrade offline fails and writes nothing, so it can be run again', async () => {
    const m = model('offline', tidied)
    const text = '- Use tabs (from 0)\n- Always use tabs (from 2)\n'
    const storage = memoryStorage({ [LEARNED_FILE]: text })
    const upgrade = learnedUpgrade({ storage: () => storage, complete: (_context, request) => m.complete(request), global: () => '', changed() {} })
    const context = { values: {}, host: { now: () => new Date(at) } } as unknown as ExtensionContext
    await expect(upgrade.run({ spaceId: 's1' }, context, () => {})).rejects.toThrow('A model call failed')
    expect(storage.read(LEARNED_FILE)).toBe(text)
    expect(upgrade.pending!({ spaceId: 's1' }, context)).toBe(true)
  })
})
