// Learned: rules and facts the agent keeps in front of every session, so a standing rule from long ago ("always stack
// PRs") isn't lost when the summary tree compresses the message it came in. Two ways in: the agent notes one with its
// learn tool, and a background pass after each turn reads the user's new messages with the summary model. The list is
// the chat's learned-items.md, plain Markdown; the user forgets, edits or moves lines into an AGENTS.md (their own)
// from the Memory tab. (The user's own marks on messages are Bookmarks, which no session gets.)
import type { ChatEntry, CompletionRequest, ExtensionStorage, MemoryMessage } from '@kothar/extension-api'
import { openJobQueue, type JobOutcome, type Timers } from './queue.ts'

export const LEARNED_FILE = 'learned-items.md'
// The cursor (the first message not read yet), the lines the user deleted, and the chat's own switch.
export const LEARNED_STATE_FILE = 'learned-items.json'
// Where Learned was before: shared with the user's pins in pinned.md / pinned.json (later the Pinned extension's,
// whose pins Bookmarks moved in), and
// before that learned.md / learned.json. Read once and moved into learned-items.md / .json (migrateLearned).
export const SHARED_PINNED_FILE = 'pinned.md'
export const SHARED_PINNED_STATE_FILE = 'pinned.json'
export const LEGACY_LEARNED_FILE = 'learned.md'
export const LEGACY_LEARNED_STATE_FILE = 'learned.json'
// Past this, the agent's lines are folded into fewer lines by the summary model.
export const LEARNED_MAX_CHARS = 2_500
export const LINE_MAX_CHARS = 300
export const PIN_DEBOUNCE_MS = 15_000
export const PIN_RETRY_BASE_MS = 30_000
export const PIN_MAX_ATTEMPTS = 3

// Warnings, shown under the extension's name. Shortening a long list failing loses nothing: every pin is still used.
const NOTHING_LOST = 'Nothing was lost; every item is still used.'
export const LEARNED_TOO_LONG = `Learned is over its size limit and couldn't be shortened. ${NOTHING_LOST}`
const EXTRACT_FAILED = "Learned couldn't check new messages"
// A chat that had messages before Pinned existed: the first pass reads only this many of its latest.
export const BACKFILL_MESSAGES = 40
const USER_TEXT_MAX = 4_000
const TALK_TEXT_MAX = 600
const BATCH_MAX_CHARS = 24_000
const DISMISSED_MAX = 200
const TIMEOUT_MS = 180_000

// by: 'user' for a message the user pinned, as the shared pinned.md had them (migrateLearned leaves those behind).
export type LearnedLine = { text: string; from: number[]; by?: 'user' }
// open: the user's own fold of Learned in this chat's Memory tab (absent: Settings → Show Learned open).
export type LearnedState = { cursor?: number; dismissed?: string[]; on?: boolean; open?: boolean }

// What belongs in Learned, shared by the background pass and the learn tool. Learned is sent to every session, so it stays
// small: memory (summaries and zoom) already keeps everything else and finds it when the topic comes up.
export const PIN_RULE = [
  'Learn: standing rules, preferences and corrections about how the agent should work ("always…", "never…", "from now',
  'on…", "I prefer…"), plus the little lasting context needed in almost every session (what the project is, the',
  "user's role, the stack). Don't learn events, purchases, plans, dates, one-time personal details, task details, status,",
  'what was done, anything only needed when its topic comes up, or secrets: memory keeps those, and zoom finds them.',
  "Test: would a session that doesn't know this get something wrong, even though the user never mentions it? If not,",
  "don't learn it. Learn \"Never merge PRs\" and \"The project is a TypeScript desktop app\"; not \"Started a Spotify",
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

export const FOLD_LEARNED_INSTRUCTIONS = [
  'This list of rules and facts an AI agent keeps is too long. Merge lines that say similar things and shorten the',
  'oldest, until the whole list is under the size given. Never drop a rule or fact: every line must survive in some',
  "line. Each line's from must list every message id of the lines merged into it.",
  'Reply with JSON only: {"lines":[{"text":"…","from":[ids]}]}',
].join('\n')

export const PIN_TOOL_INSTRUCTIONS =
  "Learned in this chat (in your instructions) holds your own items (from N). Every session gets it after the user's " +
  'instructions. Note to Learned with learn on your own, at once and without asking, when the user states something ' +
  'that passes this rule; when they change or revoke one, learn the new one with replaces, or forget the old one with ' +
  'forget_learned. Forget your own Learned items with forget_learned once they are out of date. If they ask you to ' +
  'remember something, learn it.\n' +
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

// Text that looks like a credential. Learned never keeps one, and the background pass never sends one to the model.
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
export function parseLines(text: string | undefined): LearnedLine[] {
  const lines: LearnedLine[] = []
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

export const lineText = ({ text, from, by }: LearnedLine) =>
  `- ${text}${from.length ? ` (${by === 'user' ? 'you pinned' : 'from'} ${from.join(', ')})` : ''}`
export const linesText = (lines: LearnedLine[]) => (lines.length ? lines.map(lineText).join('\n') + '\n' : '')
export const linesChars = (lines: LearnedLine[]) => linesText(lines).length
export const isUserPin = (line: LearnedLine) => line.by === 'user'
// The agent's lines: the ones the model folds, replaces and counts against LEARNED_MAX_CHARS.
export const agentLines = (lines: LearnedLine[]) => lines.filter((line) => !isUserPin(line))
/** A line as Learned keeps it: one line, cut short, no secret. Undefined for an empty or secret one. */
export function cleanLine(text: unknown, from: unknown, messageCount: number): LearnedLine | undefined {
  if (typeof text !== 'string') return undefined
  const clean = clip(oneLine(text).replace(/^[-*]\s+/, '').replace(SOURCE_TAIL, ''), LINE_MAX_CHARS)
  if (!clean || looksSecret(clean)) return undefined
  const ids = Array.isArray(from) ? from.filter((id): id is number => Number.isInteger(id) && id >= 0 && id < messageCount) : []
  return { text: clean, from: [...new Set(ids)].sort((a, b) => a - b) }
}

const dedupe = (lines: LearnedLine[]) => {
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
export function extractPrompt(current: LearnedLine[], dismissed: string[], messages: MemoryMessage[]) {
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
export function applyExtraction(current: LearnedLine[], reply: Record<string, unknown>, dismissed: string[], messageCount: number) {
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
const keptBack = (current: LearnedLine[], lines: LearnedLine[]) => {
  const texts = new Set(lines.map((line) => normalized(line.text)))
  const sources = new Set(lines.flatMap((line) => line.from))
  return current.filter((line) => {
    if (texts.has(normalized(line.text))) return false
    return !(line.from.length && line.from.every((id) => sources.has(id)))
  })
}

function byFirstSource(a: LearnedLine, b: LearnedLine) {
  return (a.from[0] ?? Infinity) - (b.from[0] ?? Infinity)
}

/** A fold's reply, applied: its lines, plus any old line whose sources it lost (nothing is dropped). */
export function applyFold(current: LearnedLine[], reply: Record<string, unknown>, messageCount: number) {
  if (!Array.isArray(reply.lines)) return undefined
  const lines = reply.lines.flatMap((item) => {
    const raw = item as { text?: unknown; from?: unknown }
    const line = cleanLine(raw?.text, raw?.from, messageCount)
    return line ? [line] : []
  })
  return dedupe([...lines, ...keptBack(current, lines)])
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
  changed(chatId: string): void
  // A whole warning, ready to show (it starts with "Learned").
  onFailure?(message: string): void
  debounceMs?: number
  retryBaseMs?: number
  now?(): number
  timers?: Timers
}

export const readLines = (storage: ExtensionStorage) => parseLines(storage.read(LEARNED_FILE))
export const readState = (storage: ExtensionStorage): LearnedState => {
  try {
    const parsed = JSON.parse(storage.read(LEARNED_STATE_FILE) ?? '{}') as LearnedState
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}
export const writeState = (storage: ExtensionStorage, state: LearnedState) => storage.write(LEARNED_STATE_FILE, JSON.stringify(state, null, 2) + '\n')
export const writeLines = (storage: ExtensionStorage, lines: LearnedLine[]) => {
  if (lines.length) storage.write(LEARNED_FILE, linesText(lines))
  else storage.remove(LEARNED_FILE)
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
export function openLearnedQueue(deps: LearnedStoreDeps) {
  const attempts = new Map<string, number>()
  // The size (linesChars) of a list that couldn't be shortened. It isn't tried again until it's smaller than that,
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
    // A job's own reasons are whole messages (they start with "Learned"); anything else was thrown while reading.
    onFailure: (reason) => report(reason.startsWith('Learned ') ? reason : `${EXTRACT_FAILED}: ${reason}`),
    find(chatId) {
      const chat = deps.chat(chatId)
      if (!chat) return undefined
      const size = linesChars(agentLines(readLines(chat.storage)))
      if (size <= LEARNED_MAX_CHARS) unfoldable.delete(chatId)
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
                system: FOLD_LEARNED_INSTRUCTIONS,
                prompt: `Fit the list in ${LEARNED_MAX_CHARS} characters.\n\n<list>\n${linesText(lines)}</list>`,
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
          const folded = reply && linesText(now) === linesText(lines) ? applyFold(now, reply, count) : undefined
          if (folded && linesChars(folded) <= LEARNED_MAX_CHARS) {
            attempts.delete(chatId)
            writeLines(chat.storage, folded)
            deps.changed(chatId)
            return 'done'
          }
          // The list changed while the call ran: try again on the new list.
          if (!reason && linesText(now) !== linesText(lines)) return 'done'
          const giveUp = () => unfoldable.set(chatId, linesChars(now))
          // The model answered, but its list didn't fit: asking again rarely helps, so stop now, with one warning.
          if (!reason) {
            attempts.delete(chatId)
            giveUp()
            report(LEARNED_TOO_LONG)
            return 'done'
          }
          return failed(chatId, `Learned couldn't shorten its list: ${reason}. ${NOTHING_LOST}`, giveUp, `Learned gave up shortening its list after ${PIN_MAX_ATTEMPTS} tries: ${reason}. ${NOTHING_LOST}`)
        }
        const updated = reply && applyExtraction(now, reply, nowState.dismissed ?? [], count)
        if (!updated) {
          const why = reason || 'the reply had no list'
          return failed(chatId, `${EXTRACT_FAILED}: ${why}`, () => writeState(chat.storage, { ...nowState, cursor: job.to }), `${EXTRACT_FAILED}: gave up after ${PIN_MAX_ATTEMPTS} tries: ${why}`)
        }
        attempts.delete(chatId)
        if (linesText(updated) !== linesText(now)) writeLines(chat.storage, updated)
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
export function findLine(lines: LearnedLine[], which: unknown): number {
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

/** Learned as a session reads it: what's on in the chain, the space's (a worker's lead's) first. */
export function learnedBlock(parts: { lines: LearnedLine[]; parent?: boolean }[]): string {
  return parts
    .flatMap(({ lines, parent }) => {
      const kept = agentLines(lines)
      if (!kept.length) return []
      const heading = parent
        ? "Learned in your lead's chat (zoom with parent: true to open a source message):"
        : 'Learned in this chat: rules and facts kept from earlier in the chat. (from N) is the message a rule came from; open it with zoom(N, 1). The user’s own instructions above win if they disagree.'
      return [`${heading}\n${kept.map(lineText).join('\n')}`]
    })
    .join('\n\n')
}

const readJson = (text: string | undefined): LearnedState => {
  try {
    const parsed = JSON.parse(text ?? '{}') as LearnedState
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * Moves a chat's Learned into learned-items.md and learned-items.json, once, losing nothing: the agent's lines in the
 * pinned.md it shared with the user's pins, and the cursor, deleted lines and switch in pinned.json; and from before
 * that, learned.md and learned.json. The new files are written first; then pinned.md keeps only the user's pins and
 * pinned.json only the switch (left for Bookmarks to read the pins from), and learned.md and learned.json go. Returns whether
 * anything moved.
 */
export function migrateLearned(storage: ExtensionStorage): boolean {
  const shared = parseLines(storage.read(SHARED_PINNED_FILE))
  const sharedLines = agentLines(shared)
  const sharedStateText = storage.read(SHARED_PINNED_STATE_FILE)
  const sharedState = readJson(sharedStateText)
  const sharedHasState = sharedState.cursor !== undefined || sharedState.dismissed !== undefined
  const legacy = storage.read(LEGACY_LEARNED_FILE)
  const legacyStateText = storage.read(LEGACY_LEARNED_STATE_FILE)
  // A chat switched off before any pass ran has only the switch: Learned takes it too, once.
  const sharedSwitch = typeof sharedState.on === 'boolean' && storage.read(LEARNED_STATE_FILE) === undefined
  if (!sharedLines.length && !sharedHasState && !sharedSwitch && legacy === undefined && legacyStateText === undefined) return false
  let lines = readLines(storage)
  for (const line of [...sharedLines, ...agentLines(parseLines(legacy))]) {
    if (!lines.some((l) => normalized(l.text) === normalized(line.text))) lines = [...lines, line]
  }
  writeLines(storage, [...lines].sort(byFirstSource))
  const now = readState(storage)
  const legacyState = readJson(legacyStateText)
  const dismissed = [...new Set([...(legacyState.dismissed ?? []), ...(sharedState.dismissed ?? []), ...(now.dismissed ?? [])])].slice(-DISMISSED_MAX)
  const cursor = now.cursor ?? sharedState.cursor ?? legacyState.cursor
  const on = now.on ?? sharedState.on
  writeState(storage, {
    ...(cursor !== undefined && { cursor }),
    ...(dismissed.length && { dismissed }),
    ...(typeof on === 'boolean' && { on }),
  })
  // Only now, with learned-items written: what's left of the shared files is the user's pins, for Bookmarks.
  if (sharedLines.length) {
    const pins = shared.filter(isUserPin)
    if (pins.length) storage.write(SHARED_PINNED_FILE, linesText(pins))
    else storage.remove(SHARED_PINNED_FILE)
  }
  if (sharedHasState) {
    if (typeof sharedState.on === 'boolean') storage.write(SHARED_PINNED_STATE_FILE, JSON.stringify({ on: sharedState.on }, null, 2) + '\n')
    else storage.remove(SHARED_PINNED_STATE_FILE)
  }
  storage.remove(LEGACY_LEARNED_FILE)
  storage.remove(LEGACY_LEARNED_STATE_FILE)
  return true
}

// A space's own instructions from before spaces lost them: the chat folder's AGENTS.md, which the Context tab edited.
// Read once into Learned and kept beside it under SPACE_INSTRUCTIONS_KEPT, so nothing written is lost.
export const SPACE_INSTRUCTIONS_FILE = 'AGENTS.md'
export const SPACE_INSTRUCTIONS_KEPT = 'AGENTS.migrated.md'

/** A long line as Learned lines, split between sentences (or words) so none is cut short. */
const sentencesOf = (text: string): string[] => {
  const out: string[] = []
  let line = ''
  for (const piece of text.match(/[^.!?]+(?:[.!?]+|$)\s*/g) ?? [text]) {
    for (const word of piece.length > LINE_MAX_CHARS ? piece.split(/(?<=\s)/) : [piece]) {
      if (line && (line + word).trim().length > LINE_MAX_CHARS) {
        out.push(line.trim())
        line = ''
      }
      line += word
    }
  }
  if (line.trim()) out.push(line.trim())
  return out
}

/**
 * Moves a space's (or a subagent's) old AGENTS.md into its Learned, once: each line that says something (not a heading,
 * a comment or a secret) becomes a Learned line, after the ones already there and without repeating one; then the
 * file is kept as AGENTS.migrated.md (never deleted) and AGENTS.md goes, so it isn't read twice. An empty file is left
 * alone. Running it again does nothing. Returns whether anything moved.
 */
export function migrateSpaceInstructions(storage: ExtensionStorage): boolean {
  const text = storage.read(SPACE_INSTRUCTIONS_FILE)
  if (text === undefined || !text.trim()) return false
  let lines = readLines(storage)
  const body = text.replace(/<!--[\s\S]*?-->/g, '')
  for (const raw of body.split('\n')) {
    const trimmed = raw.trim()
    if (!trimmed || /^#{1,6}\s/.test(trimmed) || /^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) continue
    for (const part of sentencesOf(trimmed.replace(/^([-*+]|\d+[.)])\s+/, ''))) {
      const line = cleanLine(part, [], 0)
      if (line && !lines.some((l) => normalized(l.text) === normalized(line.text))) lines = [...lines, line]
    }
  }
  writeLines(storage, lines)
  let kept = SPACE_INSTRUCTIONS_KEPT
  for (let n = 2; storage.read(kept) !== undefined && storage.read(kept) !== text; n++) kept = `AGENTS.migrated-${n}.md`
  storage.write(kept, text)
  storage.remove(SPACE_INSTRUCTIONS_FILE)
  return true
}
