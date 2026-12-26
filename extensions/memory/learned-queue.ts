// Learned's two background jobs, each with its prompt and how its reply is applied: the notice pass, which reads the
// user's new messages for rules, and the check of each rule the agent learned against the ones there are.
import type { CompletionRequest, ExtensionStorage, MemoryMessage } from '@kothar/extension-api'
import { parseLooseJson } from './json.ts'
import {
  agentLines,
  byFirstSource,
  changeState,
  cleanLine,
  cleanTopic,
  dedupe,
  GENERAL_TOPIC,
  globalText,
  isUserPin,
  linesText,
  matchTopic,
  normalized,
  readLines,
  readState,
  saidIn,
  stateNow,
  TOPIC_MARK,
  topicsOf,
  unqueueMerge,
  writeLines,
  type LearnedLine,
} from './learned.ts'
import { instructionsBlock, mergeInstructions } from './learned-prompts.ts'
import { callModel, waitOf } from './model-call.ts'
import { openJobQueue, type JobOutcome, type Timers } from './queue.ts'
import { redact } from './secrets.ts'
import { clip, oneLine } from './tree.ts'

export const NOTICE_DEBOUNCE_MS = 15_000
export const LEARNED_RETRY_BASE_MS = 30_000
export const NOTICE_MAX_ATTEMPTS = 3

// The background pass's model call failing, as its warnings start (shown in Debug mode; see onFailure).
const EXTRACT_FAILED = "Learned couldn't check new messages"
// The give-up as the user reads it: what happened to them in plain words, without the model's reply or try count,
// which they can't act on. The technical reason goes to the log (GAVE_UP_LOG).
export const GAVE_UP = 'Learned skipped a few messages it couldn\'t check, and goes on with new ones'
const GAVE_UP_LOG = (why: string) => console.warn(`Kothar Memory: ${EXTRACT_FAILED}: gave up after ${NOTICE_MAX_ATTEMPTS} tries: ${why}`)
// A chat that had messages before Learned existed: the first pass reads only this many of its latest.
export const BACKFILL_MESSAGES = 40
const USER_TEXT_MAX = 4_000
const TALK_TEXT_MAX = 600
const BATCH_MAX_CHARS = 24_000
// The most lines one new rule may take the place of: a reply naming more is read as a mistake, and only the rule is added.
const MERGE_MAX_REPLACED = 3

/**
 * The extractor's prompt: the list, the deleted lines, then the new messages (secrets taken out), and the user's own
 * instructions (globalText) when there are any, which it must not repeat.
 */
export function extractPrompt(current: LearnedLine[], dismissed: string[], messages: MemoryMessage[], global = '') {
  const list = current.map((line, i) => `${i + 1}. [${line.topic ?? GENERAL_TOPIC}] ${line.text}${line.from.length ? ` (from ${line.from.join(', ')})` : ''}`)
  const shown = messages.flatMap((m) => {
    if (m.kind !== 'user' && m.kind !== 'talk') return []
    const text = redact(clip(m.text, m.kind === 'user' ? USER_TEXT_MAX : TALK_TEXT_MAX))
    return [`<message id="${m.id}" kind="${m.kind === 'user' ? 'user' : 'agent'}">\n${text.replace(/<\/message/gi, '<\\/message')}\n</message>`]
  })
  return [
    `<current>\n${list.join('\n') || '(empty)'}\n</current>`,
    `<deleted>\n${dismissed.map((d) => `- ${d}`).join('\n') || '(none)'}\n</deleted>`,
    `<messages>\n${shown.join('\n')}\n</messages>`,
    ...(global ? [`The user's own instructions, which every session already gets. Never add a line they already say.\n${instructionsBlock(global)}`] : []),
  ].join('\n\n')
}

/**
 * The extractor's reply, applied: its list, minus lines the user deleted and secrets, plus every current line it
 * neither kept nor listed in removed (so a line goes only when a message replaced or revoked it). shown: the list the
 * model was shown, which its numbers count in. A line edited or removed since stays as it is now.
 */
export function applyExtraction(current: LearnedLine[], reply: Record<string, unknown>, dismissed: string[], messageCount: number, global = '', shown = current) {
  if (!Array.isArray(reply.lines)) return undefined
  const gone = new Set(dismissed.map(normalized))
  const numbers = new Set(Array.isArray(reply.removed) ? reply.removed : [])
  const removed = new Set(shown.filter((_, i) => numbers.has(i + 1)).map((line) => normalized(line.text)))
  // A line it kept keeps its topic; a new one takes the reply's, as the list spells it.
  const topicOf = new Map(current.map((line) => [normalized(line.text), line.topic]))
  const goneSince = new Set(shown.map((line) => normalized(line.text)).filter((key) => !topicOf.has(key)))
  const lines = reply.lines.flatMap((item) => {
    const raw = item as { text?: unknown; from?: unknown; topic?: unknown }
    // The list it was shown starts each line with "[Topic] ": a reply that kept it is read without.
    const line = cleanLine(typeof raw?.text === 'string' ? raw.text.replace(TOPIC_MARK, '') : raw?.text, raw?.from, messageCount)
    const key = line && normalized(line.text)
    if (!line || gone.has(key!) || removed.has(key!) || goneSince.has(key!)) return []
    // A new line the user's instructions say word for word is theirs already.
    if (!topicOf.has(key!) && saidIn(global, line.text)) return []
    const topic = topicOf.has(key!) ? topicOf.get(key!) : matchTopic(current, cleanTopic(raw?.topic))
    return [{ ...line, ...(topic && { topic }) }]
  })
  // Current lines the reply left out without listing them in removed are kept: a line goes only by a newer message.
  const texts = new Set(lines.map((line) => normalized(line.text)))
  const kept = current.filter((line) => !removed.has(normalized(line.text)) && !texts.has(normalized(line.text)))
  return dedupe([...kept, ...lines].sort(byFirstSource))
}

/** The merge check's prompt: the topics there are, the rules the new one is compared with (numbered), and the new one. */
export function mergePrompt(lines: LearnedLine[], candidates: LearnedLine[], line: LearnedLine, global = '') {
  const topics = topicsOf(lines).flatMap((topic) => (topic ? [`- ${topic}`] : []))
  const rules = candidates.map((l, i) => `${i + 1}. [${l.topic ?? GENERAL_TOPIC}] ${redact(l.text)}`)
  return [
    `<topics>\n${topics.join('\n') || '(none yet)'}\n</topics>`,
    ...(line.topic ? [`<suggested topic>${line.topic}</suggested topic>`] : []),
    `<rules>\n${rules.join('\n') || '(none)'}\n</rules>`,
    `<new>${redact(line.text)}</new>`,
    ...(global ? [instructionsBlock(global)] : []),
  ].join('\n\n')
}

/** What a new rule is compared with: its topic's lines and General's, or every line while it has no topic. */
export const mergeCandidates = (lines: LearnedLine[], line: LearnedLine) =>
  agentLines(lines).filter((l) => normalized(l.text) !== normalized(line.text) && (!line.topic || !l.topic || l.topic === line.topic))

/**
 * The merge check's reply, applied to the list as it is now: the new line takes the place of the lines it named
 * (their sources joined into its own) and gets its topic. Undefined when the new line is gone. A reply naming more
 * than MERGE_MAX_REPLACED lines, or none it was shown, replaces nothing.
 */
export function applyMerge(lines: LearnedLine[], candidates: LearnedLine[], text: string, reply: Record<string, unknown> | undefined) {
  const at = lines.findIndex((l) => !isUserPin(l) && normalized(l.text) === normalized(text))
  if (at < 0) return undefined
  const line = lines[at]!
  // The user's instructions already say it: it goes, and nothing else changes.
  if (reply?.covered === true) return { lines: lines.filter((_, i) => i !== at), line, old: [] as LearnedLine[], covered: true }
  const numbers = Array.isArray(reply?.same) ? [...new Set(reply.same.filter((n): n is number => Number.isInteger(n)))] : []
  const named = numbers.length <= MERGE_MAX_REPLACED ? numbers.flatMap((n) => (candidates[n - 1] ? [normalized(candidates[n - 1]!.text)] : [])) : []
  const old = lines.filter((l, i) => i !== at && !isUserPin(l) && named.includes(normalized(l.text)))
  const topic = line.topic ?? matchTopic(lines, cleanTopic(reply?.topic)) ?? old.find((l) => l.topic)?.topic
  const merged: LearnedLine = {
    text: line.text,
    from: [...new Set([...line.from, ...old.flatMap((l) => l.from)])].sort((a, b) => a - b),
    ...(topic && { topic }),
  }
  const next = lines.flatMap((l, i) => (i === at ? [merged] : old.includes(l) ? [] : [l]))
  return { lines: next, line: merged, old, covered: false }
}

export type LearnedChat = {
  messages: MemoryMessage[]
  storage: ExtensionStorage
  // Whether the background pass runs for the chat: Learned is on for it and it isn't a worker (a worker's messages
  // are its lead's, not the user's).
  notices: boolean
}

export type LearnedStoreDeps = {
  chat(chatId: string): LearnedChat | undefined
  complete(request: CompletionRequest): Promise<string>
  // The notice pass's instructions (learned-prompts.ts extractInstructions), read at each call: the rule as the user
  // left it, and the kinds they ticked.
  noticeInstructions(): string
  changed(chatId: string): void
  // A whole warning, ready to show (it starts with "Learned"). retrying true: it sorts itself out with nothing from the
  // user, so it shows only in Debug mode (host.error's retrying): the background pass failing and trying again, and
  // the pass giving up on a batch, since it goes on with new messages by itself. A reason that needs the user (a
  // sign-in, a usage limit) still shows outside Debug mode: the host reads that from the first failure's text.
  onFailure?(message: string, retrying: boolean): void
  // Resolves once Kothar is back online (host.whenOnline): the background pass and the merge check wait for it, with no
  // warning.
  whenOnline?(): Promise<void>
  // A rule the agent learned took the place of these lines (its check found it repeats or changes them).
  merged?(chatId: string, line: LearnedLine, old: LearnedLine[]): void
  // The user's global instructions as they are now ('' or undefined for none): Learned keeps nothing they say.
  global?(): string | undefined
  // A rule the agent learned was taken out again: the user's instructions already say it.
  covered?(chatId: string, line: LearnedLine): void
  debounceMs?: number
  // How long a learned rule waits for its check, so the rules of one reply go one after another.
  mergeDebounceMs?: number
  retryBaseMs?: number
  now?(): number
  timers?: Timers
}

type Job = { kind: 'extract'; from: number; to: number }

// Timers that don't keep the process alive: a pass waiting to run never holds Kothar (or a test) open.
const unrefTimers: Timers = {
  set(run, delayMs) {
    const handle = setTimeout(run, delayMs)
    handle.unref?.()
    return handle
  },
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

export const MERGE_DEBOUNCE_MS = 1_000

/**
 * The background pass: after a turn (touch), the chat's user messages since its cursor go to the summary model, which
 * returns the updated list. A call that fails is retried up to NOTICE_MAX_ATTEMPTS times, then that batch is skipped (the
 * cursor moves on). Beside it, each rule the learn tool added is checked against its topic (merge), once: if that
 * call fails the rule just stays as it was added, with no warning; offline, it waits until Kothar is back online.
 * Neither ever shortens the list to fit a size.
 */
export function openLearnedQueue(deps: LearnedStoreDeps) {
  const attempts = new Map<string, number>()
  // Each chat's pass that's reading now, and whether a message it reads was deleted since.
  const reading = new Map<string, { to: number; stale: boolean }>()
  const report = (message: string, retrying = false) => deps.onFailure?.(message, retrying)
  const timers = deps.timers ?? unrefTimers

  const queue = openJobQueue<Job>({
    debounceMs: deps.debounceMs ?? NOTICE_DEBOUNCE_MS,
    retryBaseMs: deps.retryBaseMs ?? LEARNED_RETRY_BASE_MS,
    retryMaxMs: 600_000,
    now: deps.now,
    timers,
    whenOnline: deps.whenOnline,
    // A job's own reasons are whole messages (they start with "Learned"); anything else was thrown while reading.
    onFailure: (reason) => report(reason.startsWith('Learned ') ? reason : `${EXTRACT_FAILED}: ${reason}`, true),
    find(chatId) {
      const chat = deps.chat(chatId)
      if (!chat?.notices) return undefined
      const state = stateNow(chat.storage)
      const count = chat.messages.length
      let from = state.cursor ?? Math.max(0, count - BACKFILL_MESSAGES)
      if (from > count) from = count
      // Read up to a batch's worth, ending after a user message; nothing from the user: the cursor just moves on.
      let chars = 0
      let lastUser = -1
      for (let id = from; id < count; id++) {
        const m = chat.messages[id]!
        chars += m.kind === 'user' ? Math.min(m.text.length, USER_TEXT_MAX) : m.kind === 'talk' ? Math.min(m.text.length, TALK_TEXT_MAX) : 0
        if (chars > BATCH_MAX_CHARS && lastUser >= 0) break
        if (m.kind === 'user') lastUser = id
      }
      if (lastUser < 0) {
        if (state.cursor !== count) changeState(chat.storage, (now) => ({ ...now, cursor: count }))
        return undefined
      }
      return { kind: 'extract', from, to: lastUser + 1 }
    },
    async work(chatId, job) {
      const chat = deps.chat(chatId)
      if (!chat) return () => 'drop'
      // The model sees and changes only the agent's lines: a message the user pinned is theirs.
      const lines = agentLines(readLines(chat.storage))
      const state = stateNow(chat.storage)
      const count = chat.messages.length
      const global = globalText(deps.global?.())
      const pass = { to: job.to, stale: false }
      reading.set(chatId, pass)
      const called = await callModel(deps.complete, {
        system: deps.noticeInstructions(),
        prompt: extractPrompt(lines, state.dismissed ?? [], chat.messages.slice(job.from, job.to), global),
        chatId,
      })
      const reply = called.kind === 'reply' ? parseLooseJson(called.text) : undefined
      return (): JobOutcome => {
        // Slept through or offline: not a try, so it runs again.
        const wait = waitOf(called)
        if (wait) return wait
        // A message it read was deleted: nothing it found counts, and it reads what's left.
        if (pass.stale) return 'again'
        // Read again: the user or the learn tool may have changed the list while the call ran.
        const all = readLines(chat.storage)
        const now = agentLines(all)
        const nowState = stateNow(chat.storage)
        const updated = reply && applyExtraction(now, reply, nowState.dismissed ?? [], count, global, lines)
        if (!updated) {
          const why =
            called.kind === 'failed' && called.reason
              ? called.reason
              : called.kind === 'reply' && !reply
                ? `the reply wasn't JSON (${clip(oneLine(called.text), 120) || 'empty'})`
                : 'the reply had no list'
          return failed(chatId, `${EXTRACT_FAILED}: ${why}`, () => {
            GAVE_UP_LOG(why)
            changeState(chat.storage, (state) => ({ ...state, cursor: job.to }))
          }, GAVE_UP)
        }
        attempts.delete(chatId)
        const next = [...updated, ...all.filter(isUserPin)]
        if (linesText(next) !== linesText(all)) writeLines(chat.storage, next)
        changeState(chat.storage, (state) => ({ ...state, cursor: job.to }))
        deps.changed(chatId)
        return 'done'
      }
    },
  })

  // Retried with backoff until the last attempt, then skipped (give up) and the chat goes on to its next job.
  const failed = (chatId: string, message: string, giveUp: () => void, gaveUp: string): JobOutcome => {
    const tries = (attempts.get(chatId) ?? 0) + 1
    if (tries < NOTICE_MAX_ATTEMPTS) {
      attempts.set(chatId, tries)
      return { failed: message }
    }
    attempts.delete(chatId)
    giveUp()
    // Skipping a batch needs nothing from the user and the pass goes on by itself: logged, and shown in Debug mode only.
    report(gaveUp, true)
    return 'done'
  }

  // The merge check, one rule at a time per chat, oldest first. Every outcome takes the rule off the waiting list (a
  // failed call leaves it as it was added, silently), but for a call slept through or made offline, which runs again.
  const merges = openJobQueue<{ text: string }>({
    debounceMs: deps.mergeDebounceMs ?? MERGE_DEBOUNCE_MS,
    retryBaseMs: deps.retryBaseMs ?? LEARNED_RETRY_BASE_MS,
    retryMaxMs: 600_000,
    now: deps.now,
    timers,
    whenOnline: deps.whenOnline,
    find(chatId) {
      const chat = deps.chat(chatId)
      const text = chat && readState(chat.storage).merging?.[0]
      return text ? { text } : undefined
    },
    async work(chatId, { text }) {
      const chat = deps.chat(chatId)
      if (!chat) return () => 'drop'
      const lines = readLines(chat.storage)
      const line = lines.find((l) => !isUserPin(l) && normalized(l.text) === normalized(text))
      const candidates = line ? mergeCandidates(lines, line) : []
      const global = globalText(deps.global?.())
      let reply: Record<string, unknown> | undefined
      let wait: ReturnType<typeof waitOf>
      // The user's instructions say it word for word: it goes with no call.
      if (line && saidIn(global, line.text)) reply = { covered: true }
      // Nothing to compare with (neither rules of its topic nor the user's instructions) and a topic already: no call.
      else if (line && (candidates.length || !line.topic || global)) {
        const called = await callModel(deps.complete, { system: mergeInstructions(!!global), prompt: mergePrompt(lines, candidates, line, global), chatId })
        wait = waitOf(called)
        if (called.kind === 'reply') reply = parseLooseJson(called.text)
      }
      return (): JobOutcome => {
        // Slept through or offline: the rule stays waiting, and its check runs again.
        if (wait) return wait
        unqueueMerge(chat.storage, text)
        if (!reply) return 'done'
        // Read again; the lines it named are matched by their words, so a list that changed meanwhile is safe.
        const result = applyMerge(readLines(chat.storage), candidates, text, reply)
        if (!result) return 'done'
        writeLines(chat.storage, result.lines)
        if (result.covered) deps.covered?.(chatId, result.line)
        else if (result.old.length) deps.merged?.(chatId, result.line, result.old)
        deps.changed(chatId)
        return 'done'
      }
    },
  })

  return {
    touch: (chatId: string) => queue.touch(chatId),
    // Messages from this one on were deleted, or moved: a pass that was reading one of them starts over.
    messagesRemoved(chatId: string, firstMessage: number) {
      const pass = reading.get(chatId)
      if (pass && firstMessage < pass.to) pass.stale = true
    },
    // A rule the learn tool added (queueMerge) is waiting for its check.
    merge: (chatId: string) => merges.touch(chatId),
    forget(chatId: string) {
      queue.forget(chatId)
      merges.forget(chatId)
      attempts.delete(chatId)
      reading.delete(chatId)
    },
    whenIdle: async () => {
      await merges.whenIdle()
      await queue.whenIdle()
    },
    close: () => {
      queue.close()
      merges.close()
    },
  }
}
