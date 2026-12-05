// The job queue both compactors (the summary tree's and the rolling summary's) run on. It knows nothing about
// summaries: it keeps the chats that changed, runs up to `limit` jobs at once for the latest touched chats that have
// work (one per chat first, then more for a chat only up to `perChat`), backs a chat off exponentially when its job
// fails, and tells waiters when nothing is left to do.

// What a job's commit step reports. 'done': it worked (the chat's backoff is cleared). 'drop': give up on this chat
// until it's touched again (e.g. its storage couldn't be written). { failed }: retry the chat later, with backoff.
export type JobOutcome = 'done' | 'drop' | { failed: string }

export type Timers = {
  set(run: () => void, delayMs: number): unknown
  clear(handle: unknown): void
}

const realTimers: Timers = {
  set: (run, delayMs) => setTimeout(run, delayMs),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

export type JobQueueOptions<Job> = {
  // The chat's next job, or undefined when it has none (the chat then leaves the queue until touched again, unless a
  // job of its own is still running). With perChat above 1 it's asked again while the chat's jobs run, so it must leave
  // out what they're already doing.
  find(chatId: string): Job | undefined
  // Does the slow part (a model call) and returns a commit step. The commit runs only if the queue is still open,
  // so nothing is written after close().
  work(chatId: string, job: Job): Promise<() => JobOutcome>
  // Called with the first failure's reason after a success (or at the start), not on every retry.
  onFailure?(reason: string): void
  // How many jobs run at once, across chats; read each time a job could start, so a change applies to the next one.
  // 1 when absent.
  limit?(): number
  // How many of those may be one chat's at once; 1 when absent (a chat's jobs depend on each other). Other chats with
  // work get a slot first.
  perChat?(): number
  debounceMs: number
  retryBaseMs: number
  retryMaxMs: number
  now?(): number
  timers?: Timers
}

export function openJobQueue<Job>(options: JobQueueOptions<Job>) {
  const { debounceMs, retryBaseMs, retryMaxMs, now = () => Date.now(), timers = realTimers } = options
  // Insertion order is touch order, so the newest touched chat is last.
  const touched = new Set<string>()
  const backoffs = new Map<string, { failures: number; retryAtMs: number }>()
  // How many jobs each chat has running now.
  const active = new Map<string, number>()
  let running = 0
  let timer: unknown
  let closed = false
  let failing = false
  const idleWaiters: (() => void)[] = []
  const whole = (value: number | undefined) => Math.max(1, Math.floor(Number.isFinite(value) ? value! : 1))
  const limit = () => whole(options.limit?.())
  const perChat = () => whole(options.perChat?.())

  const settleIdle = () => {
    if (closed || (!running && timer === undefined && !touched.size)) idleWaiters.splice(0).forEach((done) => done())
  }

  const schedule = (delayMs: number) => {
    if (closed) return
    if (timer !== undefined) timers.clear(timer)
    timer = timers.set(() => {
      timer = undefined
      pump()
    }, delayMs)
  }

  // A job that throws (its chat was removed, its files can't be read) drops its chat until touched again and is
  // reported, so one bad chat never stops the queue or, as an unhandled rejection, the core.
  const drop = (chatId: string, error: unknown) => {
    touched.delete(chatId)
    backoffs.delete(chatId)
    options.onFailure?.(error instanceof Error ? error.message : String(error))
  }

  // The newest touched chat with a job that may start: first among chats with nothing running, then among those
  // with room for one more.
  const nextJob = () => {
    const room = perChat()
    for (const pass of [0, 1]) {
      if (pass === 1 && room === 1) break
      for (const chatId of [...touched].reverse()) {
        const busy = active.get(chatId) ?? 0
        if ((pass === 0 ? busy > 0 : busy >= room) || (backoffs.get(chatId)?.retryAtMs ?? 0) > now()) continue
        let job: Job | undefined
        try {
          job = options.find(chatId)
        } catch (error) {
          drop(chatId, error)
          continue
        }
        if (job !== undefined) return { chatId, job }
        // A chat whose job still runs stays: its commit may leave more to do.
        if (!busy) touched.delete(chatId)
      }
    }
  }

  const fail = (chatId: string, reason: string) => {
    const failures = (backoffs.get(chatId)?.failures ?? 0) + 1
    backoffs.set(chatId, { failures, retryAtMs: now() + Math.min(retryMaxMs, retryBaseMs * 2 ** (failures - 1)) })
    if (!failing) options.onFailure?.(reason)
    failing = true
  }

  async function runJob(chatId: string, job: Job) {
    try {
      let outcome: JobOutcome
      try {
        const commit = await options.work(chatId, job)
        if (closed) return
        outcome = commit()
      } catch (error) {
        drop(chatId, error)
        return
      }
      if (outcome === 'drop') {
        touched.delete(chatId)
      } else if (outcome === 'done') {
        backoffs.delete(chatId)
        failing = false
      } else {
        fail(chatId, outcome.failed)
      }
    } finally {
      running--
      const left = (active.get(chatId) ?? 1) - 1
      if (left) active.set(chatId, left)
      else active.delete(chatId)
      pump()
    }
  }

  // Starts jobs while there's room. work() is called at once, so a job can note what it's doing before the next find.
  function pump() {
    if (closed) return settleIdle()
    for (let next = running < limit() ? nextJob() : undefined; next; next = running < limit() ? nextJob() : undefined) {
      running++
      active.set(next.chatId, (active.get(next.chatId) ?? 0) + 1)
      void runJob(next.chatId, next.job)
    }
    // Chats backing off: wake for the earliest retry. Chats that could run now wait for a job to end, which pumps again.
    const later = [...touched].map((chatId) => backoffs.get(chatId)?.retryAtMs ?? Infinity).filter((at) => at > now())
    const retryAtMs = Math.min(...later)
    if (retryAtMs < Infinity && timer === undefined) schedule(retryAtMs - now())
    settleIdle()
  }

  return {
    // Marks a chat as changed; work starts debounceMs after the last touch.
    touch(chatId: string) {
      touched.delete(chatId)
      touched.add(chatId)
      schedule(debounceMs)
    },
    // Resolves once no touched chat has work left (a failing one keeps it waiting), or the queue is closed.
    // Forgets a chat (it was removed): it leaves the queue without running; a job already running still commits.
    forget(chatId: string) {
      touched.delete(chatId)
      backoffs.delete(chatId)
      settleIdle()
    },
    whenIdle() {
      const done = new Promise<void>((resolve) => idleWaiters.push(resolve))
      settleIdle()
      return done
    },
    close() {
      closed = true
      if (timer !== undefined) timers.clear(timer)
      settleIdle()
    },
  }
}
