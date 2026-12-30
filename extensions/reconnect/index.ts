import type { ChatDetail, Extension, ExtensionHost, TurnErrorKind } from '@kothar/extension-api'

// Sent once the connection is back. Memory shows the agent its turn so far, so it picks up where it stopped.
export const CONTINUE_PROMPT =
  'The connection dropped during your last turn. Continue where you left off: check what you already finished ' +
  '(files, commands, replies above) and don’t redo it.'

// Sent once a usage limit the turn ran into has reset.
export const LIMIT_PROMPT =
  'Your last turn stopped at the account’s usage limit, which has now reset. Continue where you left off: check what ' +
  'you already finished (files, commands, replies above) and don’t redo it.'

// One of this extension's prompts as the user left it in Settings (host.prompt), else its default, as with a host
// that has no prompts (a test's).
const promptOf = (host: { prompt?: (id: string) => string } | undefined, id: string, fallback: string) =>
  typeof host?.prompt === 'function' ? host.prompt(id) : fallback

// Why a turn ended early: the network was down, the engine's service was (overloaded, 502/503/504/529), or the
// account ran into its usage limit.
export type Reason = 'network' | 'service' | 'limit'

// Only failures that time or the connection fixes, as the engine's adapter labelled them (TurnErrorKind): a Stop or an
// ordinary error is left alone.
export function reasonOf(errorKind: TurnErrorKind | undefined): Reason | undefined {
  if (errorKind === 'network') return 'network'
  if (errorKind === 'overloaded') return 'service'
  if (errorKind === 'rate_limit') return 'limit'
  return undefined
}

// A dropped connection waits for Kothar to be back online (host.whenOnline): the computer saying so, or, when it said
// online all along, a wait that doubles from 30 s, after which the continuation itself is the try. Kothar sends nothing
// to check the network.
// An unavailable service waits FIRST_MS, then each wait is twice as long, up to CAP_MS.
export const FIRST_MS = 5_000
export const CAP_MS = 5 * 60_000
// Continuations of one message before giving up, so a turn that keeps failing doesn't loop all night.
export const MAX_TRIES = 5

export const delayOf = (attempt: number, first = FIRST_MS, cap = CAP_MS) => Math.min(cap, first * 2 ** attempt)

// A usage limit waits until the time the engine said it resets, plus LIMIT_MARGIN_MS so the first call isn't early.
// Only what the engine reported counts: Kothar never asks a service when a limit lifts. When the engine didn't say,
// it tries after LIMIT_FIRST_MS, then twice as long each time, up to LIMIT_CAP_MS, and says so.
export const LIMIT_MARGIN_MS = 60_000
export const LIMIT_FIRST_MS = 15 * 60_000
export const LIMIT_CAP_MS = 2 * 60 * 60_000
// Resumes of one message that hit the limit again before giving up, so a limit that doesn't lift doesn't loop.
export const LIMIT_MAX_TRIES = 8
// The wait's timer reads the clock again at least this often. Node's timers stop while the Mac sleeps, so a long one
// would fire that much late; this way a wake past the time resumes within a minute, once.
export const CLOCK_CHECK_MS = 60_000
// Where pauses for a usage limit are kept (host.storage), so a restart picks them up: chat id → LimitWait.
export const LIMIT_FILE = 'limit-waits.json'

// What another extension gets with host.use(LIMIT_PAUSE): how it says a chat paused for a usage limit goes on sooner than
// the engine that stopped it resets, such as on another account or engine (Account switching). The pause's line then
// shows that time, and the chat goes on then, also after a restart or with that extension off.
export const LIMIT_PAUSE = 'usage-limit-pause'
export type LimitPause = {
  /** Moves the chat's pause up to at (epoch ms). False, and nothing changes: it isn't paused, or goes on by then anyway. */
  resumeBy(chatId: string, at: number): boolean
}
// The extension that moved a pause up goes on first, as it knows which account or engine is free. Reconnect carries the
// chat on this much later if it's still paused.
export const HANDOVER_MS = 5_000

export type ReconnectOptions = {
  now?: () => number
  firstMs?: number
  capMs?: number
  limitMarginMs?: number
  limitFirstMs?: number
  limitCapMs?: number
  clockCheckMs?: number
  handoverMs?: number
}

// A pause for a usage limit as saved: when to resume (epoch ms), whether that's the engine's reset time (else a
// guess on the backoff), and how many resumes this message has had.
type LimitWait = { at: number; known: boolean; tries: number }

type Pending = {
  reason: Reason
  engine: string
  since: number
  attempt: number
  timer?: ReturnType<typeof setTimeout>
  host: ExtensionHost
  maxWaitMs: number
  limit?: LimitWait
  // How much later than limit.at it resumes: HANDOVER_MS for one another extension moved up.
  after?: number
}

export function createReconnect(options: ReconnectOptions = {}): Extension {
  const { now = () => Date.now() } = options
  const first = options.firstMs ?? FIRST_MS
  const cap = options.capMs ?? CAP_MS
  const marginMs = options.limitMarginMs ?? LIMIT_MARGIN_MS
  const limitFirst = options.limitFirstMs ?? LIMIT_FIRST_MS
  const limitCap = options.limitCapMs ?? LIMIT_CAP_MS
  const clockCheck = options.clockCheckMs ?? CLOCK_CHECK_MS
  const handover = options.handoverMs ?? HANDOVER_MS
  const pending = new Map<string, Pending>()
  // Continuations sent for each chat's current message.
  const tries = new Map<string, number>()
  // Resumes after a usage limit for each chat's current message.
  const limitTries = new Map<string, number>()
  // Set while Kothar quits or the extension stops: holds end then without forgetting the saved pauses.
  let stopped = false

  // The saved pauses (LIMIT_FILE). A file that doesn't read counts as none.
  const savedLimits = (host: ExtensionHost): Record<string, LimitWait> => {
    try {
      const parsed: unknown = JSON.parse(host.storage.read(LIMIT_FILE) ?? '{}')
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
      return Object.fromEntries(
        Object.entries(parsed as Record<string, LimitWait>).filter(([, w]) => Number.isFinite(w?.at) && typeof w.known === 'boolean' && Number.isFinite(w.tries)),
      )
    } catch {
      return {}
    }
  }
  const saveLimit = (host: ExtensionHost, chatId: string, wait: LimitWait | undefined) => {
    const all = savedLimits(host)
    if (wait) all[chatId] = wait
    else if (!(chatId in all)) return
    else delete all[chatId]
    try {
      if (Object.keys(all).length) host.storage.write(LIMIT_FILE, JSON.stringify(all, null, 2) + '\n')
      else host.storage.remove(LIMIT_FILE)
    } catch (error) {
      host.error(`Couldn't save the pause for the usage limit: ${String(error)}`)
    }
  }

  // When the next try is, and when the wait ends, as Kothar words times: "in 40s", "in 2m"; "at 6:30 PM". Offline, the
  // next try is when Kothar is back online.
  const waitText = (host: ExtensionHost, reason: Reason, delay: number | undefined, endsAt: number) => {
    const ends = `gives up ${host.time.reset(endsAt, now())}`
    if (reason === 'network') return `Offline. Continues when the connection is back (${ends})`
    return `The engine’s service is unavailable. Trying again in ${host.time.span(delay ?? 0, { seconds: true })} (${ends})`
  }

  // One calm line: the chat goes on by itself, so nothing asks the user. "resumes at 7:31 AM", the time it will.
  const limitText = (host: ExtensionHost, { at, known }: LimitWait) =>
    known
      ? `Paused for usage limit · resumes ${host.time.reset(at, now())}`
      : `Paused for usage limit · reset time unknown, tries again ${host.time.reset(at, now())}`
  const showLimit = (chatId: string, wait: Pending & { limit: LimitWait }) =>
    wait.host.wait(chatId, {
      text: limitText(wait.host, wait.limit),
      buttons: [
        { id: 'now', label: 'Resume now', hint: 'If the limit hasn’t reset yet, it pauses again' },
        { id: 'cancel', label: 'Cancel', hint: 'Won’t resume; the turn ends as it is' },
      ],
      goesOn: true,
      keep: true,
    })

  // The bar's buttons stay the same; its text says when the next try is.
  const showWait = (chatId: string, wait: Pending, delay?: number) =>
    wait.host.wait(chatId, {
      text: waitText(wait.host, wait.reason, delay, wait.since + wait.maxWaitMs),
      buttons: [
        { id: 'now', label: 'Try now', primary: true },
        { id: 'cancel', label: 'Don’t continue', hint: 'Ends the turn as it is' },
      ],
    })

  const drop = (chatId: string) => {
    const wait = pending.get(chatId)
    if (!wait) return undefined
    clearTimeout(wait.timer)
    pending.delete(chatId)
    // A pause for a usage limit is forgotten for good, unless only Kothar's quit ended it.
    if (wait.limit && !stopped) saveLimit(wait.host, chatId, undefined)
    return wait
  }

  const continuedText = ({ reason, limit }: Pending) => {
    if (limit) return limit.known ? 'Usage limit reset, continued' : 'Trying again after the usage limit, continued'
    return reason === 'network' ? 'Connection back, continued' : 'Trying again, continued'
  }

  // Carries the chat on, then says so. Throws if Kothar refuses (its engine was turned off meanwhile): nothing is said
  // or counted then, and the wait stays as it was while the chat is still held.
  const resume = (chatId: string, wait: Pending) => {
    const prompt = wait.limit ? promptOf(wait.host, 'limit', LIMIT_PROMPT) : promptOf(wait.host, 'continue', CONTINUE_PROMPT)
    const counts = wait.limit ? limitTries : tries
    const done = wait.limit?.tries ?? tries.get(chatId) ?? 0
    // Counted before it runs, so a turn that fails at once already sees it.
    counts.set(chatId, done + 1)
    try {
      wait.host.continue(chatId, prompt)
    } catch (error) {
      counts.set(chatId, done)
      throw error
    }
    if (pending.get(chatId) === wait) drop(chatId)
    wait.host.note(chatId, continuedText(wait))
  }

  // The same when its time comes, with nobody there to try again: refused, the wait ends with why.
  const resumeAlone = (chatId: string, wait: Pending) => {
    try {
      resume(chatId, wait)
    } catch (error) {
      // No longer held: Kothar ended it already, so the error is all that's left to tell.
      if (pending.get(chatId) !== wait) throw error
      giveUp(chatId, `Couldn’t continue: ${error instanceof Error ? error.message : String(error)}`, true)
    }
  }

  // alone: Kothar gave up by itself, not at the user's word, so they hear of it even if they're away.
  const giveUp = (chatId: string, text: string, alone = false) => {
    const wait = drop(chatId)
    if (!wait) return
    wait.host.note(chatId, text)
    if (alone) wait.host.notify({ chatId, title: 'Reconnect gave up', body: text })
    // Lets the chat finish its turn: a worker reports the error to its lead, queued messages run.
    wait.host.endWait(chatId)
  }

  // The wait on a chat that's still held. Released some other way (Stop, the extension turned off), nothing holds it for
  // us any more.
  const held = (chatId: string) => {
    const wait = pending.get(chatId)
    if (wait && wait.host.chat(chatId)?.status !== 'waiting') return void drop(chatId)
    return wait
  }

  // Time to try (the service waited out, the connection back), or to stop waiting.
  const check = (chatId: string, ready: boolean) => {
    const wait = held(chatId)
    if (!wait) return
    if (ready) return resumeAlone(chatId, wait)
    return giveUp(chatId, `Still offline after ${wait.host.time.span(wait.maxWaitMs)}, so Kothar stopped waiting. Send a message to try again.`, true)
  }

  const schedule = (chatId: string, wait: Pending) => {
    const left = Math.max(0, wait.since + wait.maxWaitMs - now())
    const run = (ready: boolean) => () => {
      try {
        check(chatId, ready)
      } catch (error) {
        wait.host.error(String(error))
      }
    }
    if (wait.limit) {
      // Until the time, re-reading the clock at least every CLOCK_CHECK_MS, so sleep can't make it late or fire twice.
      showLimit(chatId, wait as Pending & { limit: LimitWait })
      const at = wait.limit.at + (wait.after ?? 0)
      const arm = () => {
        if (pending.get(chatId) !== wait) return
        const rest = at - now()
        if (rest <= 0) return run(true)()
        wait.timer = setTimeout(arm, Math.min(rest, clockCheck))
      }
      return arm()
    }
    if (wait.reason === 'network') {
      // Back online: continue. Meanwhile a timer looks, at least every CAP_MS, for the end of the longest wait.
      showWait(chatId, wait)
      void wait.host.whenOnline().then(() => pending.get(chatId) === wait && run(true)())
      const arm = () => {
        if (pending.get(chatId) !== wait) return
        const rest = wait.since + wait.maxWaitMs - now()
        if (rest <= 0) return run(false)()
        wait.timer = setTimeout(arm, Math.min(rest, cap))
      }
      return arm()
    }
    // An unavailable service needs time, not a network: it tries again after the wait.
    const delay = Math.min(delayOf(wait.attempt++, first, cap), left)
    showWait(chatId, wait, delay)
    wait.timer = setTimeout(run(true), delay)
  }

  // Holds a chat whose turn ran into its usage limit until it resets (or, unknown, until the next try), unless this
  // message has already been resumed LIMIT_MAX_TRIES times.
  const holdForLimit = (chatId: string, engine: string, resetsAt: string | undefined, host: ExtensionHost) => {
    const done = limitTries.get(chatId) ?? 0
    if (done >= LIMIT_MAX_TRIES) {
      limitTries.delete(chatId)
      const text = `Still at the usage limit after ${LIMIT_MAX_TRIES} tries, so Kothar stopped resuming. Send a message to try again.`
      host.note(chatId, text)
      host.notify({ chatId, title: 'Paused for usage limit', body: text })
      return
    }
    const reset = resetsAt ? Date.parse(resetsAt) : NaN
    // A reset time already past (a clock that's off) still waits the margin, never a spin.
    const known = Number.isFinite(reset)
    const at = known ? Math.max(reset, now()) + marginMs : now() + Math.min(limitCap, limitFirst * 2 ** done)
    const limit: LimitWait = { at, known, tries: done }
    const wait: Pending = { reason: 'limit', engine, since: now(), attempt: 0, host, maxWaitMs: 0, limit }
    pending.set(chatId, wait)
    saveLimit(host, chatId, limit)
    schedule(chatId, wait)
  }

  // LimitPause.resumeBy: the same pause with an earlier time, shown and saved.
  const resumeBy = (chatId: string, at: number) => {
    const wait = pending.get(chatId)
    if (!wait?.limit || !Number.isFinite(at) || at >= wait.limit.at || wait.host.chat(chatId)?.status !== 'waiting') return false
    clearTimeout(wait.timer)
    const limit: LimitWait = { ...wait.limit, at, known: true }
    const moved: Pending = { ...wait, limit, after: handover }
    pending.set(chatId, moved)
    saveLimit(wait.host, chatId, limit)
    schedule(chatId, moved)
    return true
  }

  return {
    id: 'reconnect',
    name: 'Reconnect',
    summary: 'Carries on after a dropped connection or a usage limit',
    docs: 'https://kothar.sh/docs/extensions/reconnect/',
    description:
      'When a turn ends because the connection dropped or the engine’s service was unavailable, wait for it to come ' +
      'back and continue the turn where it stopped. When it ends at a usage limit that nothing else takes over, ' +
      'pause until the limit resets and continue then, even after a restart. Works for spaces, subagents and Home.',
    enabledByDefault: true,
    // Part of Kothar: always on, with no switch.
    alwaysOn: true,
    provides: [LIMIT_PAUSE],
    prompts: [
      { id: 'continue', label: 'Sent to carry on once the connection is back', text: CONTINUE_PROMPT, where: 'message' },
      { id: 'limit', label: 'Sent to carry on once a usage limit resets', text: LIMIT_PROMPT, where: 'message' },
    ],
    settings: [
      {
        key: 'maxWait',
        label: 'Longest wait (minutes)',
        description:
          'How long a chat waits for the connection before giving up. It continues as soon as the computer is back ' +
          'online; Kothar sends nothing to check.',
        type: 'number',
        default: 120,
        min: 1,
        max: 24 * 60,
        integer: true,
      },
    ],
    onTurnStarted({ chat, continued }) {
      if (continued) return
      tries.delete(chat.id)
      limitTries.delete(chat.id)
    },
    // Called as the turn ends, so the wait holds the chat: a worker doesn't report yet, queued messages wait. A usage
    // limit is held too; if another extension takes the chat past it (Account switching's retry or continue on another
    // account or model), that ends the hold and the pause goes with it.
    onTurnCompleted({ chat, errorKind, resetsAt }, { values, host }) {
      const reason = reasonOf(errorKind)
      if (!reason) return
      drop(chat.id)
      if (reason === 'limit') return holdForLimit(chat.id, chat.engine, resetsAt, host)
      const done = tries.get(chat.id) ?? 0
      if (done >= MAX_TRIES) {
        const text = `The connection dropped again after ${MAX_TRIES} tries, so Kothar stopped continuing`
        host.note(chat.id, text)
        host.notify({ chatId: chat.id, title: 'Reconnect gave up', body: text })
        return
      }
      const maxWaitMs = Math.max(1, Number(values.maxWait) || 120) * 60_000
      const wait: Pending = { reason, engine: chat.engine, since: now(), attempt: 0, host, maxWaitMs }
      pending.set(chat.id, wait)
      schedule(chat.id, wait)
      host.note(chat.id, reason === 'network' ? 'The connection dropped' : 'The engine’s service was unavailable')
    },
    onWaitAction(chat, answer, { host }) {
      if (!pending.has(chat.id)) return host.endWait(chat.id)
      if ('message' in answer) {
        // The user's message runs instead, as a turn of its own.
        drop(chat.id)
        return host.endWait(chat.id)
      }
      if (answer.button === 'cancel') {
        return giveUp(chat.id, pending.get(chat.id)?.limit ? 'Not resuming after the usage limit' : 'Not continuing the dropped turn')
      }
      // Try now: the continuation is the check. Refused, the user sees why, and the wait goes on.
      const wait = held(chat.id)
      if (wait) resume(chat.id, wait)
    },
    // Stop, or anything else that ended the hold: nothing to resume.
    onStatusChanged(chat: ChatDetail, status) {
      if (status !== 'waiting') drop(chat.id)
    },
    onChatRemoved(chat) {
      drop(chat.id)
      tries.delete(chat.id)
      limitTries.delete(chat.id)
    },
    // Picks up the pauses for a usage limit saved before a restart: the core brings each chat back held (keep), and the
    // wait resumes at its time, at once if that passed while Kothar was closed. Turned off, holds end, and their checks
    // must too.
    onStart({ host }) {
      stopped = false
      host.provide(LIMIT_PAUSE, { resumeBy } satisfies LimitPause)
      for (const [chatId, limit] of Object.entries(savedLimits(host))) {
        const chat = host.chat(chatId)
        if (!chat || chat.status !== 'waiting' || pending.has(chatId)) {
          if (!pending.has(chatId)) saveLimit(host, chatId, undefined)
          continue
        }
        limitTries.set(chatId, limit.tries)
        const wait: Pending = { reason: 'limit', engine: chat.engine, since: now(), attempt: 0, host, maxWaitMs: 0, limit }
        pending.set(chatId, wait)
        schedule(chatId, wait)
      }
    },
    onStop() {
      stopped = true
      for (const chatId of [...pending.keys()]) drop(chatId)
    },
  }
}

export default createReconnect()
