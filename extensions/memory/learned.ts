// Learned: rules and facts the model keeps for itself, in front of every session, so a standing rule from long ago
// ("always stack PRs") isn't lost when the summary tree compresses the message it came in. Two ways in, both on their
// own: the agent's pin tool, and a background pass after each turn that reads the user's new messages with the summary
// model. The list is the chat's learned.md, plain Markdown the model owns; the user edits, deletes or moves lines into
// an AGENTS.md (their own) from the Memory tab.
import type { ChatEntry, CompletionRequest, ExtensionStorage, MemoryMessage } from '@kothar/extension-api'
import { openJobQueue, type JobOutcome, type Timers } from './queue.ts'

export const LEARNED_FILE = 'learned.md'
// The cursor (the first message not read yet), the lines the user deleted, and the chat's own switch.
export const LEARNED_STATE_FILE = 'learned.json'
// Past this, the list is folded into fewer lines by the summary model.
export const LEARNED_MAX_CHARS = 2_500
export const LINE_MAX_CHARS = 300
export const LEARN_DEBOUNCE_MS = 15_000
export const LEARN_RETRY_BASE_MS = 30_000
export const LEARN_MAX_ATTEMPTS = 3
// A chat that had messages before Learned existed: the first pass reads only this many of its latest.
export const BACKFILL_MESSAGES = 40
const USER_TEXT_MAX = 4_000
const TALK_TEXT_MAX = 600
const BATCH_MAX_CHARS = 24_000
const DISMISSED_MAX = 200
const TIMEOUT_MS = 180_000

export type LearnedLine = { text: string; from: number[] }
export type LearnedState = { cursor?: number; dismissed?: string[]; on?: boolean }

export const EXTRACT_INSTRUCTIONS = [
  'You keep a short list of what an AI coding agent must remember from its chat with a user, because older messages',
  'get summarized away. Keep: standing rules ("always…", "never…", "from now on…"), preferences, corrections to how the',
  'agent works, and lasting facts about the user or the project. Leave out: one-off task details, what was done, status,',
  'and anything secret (keys, tokens, passwords).',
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
].join('\n')

export const FOLD_LEARNED_INSTRUCTIONS = [
  'This list of rules and facts an AI agent keeps is too long. Merge lines that say similar things and shorten the',
  'oldest, until the whole list is under the size given. Never drop a rule or fact: every line must survive in some',
  "line. Each line's from must list every message id of the lines merged into it.",
  'Reply with JSON only: {"lines":[{"text":"…","from":[ids]}]}',
].join('\n')

export const PIN_TOOL_INSTRUCTIONS =
  'Learned is your own list of rules and facts from this chat, given to every session (below the user\'s ' +
  'instructions). Pin on your own, at once and without asking: whenever the user states a standing rule, preference ' +
  'or correction ("always…", "never…", "from now on…", "I prefer…"), or a lasting fact about themselves or the ' +
  'project, call pin. When they change or revoke one, pin the new one with replaces, or unpin the old. Never pin ' +
  'one-off task details or secrets.'

export const PIN_DESCRIPTION =
  "Pin a standing rule, preference, correction or lasting fact to your Learned list, which every later session of " +
  'this chat gets. Call it yourself, without asking, as soon as the user states one. replaces: an earlier line (its ' +
  'number or words) this one replaces. Not for one-off task details or secrets.'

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

/** The lines of a learned.md: "- text (from 12, 40)". Anything that isn't a list line is skipped. */
export function parseLearned(text: string | undefined): LearnedLine[] {
  const lines: LearnedLine[] = []
  for (const raw of (text ?? '').split('\n')) {
    const match = raw.match(/^\s*[-*]\s+(.*?)\s*$/)
    if (!match?.[1]) continue
    const from = match[1].match(/\s*\(from ((?:\d+)(?:,\s*\d+)*)\)$/)
    const body = from ? match[1].slice(0, from.index) : match[1]
    if (!body.trim()) continue
    lines.push({ text: body.trim(), from: from ? from[1]!.split(/,\s*/).map(Number) : [] })
  }
  return lines
}

export const lineText = ({ text, from }: LearnedLine) => `- ${text}${from.length ? ` (from ${from.join(', ')})` : ''}`
export const learnedText = (lines: LearnedLine[]) => (lines.length ? lines.map(lineText).join('\n') + '\n' : '')
export const learnedChars = (lines: LearnedLine[]) => learnedText(lines).length

/** A line as Learned keeps it: one line, cut short, no secret. Undefined for an empty or secret one. */
export function cleanLine(text: unknown, from: unknown, messageCount: number): LearnedLine | undefined {
  if (typeof text !== 'string') return undefined
  const clean = clip(oneLine(text).replace(/^[-*]\s+/, '').replace(/\s*\(from [\d,\s]+\)$/, ''), LINE_MAX_CHARS)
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

const byFirstSource = (a: LearnedLine, b: LearnedLine) => (a.from[0] ?? Infinity) - (b.from[0] ?? Infinity)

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
  onFailure?(reason: string): void
  debounceMs?: number
  retryBaseMs?: number
  now?(): number
  timers?: Timers
}

export const readLines = (storage: ExtensionStorage) => parseLearned(storage.read(LEARNED_FILE))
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
  if (lines.length) storage.write(LEARNED_FILE, learnedText(lines))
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
 * returns the updated list; a list over the cap is folded first. A call that fails is retried up to LEARN_MAX_ATTEMPTS
 * times, then that batch is skipped (the cursor moves on) and a fold is left as it was.
 */
export function openLearnedQueue(deps: LearnedStoreDeps) {
  const attempts = new Map<string, number>()
  // A list whose fold failed every attempt, by its text: not folded again until it changes.
  const unfoldable = new Map<string, string>()

  const queue = openJobQueue<Job>({
    debounceMs: deps.debounceMs ?? LEARN_DEBOUNCE_MS,
    retryBaseMs: deps.retryBaseMs ?? LEARN_RETRY_BASE_MS,
    retryMaxMs: 600_000,
    now: deps.now,
    timers: deps.timers ?? unrefTimers,
    onFailure: deps.onFailure,
    find(chatId) {
      const chat = deps.chat(chatId)
      if (!chat) return undefined
      const lines = readLines(chat.storage)
      const text = learnedText(lines)
      if (text.length > LEARNED_MAX_CHARS && unfoldable.get(chatId) !== text) return { kind: 'fold' }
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
      const lines = readLines(chat.storage)
      const state = readState(chat.storage)
      const count = chat.messages.length
      let reply: Record<string, unknown> | undefined
      let reason = ''
      try {
        const text =
          job.kind === 'fold'
            ? await deps.complete({
                system: FOLD_LEARNED_INSTRUCTIONS,
                prompt: `Fit the list in ${LEARNED_MAX_CHARS} characters.\n\n<list>\n${learnedText(lines)}</list>`,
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
        const now = readLines(chat.storage)
        const nowState = readState(chat.storage)
        if (job.kind === 'fold') {
          const folded = reply && learnedText(now) === learnedText(lines) ? applyFold(now, reply, count) : undefined
          if (folded && learnedChars(folded) <= LEARNED_MAX_CHARS) {
            attempts.delete(chatId)
            writeLines(chat.storage, folded)
            deps.changed(chatId)
            return 'done'
          }
          return failed(chatId, reason || 'the folded list was still too long', () => unfoldable.set(chatId, learnedText(now)))
        }
        const updated = reply && applyExtraction(now, reply, nowState.dismissed ?? [], count)
        if (!updated) return failed(chatId, reason || 'the reply had no list', () => writeState(chat.storage, { ...nowState, cursor: job.to }))
        attempts.delete(chatId)
        if (learnedText(updated) !== learnedText(now)) writeLines(chat.storage, updated)
        writeState(chat.storage, { ...nowState, cursor: job.to })
        deps.changed(chatId)
        return 'done'
      }
    },
  })

  // Retried with backoff until the last attempt, then skipped (give up) and the chat goes on to its next job.
  const failed = (chatId: string, reason: string, giveUp: () => void): JobOutcome => {
    const tries = (attempts.get(chatId) ?? 0) + 1
    if (tries < LEARN_MAX_ATTEMPTS) {
      attempts.set(chatId, tries)
      return { failed: reason }
    }
    attempts.delete(chatId)
    giveUp()
    deps.onFailure?.(`gave up after ${LEARN_MAX_ATTEMPTS} tries: ${reason}`)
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
  const wanted = normalized(which.replace(/^[-*]\s+/, '').replace(/\s*\(from [\d,\s]+\)$/, ''))
  const exact = lines.findIndex((line) => normalized(line.text) === wanted)
  if (exact >= 0) return exact
  return lines.findIndex((line) => normalized(line.text).includes(wanted) || wanted.includes(normalized(line.text)))
}

/** Learned as a session reads it: what's on in the chain, the space's (a worker's lead's) first. */
export function learnedBlock(parts: { lines: LearnedLine[]; parent?: boolean }[]) {
  const blocks = parts.flatMap(({ lines, parent }) => {
    if (!lines.length) return []
    const heading = parent
      ? "Learned in your lead's chat (zoom with parent: true to open a source message):"
      : 'Learned in this chat: rules and facts noted from earlier messages. (from N) is the message it came from; open it with zoom(N, 1). The user’s own instructions above win if they disagree.'
    return [`${heading}\n${lines.map(lineText).join('\n')}`]
  })
  return blocks.join('\n\n')
}
