// The job queue both compactors (the summary tree's and the rolling summary's) run on. It knows nothing about
// summaries: it keeps the chats that changed, runs up to `limit` jobs at once for the latest touched chats that have
// work (one per chat first, then more for a chat only up to `perChat`), backs a chat off exponentially when its job
// fails, and tells waiters when nothing is left to do.

import type { CompletionErrorKind } from '@kothar/extension-api'

// What a job's commit step reports. 'done': it worked (the chat's backoff is cleared). 'drop': give up on this chat
// until it's touched again (e.g. its storage couldn't be written). 'again': nothing went wrong that waiting would fix
// (the computer slept through the call, or a batch was too big and was split), so the chat's next job runs at once:
// no backoff, no failure reported, and the chat's standing is left as it was. { failed }: retry the chat later, with
// backoff.
// quiet: back off, but don't report it (a single slow call that may well pass next time); a later failure that isn't
// quiet is still reported. 'offline': Kothar is offline (the call's error has kind 'offline'): nothing failed, the
// chat's standing is left as it was, and the whole queue pauses until whenOnline resolves, then carries on.
export type JobOutcome = 'done' | 'drop' | 'again' | 'offline' | { failed: string; quiet?: boolean }

// What host.complete's error says about why it failed (CompletionErrorKind): the computer slept through the call, or
// it ran its whole time with the computer awake.
const kindOf = (error: unknown) => (error !== null && typeof error === 'object' ? (error as { kind?: unknown }).kind : undefined)
export const sleptThrough = (error: unknown) => kindOf(error) === ('slept' satisfies CompletionErrorKind)
export const timedOutAwake = (error: unknown) => kindOf(error) === ('timeout' satisfies CompletionErrorKind)
export const offlineFor = (error: unknown) => kindOf(error) === ('offline' satisfies CompletionErrorKind)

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
  // Resolves once Kothar is back online (host.whenOnline), after a job's outcome was 'offline'. Without it, such a job
  // backs off quietly as a failure would.
  whenOnline?(): Promise<void>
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
  // Offline: no job starts until whenOnline resolves.
  let paused = false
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
  // with room for one more. at is the pump's one reading of the clock (see pump).
  const nextJob = (at: number) => {
    const room = perChat()
    for (const pass of [0, 1]) {
      if (pass === 1 && room === 1) break
      for (const chatId of [...touched].reverse()) {
        const busy = active.get(chatId) ?? 0
        if ((pass === 0 ? busy > 0 : busy >= room) || (backoffs.get(chatId)?.retryAtMs ?? 0) > at) continue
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

  const fail = (chatId: string, reason: string, quiet = false) => {
    const failures = (backoffs.get(chatId)?.failures ?? 0) + 1
    backoffs.set(chatId, { failures, retryAtMs: now() + Math.min(retryMaxMs, retryBaseMs * 2 ** (failures - 1)) })
    if (quiet) return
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
      } else if (outcome === 'offline') {
        if (!options.whenOnline) fail(chatId, 'offline', true)
        else if (!paused) {
          paused = true
          void options.whenOnline().then(
            () => {
              paused = false
              pump()
            },
            () => (paused = false),
          )
        }
      } else if (outcome === 'again') {
        // Nothing to note: the chat is still touched (unless forgotten meanwhile), and the pump below starts its next job.
      } else if (outcome === 'done') {
        backoffs.delete(chatId)
        failing = false
      } else {
        fail(chatId, outcome.failed, outcome.quiet === true)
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
    // Offline: whenOnline pumps again once it's back.
    if (paused) return settleIdle()
    // One reading of the clock for both questions below: is a chat still backing off, and when to wake for it. Read
    // twice, a retry falling due in between was skipped as not yet due and then left out of the wake-up as already
    // due, and the chat sat with nothing scheduled until it was touched again.
    const at = now()
    for (let next = running < limit() ? nextJob(at) : undefined; next; next = running < limit() ? nextJob(at) : undefined) {
      running++
      active.set(next.chatId, (active.get(next.chatId) ?? 0) + 1)
      void runJob(next.chatId, next.job)
    }
    // Chats backing off: wake for the earliest retry. Chats that could run now wait for a job to end, which pumps again.
    const later = [...touched].map((chatId) => backoffs.get(chatId)?.retryAtMs ?? Infinity).filter((retryAt) => retryAt > at)
    const retryAtMs = Math.min(...later)
    if (retryAtMs < Infinity && timer === undefined) schedule(Math.max(0, retryAtMs - now()))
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
