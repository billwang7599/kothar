import { describe, expect, it } from 'vitest'
import { type JobOutcome, openJobQueue, type Timers } from './queue.ts'

// A clock the test moves by hand: timers fire only inside advance(), in order of when they're due.
function fakeClock() {
  let nowMs = 0
  let nextId = 0
  const pending = new Map<number, { atMs: number; run: () => void }>()
  const timers: Timers = {
    set(run, delayMs) {
      const id = nextId++
      pending.set(id, { atMs: nowMs + Math.max(0, delayMs), run })
      return id
    },
    clear: (handle) => void pending.delete(handle as number),
  }
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
  return {
    now: () => nowMs,
    timers,
    pendingCount: () => pending.size,
    async advance(ms: number) {
      const until = nowMs + ms
      for (;;) {
        await settle()
        const due = [...pending].filter(([, t]) => t.atMs <= until).sort(([, a], [, b]) => a.atMs - b.atMs)[0]
        if (!due) break
        pending.delete(due[0])
        nowMs = due[1].atMs
        due[1].run()
      }
      nowMs = until
      await settle()
    },
  }
}

type Script = Record<string, JobOutcome[]>

// A queue whose chats have work while their script has outcomes left; each job consumes one outcome.
function scriptedQueue(script: Script, options: { debounceMs?: number; retryBaseMs?: number; retryMaxMs?: number } = {}) {
  const clock = fakeClock()
  const ran: { chatId: string; atMs: number }[] = []
  const failures: string[] = []
  const queue = openJobQueue<JobOutcome>({
    find: (chatId) => script[chatId]?.[0],
    async work(chatId, outcome) {
      ran.push({ chatId, atMs: clock.now() })
      return () => {
        script[chatId]!.shift()
        return outcome
      }
    },
    onFailure: (reason) => failures.push(reason),
    debounceMs: options.debounceMs ?? 100,
    retryBaseMs: options.retryBaseMs ?? 1_000,
    retryMaxMs: options.retryMaxMs ?? 10_000,
    now: clock.now,
    timers: clock.timers,
  })
  return { clock, queue, ran, failures }
}

describe('openJobQueue', () => {
  it('waits debounceMs after the last touch, then runs every job', async () => {
    const { clock, queue, ran } = scriptedQueue({ a: ['done', 'done'] })
    queue.touch('a')
    await clock.advance(60)
    queue.touch('a')
    await clock.advance(99)
    expect(ran).toEqual([])
    await clock.advance(1)
    expect(ran).toEqual([
      { chatId: 'a', atMs: 160 },
      { chatId: 'a', atMs: 160 },
    ])
  })

  it('runs the latest touched chat first', async () => {
    const { clock, queue, ran } = scriptedQueue({ a: ['done'], b: ['done'], c: ['done'] })
    queue.touch('a')
    queue.touch('b')
    queue.touch('c')
    queue.touch('a')
    await clock.advance(100)
    expect(ran.map((r) => r.chatId)).toEqual(['a', 'c', 'b'])
  })

  it('backs a failing chat off exponentially up to retryMaxMs, and reports only the first failure', async () => {
    const { clock, queue, ran, failures } = scriptedQueue(
      { a: [{ failed: 'one' }, { failed: 'two' }, { failed: 'three' }, { failed: 'four' }, 'done'] },
      { debounceMs: 0, retryBaseMs: 1_000, retryMaxMs: 3_000 },
    )
    queue.touch('a')
    await clock.advance(20_000)
    expect(ran.map((r) => r.atMs)).toEqual([0, 1_000, 3_000, 6_000, 9_000])
    expect(failures).toEqual(['one'])
  })

  it('reports a new failure again after a success', async () => {
    const { clock, queue, failures } = scriptedQueue(
      { a: [{ failed: 'first' }, 'done', { failed: 'again' }, 'done'] },
      { debounceMs: 0, retryBaseMs: 10 },
    )
    queue.touch('a')
    await clock.advance(1_000)
    expect(failures).toEqual(['first', 'again'])
  })

  it("runs a chat again at once after 'again': no backoff, nothing reported", async () => {
    const { clock, queue, ran, failures } = scriptedQueue({ a: ['again', 'again', 'done'] }, { debounceMs: 0 })
    queue.touch('a')
    await clock.advance(0)
    expect(ran.map((r) => r.atMs)).toEqual([0, 0, 0])
    expect(failures).toEqual([])
  })

  it("leaves a failing chat's standing as it was after 'again': its next failure backs off further, unreported", async () => {
    const { clock, queue, ran, failures } = scriptedQueue(
      { a: [{ failed: 'down' }, 'again', { failed: 'still down' }, 'done'] },
      { debounceMs: 0, retryBaseMs: 1_000 },
    )
    queue.touch('a')
    await clock.advance(10_000)
    // Fails at 0, retries at 1,000 (again), runs at once, fails a second time (2,000 backoff), done at 3,000.
    expect(ran.map((r) => r.atMs)).toEqual([0, 1_000, 1_000, 3_000])
    expect(failures).toEqual(['down'])
  })

  it("never runs a chat forgotten while its job ran, even after 'again'", async () => {
    const script: Script = { a: ['again', 'done'] }
    const clock = fakeClock()
    const ran: string[] = []
    let release = () => {}
    const queue = openJobQueue<JobOutcome>({
      find: (chatId) => script[chatId]?.[0],
      async work(chatId, outcome) {
        ran.push(chatId)
        await new Promise<void>((resolve) => (release = resolve))
        return () => (script[chatId]!.shift(), outcome)
      },
      debounceMs: 0,
      retryBaseMs: 1_000,
      retryMaxMs: 10_000,
      now: clock.now,
      timers: clock.timers,
    })
    queue.touch('a')
    await clock.advance(0)
    queue.forget('a')
    release()
    await clock.advance(1_000)
    expect(ran).toEqual(['a'])
  })

  it('works on other chats while one backs off', async () => {
    const { clock, queue, ran } = scriptedQueue({ a: [{ failed: 'down' }, 'done'], b: ['done'] }, { debounceMs: 0 })
    queue.touch('b')
    queue.touch('a')
    await clock.advance(0)
    expect(ran).toEqual([
      { chatId: 'a', atMs: 0 },
      { chatId: 'b', atMs: 0 },
    ])
    await clock.advance(1_000)
    expect(ran.at(-1)).toEqual({ chatId: 'a', atMs: 1_000 })
  })

  it('still wakes for a retry that falls due while it looks for work', async () => {
    // a backs off until 1,000. At 999 b's touch pumps: a is not due yet, then looking at b takes the clock past 1,000.
    // The wake-up for a used to read the clock again, find a already due, and set no timer: a then never ran again.
    const clock = fakeClock()
    let looked = 0
    const script: Script = { a: [{ failed: 'down' }, 'done'] }
    const ran: string[] = []
    const queue = openJobQueue<JobOutcome>({
      find(chatId) {
        if (chatId === 'b') looked += 2
        return script[chatId]?.[0]
      },
      async work(chatId, outcome) {
        ran.push(chatId)
        return () => (script[chatId]!.shift(), outcome)
      },
      debounceMs: 0,
      retryBaseMs: 1_000,
      retryMaxMs: 1_000,
      now: () => clock.now() + looked,
      timers: clock.timers,
    })
    queue.touch('a')
    await clock.advance(999)
    expect(ran).toEqual(['a'])
    queue.touch('b')
    queue.touch('a')
    await clock.advance(10_000)
    expect(ran).toEqual(['a', 'a'])
    queue.close()
  })

  it('drops a chat until it is touched again', async () => {
    const script: Script = { a: ['drop', 'done'] }
    const { clock, queue, ran } = scriptedQueue(script, { debounceMs: 0 })
    queue.touch('a')
    await clock.advance(10_000)
    expect(ran).toHaveLength(1)
    queue.touch('a')
    await clock.advance(0)
    expect(ran).toHaveLength(2)
    expect(script.a).toEqual([])
  })

  it('resolves whenIdle once no touched chat has work, but not while one backs off', async () => {
    const { clock, queue } = scriptedQueue({ a: [{ failed: 'down' }, 'done'] }, { debounceMs: 0 })
    let idle = false
    await queue.whenIdle()
    queue.touch('a')
    void queue.whenIdle().then(() => (idle = true))
    await clock.advance(500)
    expect(idle).toBe(false)
    await clock.advance(500)
    expect(idle).toBe(true)
  })

  // A chat removed between the touch and the job (host.chatStorage throws "Unknown chat") must never take the core down.
  it.each(['find', 'work', 'commit'] as const)('drops a chat whose %s throws, reports it once, and runs the others', async (step) => {
    const clock = fakeClock()
    const failures: string[] = []
    const ran: string[] = []
    const calls = { find: 0, work: 0 }
    const boom = () => {
      throw new Error('Unknown chat "a"')
    }
    const queue = openJobQueue<string>({
      find(chatId) {
        if (chatId === 'a') calls.find++
        if (chatId === 'a' && step === 'find') boom()
        return ran.includes(chatId) ? undefined : 'job'
      },
      async work(chatId) {
        if (chatId === 'a') calls.work++
        if (chatId === 'a' && step === 'work') boom()
        return () => {
          if (chatId === 'a' && step === 'commit') boom()
          ran.push(chatId)
          return 'done'
        }
      },
      onFailure: (reason) => failures.push(reason),
      debounceMs: 0,
      retryBaseMs: 10,
      retryMaxMs: 10,
      now: clock.now,
      timers: clock.timers,
    })
    queue.touch('b')
    queue.touch('a')
    await clock.advance(10_000)
    expect(failures).toEqual(['Unknown chat "a"'])
    expect(ran).toEqual(['b'])
    expect(calls).toEqual({ find: 1, work: step === 'find' ? 0 : 1 })
    await queue.whenIdle()
  })

  it('forgets a removed chat: it never runs, even while backing off, and whenIdle resolves', async () => {
    const { clock, queue, ran } = scriptedQueue({ a: [{ failed: 'down' }, 'done'], b: ['done'] }, { debounceMs: 50 })
    queue.touch('a')
    queue.touch('b')
    queue.forget('b')
    await clock.advance(50)
    expect(ran.map((r) => r.chatId)).toEqual(['a'])
    queue.forget('a')
    await clock.advance(10_000)
    expect(ran).toHaveLength(1)
    await queue.whenIdle()
  })

  it('never commits after close, and close releases waiters and timers', async () => {
    const clock = fakeClock()
    let finish = () => {}
    let committed = false
    const queue = openJobQueue<string>({
      find: () => 'job',
      work: () => new Promise((resolve) => (finish = () => resolve(() => ((committed = true), 'done')))),
      debounceMs: 0,
      retryBaseMs: 1,
      retryMaxMs: 1,
      now: clock.now,
      timers: clock.timers,
    })
    queue.touch('a')
    await clock.advance(0)
    const idle = queue.whenIdle()
    queue.close()
    await idle
    finish()
    await clock.advance(10)
    expect(committed).toBe(false)
    queue.touch('a')
    expect(clock.pendingCount()).toBe(0)
  })

  describe('with a limit', () => {
    // A queue whose jobs end only when the test says: each chat has `jobs[chat]` jobs left; finish(chat, outcome) ends
    // the oldest running job of that chat.
    function heldQueue(jobs: Record<string, number>, options: { limit: () => number; perChat?: () => number; retryBaseMs?: number }) {
      const clock = fakeClock()
      const started: string[] = []
      const held: { chatId: string; end: (outcome: JobOutcome) => void }[] = []
      const queue = openJobQueue<string>({
        find: (chatId) => (jobs[chatId]! - held.filter((h) => h.chatId === chatId).length > 0 ? 'job' : undefined),
        work(chatId) {
          started.push(chatId)
          return new Promise((resolve) =>
            held.push({
              chatId,
              end: (outcome) =>
                resolve(() => {
                  if (outcome === 'done') jobs[chatId]!--
                  return outcome
                }),
            }),
          )
        },
        limit: options.limit,
        ...(options.perChat && { perChat: options.perChat }),
        debounceMs: 0,
        retryBaseMs: options.retryBaseMs ?? 1_000,
        retryMaxMs: 10_000,
        now: clock.now,
        timers: clock.timers,
      })
      const running = () => held.map((h) => h.chatId)
      const finish = async (chatId: string, outcome: JobOutcome = 'done') => {
        const at = held.findIndex((h) => h.chatId === chatId)
        held.splice(at, 1)[0]!.end(outcome)
        await clock.advance(0)
      }
      return { clock, queue, started, running, finish }
    }

    it('runs up to the limit at once, the latest touched chats first, and starts the next as one ends', async () => {
      const { clock, queue, started, running, finish } = heldQueue({ a: 1, b: 1, c: 1, d: 1, e: 1 }, { limit: () => 3 })
      for (const chat of ['a', 'b', 'c', 'd', 'e']) queue.touch(chat)
      await clock.advance(0)
      expect(started).toEqual(['e', 'd', 'c'])
      await finish('d')
      expect(running()).toEqual(['e', 'c', 'b'])
      await finish('e')
      await finish('c')
      expect(started).toEqual(['e', 'd', 'c', 'b', 'a'])
      await finish('b')
      await finish('a')
      await queue.whenIdle()
    })

    it("runs one job per chat at a time: a chat's next job waits for its last", async () => {
      const { clock, queue, started, running, finish } = heldQueue({ a: 3, b: 1 }, { limit: () => 3 })
      queue.touch('a')
      queue.touch('b')
      await clock.advance(0)
      expect(running()).toEqual(['b', 'a'])
      await finish('a')
      expect(running()).toEqual(['b', 'a'])
      expect(started).toEqual(['b', 'a', 'a'])
    })

    it('gives a chat more than one slot only up to perChat, after every other chat with work has one', async () => {
      const { clock, queue, running, finish } = heldQueue({ a: 5, b: 1 }, { limit: () => 3, perChat: () => 3 })
      queue.touch('b')
      queue.touch('a')
      await clock.advance(0)
      expect(running()).toEqual(['a', 'b', 'a'])
      await finish('b')
      expect(running()).toEqual(['a', 'a', 'a'])
    })

    it('backs a failing chat off while the others run, and retries it before they end', async () => {
      const { clock, queue, started, running, finish } = heldQueue({ a: 1, b: 1 }, { limit: () => 2, retryBaseMs: 500 })
      queue.touch('b')
      queue.touch('a')
      await clock.advance(0)
      await finish('a', { failed: 'down' })
      expect(running()).toEqual(['b'])
      await clock.advance(499)
      expect(started).toEqual(['a', 'b'])
      await clock.advance(1)
      expect(started).toEqual(['a', 'b', 'a'])
      expect(running()).toEqual(['b', 'a'])
    })

    it('applies a new limit from the next job on', async () => {
      let limit = 1
      const { clock, queue, running, finish } = heldQueue({ a: 1, b: 1, c: 1, d: 1 }, { limit: () => limit })
      for (const chat of ['a', 'b', 'c', 'd']) queue.touch(chat)
      await clock.advance(0)
      expect(running()).toEqual(['d'])
      limit = 3
      await finish('d')
      expect(running()).toEqual(['c', 'b', 'a'])
    })
  })
})

describe('openJobQueue offline', () => {
  it("pauses every chat on 'offline', reports nothing, and carries on once whenOnline resolves", async () => {
    const clock = fakeClock()
    const script: Script = { a: ['offline', 'done'], b: ['done'] }
    const ran: string[] = []
    const failures: string[] = []
    let back: () => void = () => {}
    const queue = openJobQueue<JobOutcome>({
      find: (chatId) => script[chatId]?.[0],
      async work(chatId, outcome) {
        ran.push(chatId)
        return () => {
          script[chatId]!.shift()
          return outcome
        }
      },
      onFailure: (reason) => failures.push(reason),
      whenOnline: () => new Promise<void>((resolve) => (back = resolve)),
      debounceMs: 0,
      retryBaseMs: 1_000,
      retryMaxMs: 10_000,
      now: clock.now,
      timers: clock.timers,
    })
    queue.touch('a')
    await clock.advance(0)
    expect(ran).toEqual(['a'])
    queue.touch('b')
    await clock.advance(60 * 60_000)
    expect(ran).toEqual(['a'])
    let idle = false
    void queue.whenIdle().then(() => (idle = true))
    await clock.advance(0)
    expect(idle).toBe(false)
    back()
    await clock.advance(0)
    expect(ran.sort()).toEqual(['a', 'a', 'b'])
    expect(idle).toBe(true)
    expect(failures).toEqual([])
  })

  it("backs off quietly on 'offline' without whenOnline", async () => {
    const { clock, queue, ran, failures } = scriptedQueue({ a: ['offline', 'done'] })
    queue.touch('a')
    await clock.advance(100)
    expect(ran).toHaveLength(1)
    await clock.advance(1_000)
    expect(ran).toHaveLength(2)
    expect(failures).toEqual([])
  })
})
