import type { ChatDetail, Extension, ExtensionHost, TurnErrorKind } from '@kothar/extension-api'

// Sent once the connection is back. Memory shows the agent its turn so far, so it picks up where it stopped.
export const CONTINUE_PROMPT =
  'The connection dropped during your last turn. Continue where you left off: check what you already finished ' +
  '(files, commands, replies above) and don’t redo it.'

// One of this extension's prompts as the user left it in Settings (host.prompt), else its default, as with a host
// that has no prompts (a test's).
const promptOf = (host: { prompt?: (id: string) => string } | undefined, id: string, fallback: string) =>
  typeof host?.prompt === 'function' ? host.prompt(id) : fallback

// Why a turn ended early: the network was down, or the engine's service was (overloaded, 502/503/504/529).
export type Reason = 'network' | 'service'

// Only failures the connection explains, as the engine's adapter labelled them (TurnErrorKind): a Stop, a usage limit
// or an ordinary error is left alone.
export function reasonOf(errorKind: TurnErrorKind | undefined): Reason | undefined {
  if (errorKind === 'network') return 'network'
  if (errorKind === 'overloaded') return 'service'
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

export type ReconnectOptions = {
  now?: () => number
  firstMs?: number
  capMs?: number
}

type Pending = {
  reason: Reason
  engine: string
  since: number
  attempt: number
  timer?: ReturnType<typeof setTimeout>
  host: ExtensionHost
  maxWaitMs: number
}

export function createReconnect(options: ReconnectOptions = {}): Extension {
  const { now = () => Date.now() } = options
  const first = options.firstMs ?? FIRST_MS
  const cap = options.capMs ?? CAP_MS
  const pending = new Map<string, Pending>()
  // Continuations sent for each chat's current message.
  const tries = new Map<string, number>()

  // When the next try is, and when the wait ends, as Kothar words times: "in 40s", "in 2m"; "at 6:30 PM". Offline, the
  // next try is when Kothar is back online.
  const waitText = (host: ExtensionHost, reason: Reason, delay: number | undefined, endsAt: number) => {
    const ends = `gives up ${host.time.reset(endsAt, now())}`
    if (reason === 'network') return `Offline. Continues when the connection is back (${ends})`
    return `The engine’s service is unavailable. Trying again in ${host.time.span(delay ?? 0, { seconds: true })} (${ends})`
  }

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
    return wait
  }

  const resume = (chatId: string) => {
    const wait = drop(chatId)
    if (!wait) return
    tries.set(chatId, (tries.get(chatId) ?? 0) + 1)
    wait.host.note(chatId, wait.reason === 'network' ? 'Connection back, continued' : 'Trying again, continued')
    wait.host.continue(chatId, promptOf(wait.host, 'continue', CONTINUE_PROMPT))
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

  // Time to try (the service waited out, the connection back, or Try now): continue, unless the hold ended some other way.
  const check = (chatId: string, ready: boolean) => {
    const wait = pending.get(chatId)
    if (!wait) return
    clearTimeout(wait.timer)
    wait.timer = undefined
    // Released some other way (Stop, the extension turned off): nothing holds it for us any more.
    if (wait.host.chat(chatId)?.status !== 'waiting') return void drop(chatId)
    if (ready) return resume(chatId)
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

  return {
    id: 'reconnect',
    name: 'Reconnect',
    summary: 'Picks up a turn after the connection drops',
    docs: 'https://kothar.sh/docs/extensions/reconnect/',
    description:
      'When a turn ends because the connection dropped or the engine’s service was unavailable, wait for it to come ' +
      'back and continue the turn where it stopped. Works for spaces, subagents and Home.',
    enabledByDefault: true,
    // Part of Kothar: always on, with no switch.
    alwaysOn: true,
    prompts: [{ id: 'continue', label: 'Sent to carry on once the connection is back', text: CONTINUE_PROMPT, where: 'message' }],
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
      if (!continued) tries.delete(chat.id)
    },
    // Called as the turn ends, so the wait holds the chat: a worker doesn't report yet, queued messages wait.
    onTurnCompleted({ chat, errorKind }, { values, host }) {
      const reason = reasonOf(errorKind)
      if (!reason) return
      drop(chat.id)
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
      if (answer.button === 'cancel') return giveUp(chat.id, 'Not continuing the dropped turn')
      // Try now: the continuation is the check.
      check(chat.id, true)
    },
    // Stop, or anything else that ended the hold: nothing to resume.
    onStatusChanged(chat: ChatDetail, status) {
      if (status !== 'waiting') drop(chat.id)
    },
    onChatRemoved(chat) {
      drop(chat.id)
      tries.delete(chat.id)
    },
    // Only so onStop runs when the extension is turned off: holds end then, and their checks must too.
    onStart() {},
    onStop() {
      for (const chatId of [...pending.keys()]) drop(chatId)
    },
  }
}

export default createReconnect()
