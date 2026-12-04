// Pinned: rules, facts and messages kept in front of every session, so a standing rule from long ago ("always stack
// PRs") isn't lost when the summary tree compresses the message it came in. Three ways in: the user pins a message
// (its Pin button), the agent pins a rule with its pin tool, and a background pass after each turn reads the user's new
// messages with the summary model. The list is the chat's pinned.md, plain Markdown; the user edits, unpins or moves
// lines into an AGENTS.md (their own) from the Pinned section of the Context tab. Only the agent's lines are folded
// or replaced by the model: a message the user pinned stays as they pinned it until they unpin it.
import type { ChatEntry, CompletionRequest, ExtensionStorage, MemoryMessage } from '@kothar/extension-api'
import { openJobQueue, type JobOutcome, type Timers } from './queue.ts'

export const PINNED_FILE = 'pinned.md'
// The cursor (the first message not read yet), the lines the user deleted, and the chat's own switch.
export const PINNED_STATE_FILE = 'pinned.json'
// Before Pinned: Learned's files, and the Pins extension's (its pinned messages, by log entry). Read once and moved
// into pinned.md / pinned.json (migratePinned).
export const LEGACY_LEARNED_FILE = 'learned.md'
export const LEGACY_LEARNED_STATE_FILE = 'learned.json'
export const LEGACY_PINS_FILE = 'pins.json'
// Past this, the agent's lines are folded into fewer lines by the summary model.
export const PINNED_MAX_CHARS = 2_500
export const LINE_MAX_CHARS = 300
// A message the user pins is kept to this much (on one line); the whole message is a click (or a zoom) away.
export const MESSAGE_PIN_MAX_CHARS = 500
// What a session gets of the whole list at most. Past it, the oldest pinned messages are cut shorter, then left as a
// pointer to their message.
export const PINNED_BLOCK_MAX_CHARS = 6_000
export const SHORT_PIN_CHARS = 120
export const PIN_DEBOUNCE_MS = 15_000
export const PIN_RETRY_BASE_MS = 30_000
export const PIN_MAX_ATTEMPTS = 3

// Warnings, shown under the extension's name. Shortening a long list failing loses nothing: every pin is still used.
const NOTHING_LOST = 'Nothing was lost; every pin is still used.'
export const PINNED_TOO_LONG = `Pinned is over its size limit and couldn't be shortened. ${NOTHING_LOST}`
const EXTRACT_FAILED = "Pinned couldn't check new messages"
// A chat that had messages before Pinned existed: the first pass reads only this many of its latest.
export const BACKFILL_MESSAGES = 40
const USER_TEXT_MAX = 4_000
const TALK_TEXT_MAX = 600
const BATCH_MAX_CHARS = 24_000
const DISMISSED_MAX = 200
const TIMEOUT_MS = 180_000

// by: 'user' for a message the user pinned; the agent's lines (pin tool, background pass) have none.
export type PinnedLine = { text: string; from: number[]; by?: 'user' }
export type PinnedState = { cursor?: number; dismissed?: string[]; on?: boolean }

// What belongs in Pinned, shared by the background pass and the pin tool. Pinned is sent to every session, so it stays
// small: memory (summaries and zoom) already keeps everything else and finds it when the topic comes up.
export const PIN_RULE = [
  'Pin: standing rules, preferences and corrections about how the agent should work ("always…", "never…", "from now',
  'on…", "I prefer…"), plus the little lasting context needed in almost every session (what the project is, the',
  "user's role, the stack). Don't pin events, purchases, plans, dates, one-time personal details, task details, status,",
  'what was done, anything only needed when its topic comes up, or secrets: memory keeps those, and zoom finds them.',
  "Test: would a session that doesn't know this get something wrong, even though the user never mentions it? If not,",
  "don't pin it. Pin \"Never merge PRs\" and \"The project is a TypeScript desktop app\"; not \"Started a Spotify",
  'Family plan, billed on the 3rd".',
].join(' ')

// The kinds of thing the background pass notices (Settings → Memory Tree → Notice rules), each with the words it adds
// to the pass's instructions when only some are ticked.
export const NOTICE_KINDS = {
  noticeRules: 'standing rules and preferences about how the agent should work ("always…", "never…", "I prefer…")',
  noticeCorrections: 'corrections the user makes to how the agent worked, as the rule they imply',
  noticeFacts: "the little core context every session needs about the user or the project (their role, what it is, its stack)",
} as const
export type NoticeKind = keyof typeof NOTICE_KINDS
export const NOTICE_KIND_KEYS = Object.keys(NOTICE_KINDS) as NoticeKind[]

/**
 * The background pass's instructions: the rule for what counts (the user's edit of it, else PIN_RULE), then, when only
 * some kinds are ticked, which ones, then the reply's format, which the user can't change, so an edit never breaks it.
 */
export function extractInstructions(rule: string = PIN_RULE, kinds: readonly NoticeKind[] = NOTICE_KIND_KEYS): string {
  const only = kinds.length && kinds.length < NOTICE_KIND_KEYS.length
  return [
    'You keep a short list of what an AI coding agent must remember from its chat with a user in every session, because',
    'older messages get summarized away.',
    rule.trim() || PIN_RULE,
    ...(only ? ['', `Add only these kinds of line: ${kinds.map((kind) => NOTICE_KINDS[kind]).join('; ')}. Add nothing else, even if the rule above would.`] : []),
    ...EXTRACT_FORMAT,
  ].join('\n')
}

const EXTRACT_FORMAT = [
  '',
  'You get the current list (numbered, each with the ids of the messages it came from), lines the user deleted (never',
  'add these back, nor anything that says the same), and the new messages. Reply with JSON only:',
  '{"lines":[{"text":"…","from":[ids]}],"removed":[numbers of current lines]}',
  '- lines is the whole updated list: every current line you keep (same text and from), then new ones.',
  '- When a new message revokes or changes a current line, put its number in removed and, if changed, add the new',
  '  rule as a new line. Newer wins: "actually, do merge it" replaces "never merge".',
  "- A new line's from is the id of the message it came from. Write each line as one short sentence, under 200",
  "  characters, in the user's terms.",
  '- Nothing new: return the current list unchanged.',
]

export const EXTRACT_INSTRUCTIONS = extractInstructions()

export const FOLD_PINNED_INSTRUCTIONS = [
  'This list of rules and facts an AI agent keeps is too long. Merge lines that say similar things and shorten the',
  'oldest, until the whole list is under the size given. Never drop a rule or fact: every line must survive in some',
  "line. Each line's from must list every message id of the lines merged into it.",
  'Reply with JSON only: {"lines":[{"text":"…","from":[ids]}]}',
].join('\n')

export const PIN_TOOL_INSTRUCTIONS =
  "Pinned in this chat (in your instructions) holds messages the user pins (you pinned N); Learned in this chat, your " +
  "own items (from N). Every session gets both after the user's instructions. Note to Learned with pin on your own, at once " +
  'and without asking, when the user states something that passes this rule; when they change or revoke one, pin the ' +
  'new one with replaces, or unpin the old. Unpin your own Learned items once they are out of date. If they ask you to ' +
  'remember something, pin it.\n' +
  PIN_RULE

export const PIN_DESCRIPTION =
  'Note a standing rule, preference or correction (or core project context) in Learned, which every later session of ' +
  'this chat gets. Call it yourself, without asking, as soon as the user states one. Only if a session that ' +
  "doesn't know it would get something wrong; events, plans, dates, task details and secrets stay in memory. " +
  'replaces: an earlier line (its number or words) this one replaces.'

const LINES_SCHEMA = {
  type: 'object',
  properties: {
    lines: {
      type: 'array',
      items: {
        type: 'object',
        properties: { text: { type: 'string' }, from: { type: 'array', items: { type: 'integer' } } },
        required: ['text'],
      },
    },
    removed: { type: 'array', items: { type: 'integer' } },
  },
  required: ['lines'],
}

// Text that looks like a credential. Pinned never keeps one, and the background pass never sends one to the model.
const SECRET_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{6,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{10,}/g,
  /\bAKIA[0-9A-Z]{12,}/g,
  /\bxox[abposr]-[A-Za-z0-9-]{8,}/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]+)?/g,
  /\b(?:password|passwd|pwd|secret|token|api[_ -]?key|access[_ -]?key)\s*(?:is\s*)?[:=]\s*\S{4,}/gi,
  // A long run of mixed letters and digits, as random keys are.
  /\b(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[a-z])(?=[A-Za-z0-9+/_-]*[A-Z])[A-Za-z0-9+/_-]{32,}\b/g,
]
export const looksSecret = (text: string) => SECRET_PATTERNS.some((pattern) => new RegExp(pattern.source, pattern.flags.replace('g', '')).test(text))
export const redact = (text: string) => SECRET_PATTERNS.reduce((out, pattern) => out.replace(pattern, '[secret]'), text)

// For telling two lines apart: case, punctuation and spacing don't count.
export const normalized = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

// A line's source: "(from 12, 40)", the agent's, or "(you pinned 12)", a message the user pinned.
const SOURCE = /\s*\((from|you pinned) ((?:\d+)(?:,\s*\d+)*)\)$/
const SOURCE_TAIL = /\s*\((?:from|you pinned) [\d,\s]+\)$/

/** The lines of a pinned.md: "- text (from 12, 40)", or "- text (you pinned 12)". Anything else is skipped. */
export function parsePinned(text: string | undefined): PinnedLine[] {
  const lines: PinnedLine[] = []
  for (const raw of (text ?? '').split('\n')) {
    const match = raw.match(/^\s*[-*]\s+(.*?)\s*$/)
    if (!match?.[1]) continue
    const from = match[1].match(SOURCE)
    const body = from ? match[1].slice(0, from.index) : match[1]
    if (!body.trim()) continue
    const ids = from ? from[2]!.split(/,\s*/).map(Number) : []
    lines.push({ text: body.trim(), from: ids, ...(from?.[1] === 'you pinned' && { by: 'user' as const }) })
  }
  return lines
}

export const lineText = ({ text, from, by }: PinnedLine) =>
  `- ${text}${from.length ? ` (${by === 'user' ? 'you pinned' : 'from'} ${from.join(', ')})` : ''}`
export const pinnedText = (lines: PinnedLine[]) => (lines.length ? lines.map(lineText).join('\n') + '\n' : '')
export const pinnedChars = (lines: PinnedLine[]) => pinnedText(lines).length
export const isUserPin = (line: PinnedLine) => line.by === 'user'
// The agent's lines: the ones the model folds, replaces and counts against PINNED_MAX_CHARS.
export const agentLines = (lines: PinnedLine[]) => lines.filter((line) => !isUserPin(line))
// The user's pins put back among the agent's lines, each in the order of its source message.
export const withUserPins = (all: PinnedLine[], agent: PinnedLine[]) => {
  const user = all.filter(isUserPin)
  if (!user.length) return agent
  return [...agent, ...user].sort(byFirstSource)
}

/** A line as Pinned keeps it: one line, cut short, no secret. Undefined for an empty or secret one. */
export function cleanLine(text: unknown, from: unknown, messageCount: number): PinnedLine | undefined {
  if (typeof text !== 'string') return undefined
  const clean = clip(oneLine(text).replace(/^[-*]\s+/, '').replace(SOURCE_TAIL, ''), LINE_MAX_CHARS)
  if (!clean || looksSecret(clean)) return undefined
  const ids = Array.isArray(from) ? from.filter((id): id is number => Number.isInteger(id) && id >= 0 && id < messageCount) : []
  return { text: clean, from: [...new Set(ids)].sort((a, b) => a - b) }
}

/**
 * A message the user pinned, as Pinned keeps it: on one line, any secret taken out, cut at MESSAGE_PIN_MAX_CHARS.
 * Undefined for an empty one.
 */
export function messagePin(text: string, id: number): PinnedLine | undefined {
  const clean = clip(redact(oneLine(text)).replace(SOURCE_TAIL, ''), MESSAGE_PIN_MAX_CHARS)
  return clean ? { text: clean, from: [id], by: 'user' } : undefined
}

/** The user's pin of message id, if they pinned it. */
export const userPinOf = (lines: PinnedLine[], id: number) => lines.findIndex((line) => isUserPin(line) && line.from[0] === id)

/** Pins message id for the user, or unpins it if it was pinned. */
export function toggleUserPin(lines: PinnedLine[], id: number, text: string): PinnedLine[] {
  const at = userPinOf(lines, id)
  if (at >= 0) return lines.filter((_, i) => i !== at)
  const pin = messagePin(text, id)
  return pin ? withUserPins([...lines, pin], agentLines(lines)) : lines
}

const dedupe = (lines: PinnedLine[]) => {
  const seen = new Set<string>()
  return lines.filter((line) => {
    const key = normalized(line.text)
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Where each memory message is in the chat's log (the core's numbering: memory.ts), message id → entry index. */
export function messageEntries(entries: ChatEntry[]): number[] {
  const at: number[] = []
  entries.forEach((entry, index) => {
    const counts =
      entry.type === 'user.message' ||
      entry.type === 'worker.report' ||
      entry.type === 'text.completed' ||
      entry.type === 'tool.started' ||
      entry.type === 'tool.completed' ||
      ((entry.type === 'turn.completed' || entry.type === 'session.ended') && !!(entry as { error?: string }).error)
    if (counts) at.push(index)
  })
  return at
}

const parseJson = (reply: string): Record<string, unknown> | undefined => {
  const start = reply.indexOf('{')
  if (start < 0) return undefined
  try {
    const parsed: unknown = JSON.parse(reply.slice(start, reply.lastIndexOf('}') + 1))
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

/** The extractor's prompt: the list, the deleted lines, then the new messages (secrets taken out). */
export function extractPrompt(current: PinnedLine[], dismissed: string[], messages: MemoryMessage[]) {
  const list = current.map((line, i) => `${i + 1}. ${line.text}${line.from.length ? ` (from ${line.from.join(', ')})` : ''}`)
  const shown = messages.flatMap((m) => {
    if (m.kind !== 'user' && m.kind !== 'talk') return []
    const text = redact(clip(m.text, m.kind === 'user' ? USER_TEXT_MAX : TALK_TEXT_MAX))
    return [`<message id="${m.id}" kind="${m.kind === 'user' ? 'user' : 'agent'}">\n${text.replace(/<\/message/gi, '<\\/message')}\n</message>`]
  })
  return [
    `<current>\n${list.join('\n') || '(empty)'}\n</current>`,
    `<deleted>\n${dismissed.map((d) => `- ${d}`).join('\n') || '(none)'}\n</deleted>`,
    `<messages>\n${shown.join('\n')}\n</messages>`,
  ].join('\n\n')
}

/**
 * The extractor's reply, applied: its list, minus lines the user deleted and secrets, plus every current line it
 * neither kept nor listed in removed (so a line goes only when a message replaced or revoked it).
 */
export function applyExtraction(current: PinnedLine[], reply: Record<string, unknown>, dismissed: string[], messageCount: number) {
  if (!Array.isArray(reply.lines)) return undefined
  const gone = new Set(dismissed.map(normalized))
  const removed = new Set(Array.isArray(reply.removed) ? reply.removed.filter((n) => Number.isInteger(n)) : [])
  const removedTexts = new Set(current.filter((_, i) => removed.has(i + 1)).map((line) => normalized(line.text)))
  const lines = reply.lines.flatMap((item) => {
    const raw = item as { text?: unknown; from?: unknown }
    const line = cleanLine(raw?.text, raw?.from, messageCount)
    const key = line && normalized(line.text)
    return line && !gone.has(key!) && !removedTexts.has(key!) ? [line] : []
  })
  // Current lines the reply left out without listing them in removed are kept: a line goes only by a newer message.
  const texts = new Set(lines.map((line) => normalized(line.text)))
  const kept = current.filter((line, i) => !removed.has(i + 1) && !texts.has(normalized(line.text)))
  return dedupe([...kept, ...lines].sort(byFirstSource))
}

// Old lines a fold lost: one whose words aren't kept and whose sources aren't all in a merged line comes back.
const keptBack = (current: PinnedLine[], lines: PinnedLine[]) => {
  const texts = new Set(lines.map((line) => normalized(line.text)))
  const sources = new Set(lines.flatMap((line) => line.from))
  return current.filter((line) => {
    if (texts.has(normalized(line.text))) return false
    return !(line.from.length && line.from.every((id) => sources.has(id)))
  })
}

function byFirstSource(a: PinnedLine, b: PinnedLine) {
  return (a.from[0] ?? Infinity) - (b.from[0] ?? Infinity)
}

/** A fold's reply, applied: its lines, plus any old line whose sources it lost (nothing is dropped). */
export function applyFold(current: PinnedLine[], reply: Record<string, unknown>, messageCount: number) {
  if (!Array.isArray(reply.lines)) return undefined
  const lines = reply.lines.flatMap((item) => {
    const raw = item as { text?: unknown; from?: unknown }
    const line = cleanLine(raw?.text, raw?.from, messageCount)
    return line ? [line] : []
  })
  return dedupe([...lines, ...keptBack(current, lines)])
}

export type PinnedChat = {
  messages: MemoryMessage[]
  storage: ExtensionStorage
  // Whether the background pass runs for the chat: Pinned is on for it and it isn't a worker (a worker's messages
  // are its lead's, not the user's).
  notices: boolean
}

export type PinnedStoreDeps = {
  chat(chatId: string): PinnedChat | undefined
  complete(request: CompletionRequest): Promise<string>
  changed(chatId: string): void
  // A whole warning, ready to show (it starts with "Pinned").
  onFailure?(message: string): void
  debounceMs?: number
  retryBaseMs?: number
  now?(): number
  timers?: Timers
}

export const readLines = (storage: ExtensionStorage) => parsePinned(storage.read(PINNED_FILE))
export const readState = (storage: ExtensionStorage): PinnedState => {
  try {
    const parsed = JSON.parse(storage.read(PINNED_STATE_FILE) ?? '{}') as PinnedState
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}
export const writeState = (storage: ExtensionStorage, state: PinnedState) => storage.write(PINNED_STATE_FILE, JSON.stringify(state, null, 2) + '\n')
export const writeLines = (storage: ExtensionStorage, lines: PinnedLine[]) => {
  if (lines.length) storage.write(PINNED_FILE, pinnedText(lines))
  else storage.remove(PINNED_FILE)
}
export const dismiss = (storage: ExtensionStorage, text: string) => {
  const state = readState(storage)
  const dismissed = [...(state.dismissed ?? []).filter((d) => normalized(d) !== normalized(text)), text].slice(-DISMISSED_MAX)
  writeState(storage, { ...state, dismissed })
}

type Job = { kind: 'extract'; from: number; to: number } | { kind: 'fold' }

// Timers that don't keep the process alive: a pass waiting to run never holds Kothar (or a test) open.
const unrefTimers: Timers = {
  set(run, delayMs) {
    const handle = setTimeout(run, delayMs)
    handle.unref?.()
    return handle
  },
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

/**
 * The background pass: after a turn (touch), the chat's user messages since its cursor go to the summary model, which
 * returns the updated list; a list over the cap is folded first. A call that fails is retried up to PIN_MAX_ATTEMPTS
 * times, then that batch is skipped (the cursor moves on) and a fold is left as it was.
 */
export function openPinnedQueue(deps: PinnedStoreDeps) {
  const attempts = new Map<string, number>()
  // The size (pinnedChars) of a list that couldn't be shortened. It isn't tried again until it's smaller than that,
  // after a pin is removed or edited: a new pin only makes it longer, so trying again would just waste a model call
  // and show the same warning. Kept in memory only, so a restart tries once more.
  const unfoldable = new Map<string, number>()
  const report = (message: string) => deps.onFailure?.(message)

  const queue = openJobQueue<Job>({
    debounceMs: deps.debounceMs ?? PIN_DEBOUNCE_MS,
    retryBaseMs: deps.retryBaseMs ?? PIN_RETRY_BASE_MS,
    retryMaxMs: 600_000,
    now: deps.now,
    timers: deps.timers ?? unrefTimers,
    // A job's own reasons are whole messages (they start with "Pinned"); anything else was thrown while reading.
    onFailure: (reason) => report(reason.startsWith('Pinned ') ? reason : `${EXTRACT_FAILED}: ${reason}`),
    find(chatId) {
      const chat = deps.chat(chatId)
      if (!chat) return undefined
      const size = pinnedChars(agentLines(readLines(chat.storage)))
      if (size <= PINNED_MAX_CHARS) unfoldable.delete(chatId)
      else if (size < (unfoldable.get(chatId) ?? Infinity)) return { kind: 'fold' }
      // Over the cap and couldn't be shortened: new messages are still checked for rules.
      if (!chat.notices) return undefined
      const state = readState(chat.storage)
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
        if (state.cursor !== count) writeState(chat.storage, { ...state, cursor: count })
        return undefined
      }
      return { kind: 'extract', from, to: lastUser + 1 }
    },
    async work(chatId, job) {
      const chat = deps.chat(chatId)
      if (!chat) return () => 'drop'
      // The model sees and changes only the agent's lines: a message the user pinned is theirs.
      const lines = agentLines(readLines(chat.storage))
      const state = readState(chat.storage)
      const count = chat.messages.length
      let reply: Record<string, unknown> | undefined
      let reason = ''
      try {
        const text =
          job.kind === 'fold'
            ? await deps.complete({
                system: FOLD_PINNED_INSTRUCTIONS,
                prompt: `Fit the list in ${PINNED_MAX_CHARS} characters.\n\n<list>\n${pinnedText(lines)}</list>`,
                schema: LINES_SCHEMA,
                timeoutMs: TIMEOUT_MS,
                chatId,
              })
            : await deps.complete({
                system: EXTRACT_INSTRUCTIONS,
                prompt: extractPrompt(lines, state.dismissed ?? [], chat.messages.slice(job.from, job.to)),
                schema: LINES_SCHEMA,
                timeoutMs: TIMEOUT_MS,
                chatId,
              })
        reply = parseJson(text)
        if (!reply) reason = `the reply wasn't JSON (${clip(oneLine(text), 120) || 'empty'})`
      } catch (error) {
        reason = error instanceof Error ? error.message : String(error)
      }
      return (): JobOutcome => {
        // Read again: the user or the pin tool may have changed the list while the call ran.
        const all = readLines(chat.storage)
        const now = agentLines(all)
        const nowState = readState(chat.storage)
        if (job.kind === 'fold') {
          const folded = reply && pinnedText(now) === pinnedText(lines) ? applyFold(now, reply, count) : undefined
          if (folded && pinnedChars(folded) <= PINNED_MAX_CHARS) {
            attempts.delete(chatId)
            writeLines(chat.storage, withUserPins(all, folded))
            deps.changed(chatId)
            return 'done'
          }
          // The list changed while the call ran: try again on the new list.
          if (!reason && pinnedText(now) !== pinnedText(lines)) return 'done'
          const giveUp = () => unfoldable.set(chatId, pinnedChars(now))
          // The model answered, but its list didn't fit: asking again rarely helps, so stop now, with one warning.
          if (!reason) {
            attempts.delete(chatId)
            giveUp()
            report(PINNED_TOO_LONG)
            return 'done'
          }
          return failed(chatId, `Pinned couldn't shorten its list: ${reason}. ${NOTHING_LOST}`, giveUp, `Pinned gave up shortening its list after ${PIN_MAX_ATTEMPTS} tries: ${reason}. ${NOTHING_LOST}`)
        }
        const updated = reply && applyExtraction(now, reply, nowState.dismissed ?? [], count)
        if (!updated) {
          const why = reason || 'the reply had no list'
          return failed(chatId, `${EXTRACT_FAILED}: ${why}`, () => writeState(chat.storage, { ...nowState, cursor: job.to }), `${EXTRACT_FAILED}: gave up after ${PIN_MAX_ATTEMPTS} tries: ${why}`)
        }
        attempts.delete(chatId)
        if (pinnedText(updated) !== pinnedText(now)) writeLines(chat.storage, withUserPins(all, updated))
        writeState(chat.storage, { ...nowState, cursor: job.to })
        deps.changed(chatId)
        return 'done'
      }
    },
  })

  // Retried with backoff until the last attempt, then skipped (give up) and the chat goes on to its next job.
  const failed = (chatId: string, message: string, giveUp: () => void, gaveUp: string): JobOutcome => {
    const tries = (attempts.get(chatId) ?? 0) + 1
    if (tries < PIN_MAX_ATTEMPTS) {
      attempts.set(chatId, tries)
      return { failed: message }
    }
    attempts.delete(chatId)
    giveUp()
    report(gaveUp)
    return 'done'
  }

  return {
    touch: (chatId: string) => queue.touch(chatId),
    forget(chatId: string) {
      queue.forget(chatId)
      attempts.delete(chatId)
      unfoldable.delete(chatId)
    },
    whenIdle: () => queue.whenIdle(),
    close: () => queue.close(),
  }
}

/** A line the user or agent names: its number in the list (from 1), or its words (the closest match). */
export function findLine(lines: PinnedLine[], which: unknown): number {
  if (typeof which === 'number' || (typeof which === 'string' && /^\s*\d+\s*$/.test(which))) {
    const index = Number(which) - 1
    return index >= 0 && index < lines.length ? index : -1
  }
  if (typeof which !== 'string' || !normalized(which)) return -1
  const wanted = normalized(which.replace(/^[-*]\s+/, '').replace(SOURCE_TAIL, ''))
  const exact = lines.findIndex((line) => normalized(line.text) === wanted)
  if (exact >= 0) return exact
  return lines.findIndex((line) => normalized(line.text).includes(wanted) || wanted.includes(normalized(line.text)))
}

/**
 * The list cut to fit a session (PINNED_BLOCK_MAX_CHARS): while it's over, the oldest message the user pinned is cut
 * to SHORT_PIN_CHARS, then, all of them short and still over, the oldest becomes a pointer to its message. The agent's
 * lines are folded by the model instead (PINNED_MAX_CHARS), so they're kept whole here.
 */
export function fitPinned(lines: PinnedLine[], max = PINNED_BLOCK_MAX_CHARS): PinnedLine[] {
  const out = lines.map((line) => ({ ...line }))
  const size = () => pinnedChars(out)
  for (const line of out) {
    if (size() <= max) return out
    if (isUserPin(line) && line.text.length > SHORT_PIN_CHARS) line.text = clip(line.text, SHORT_PIN_CHARS)
  }
  for (const line of out) {
    if (size() <= max) return out
    if (isUserPin(line)) line.text = '(a pinned message: zoom to read it)'
  }
  return out
}

/** Pinned and Learned as a session reads them, each its own block: what's on in the chain, the space's (a worker's
 * lead's) first. Pinned holds the messages the user pinned, Learned the agent's own lines. max: past it (both
 * together, per chat), long pinned messages are cut short (fitPinned); Infinity gives the lists whole. */
export function pinnedBlocks(parts: { lines: PinnedLine[]; parent?: boolean }[], max = PINNED_BLOCK_MAX_CHARS): { pinned: string; learned: string } {
  const fitted = parts.map(({ lines, parent }) => ({ lines: fitPinned(lines, max), parent }))
  const blockOf = (kind: 'pinned' | 'learned') =>
    fitted
      .flatMap(({ lines, parent }) => {
        const kept = lines.filter((line) => isUserPin(line) === (kind === 'pinned'))
        if (!kept.length) return []
        const heading =
          kind === 'pinned'
            ? parent
              ? "Pinned in your lead's chat (zoom with parent: true to open a source message):"
              : 'Pinned in this chat: messages the user pinned. (you pinned N) is the message, cut short if long; open it with zoom(N, 1).'
            : parent
              ? "Learned in your lead's chat (zoom with parent: true to open a source message):"
              : 'Learned in this chat: rules and facts kept from earlier in the chat. (from N) is the message a rule came from; open it with zoom(N, 1). The user’s own instructions above win if they disagree.'
        return [`${heading}\n${kept.map(lineText).join('\n')}`]
      })
      .join('\n\n')
  return { pinned: blockOf('pinned'), learned: blockOf('learned') }
}

/**
 * Moves a chat's lists from before Pinned into pinned.md and pinned.json, once, losing nothing: Learned's lines
 * (learned.md) and state (learned.json), and the Pins extension's pinned messages (pins.json, by log entry), each read
 * again from the chat's log through pinOf. The old files go only after the new ones are written. A pin whose message
 * is gone from the log was already dropped by Pins, and is here too. Returns whether anything moved.
 */
export function migratePinned(storage: ExtensionStorage, pinOf: (entry: number) => PinnedLine | undefined): boolean {
  const learned = storage.read(LEGACY_LEARNED_FILE)
  const learnedState = storage.read(LEGACY_LEARNED_STATE_FILE)
  const pins = storage.read(LEGACY_PINS_FILE)
  if (learned === undefined && learnedState === undefined && pins === undefined) return false
  let lines = readLines(storage)
  const has = (line: PinnedLine) =>
    lines.some((l) => (isUserPin(line) ? isUserPin(l) && l.from[0] === line.from[0] : !isUserPin(l) && normalized(l.text) === normalized(line.text)))
  for (const line of parsePinned(learned)) if (!has(line)) lines = [...lines, line]
  for (const entry of legacyPinEntries(pins)) {
    const pin = pinOf(entry)
    if (pin && !has(pin)) lines = [...lines, pin]
  }
  writeLines(storage, [...lines].sort(byFirstSource))
  if (learnedState !== undefined) {
    let old: PinnedState = {}
    try {
      old = (JSON.parse(learnedState) as PinnedState) ?? {}
    } catch {
      old = {}
    }
    const now = readState(storage)
    const dismissed = [...new Set([...(old.dismissed ?? []), ...(now.dismissed ?? [])])].slice(-DISMISSED_MAX)
    writeState(storage, {
      ...old,
      ...now,
      ...(dismissed.length && { dismissed }),
      ...(now.cursor === undefined && old.cursor !== undefined && { cursor: old.cursor }),
    })
  }
  for (const name of [LEGACY_LEARNED_FILE, LEGACY_LEARNED_STATE_FILE, LEGACY_PINS_FILE]) storage.remove(name)
  return true
}

// The log entries a pins.json lists ({ pins: [{ entry, pinnedAt }] }, or a bare list). A broken file lists none.
function legacyPinEntries(text: string | undefined): number[] {
  if (!text) return []
  try {
    const parsed: unknown = JSON.parse(text)
    const list = Array.isArray(parsed) ? parsed : (parsed as { pins?: unknown })?.pins
    if (!Array.isArray(list)) return []
    const entries = list.map((pin) => (pin as { entry?: unknown })?.entry).filter((e): e is number => Number.isInteger(e) && (e as number) >= 0)
    return [...new Set(entries)]
  } catch {
    return []
  }
}

/**
 * The user's pins after messages were deleted: each keeps pointing at its message, whose id may have moved, and a pin of
 * a deleted message goes. nowEntries: where each message is in the log now (messageEntries); removed: the log entries
 * deleted, which were messages. The agent's lines are left as they are (the caller drops theirs and reads again).
 */
export function remapUserPins(lines: PinnedLine[], nowEntries: number[], removed: number[]): PinnedLine[] {
  const gone = new Set(removed)
  const before = [...new Set([...nowEntries, ...removed])].sort((a, b) => a - b)
  return lines.flatMap((line) => {
    if (!isUserPin(line)) return [line]
    const entry = before[line.from[0] ?? -1]
    if (entry === undefined || gone.has(entry)) return []
    const id = nowEntries.indexOf(entry)
    return id < 0 ? [] : [{ ...line, from: [id] }]
  })
}
