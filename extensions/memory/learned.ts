// Learned: rules and facts the agent keeps in front of every session, so a standing rule from long ago ("always stack
// PRs") isn't lost when the summary tree compresses the message it came in. Two ways in: the agent notes one with its
// learn tool, and a background pass after each turn reads the user's new messages with the summary model. The list is
// the chat's learned-items.md, plain Markdown; the user forgets, edits or moves lines into an AGENTS.md (their own)
// from the Memory tab. (The user's own marks on messages are Bookmarks, which no session gets.)
import type { ChatEntry, CompletionRequest, ExtensionStorage, MemoryMessage } from '@kothar/extension-api'
import { parseLooseJson } from './json.ts'
import { offlineFor, openJobQueue, sleptThrough, type JobOutcome, type Timers } from './queue.ts'
import { clip, oneLine } from './tree.ts'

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
// A soft limit on the agent's lines, counted without their source tags: past it the Memory tab offers Tidy, which merges
// repeats only once the user keeps its preview. Nothing is ever cut to fit: the whole list goes to every session.
export const LEARNED_SOFT_CHARS = 4_000
// The topic of a line that has none yet (written before topics, or noted while the model couldn't sort it). A file with
// no topics at all is written as before, with no headings.
export const GENERAL_TOPIC = 'General'
export const TOPIC_MAX_CHARS = 40
// The Memory tab's Tidy: its preview (kept across restarts), and the list as it was before the last Tidy kept.
export const TIDY_FILE = 'learned-tidy.json'
export const TIDY_BACKUP_FILE = 'learned-items.before-tidy.md'
// The most lines one new rule may take the place of: a reply naming more is read as a mistake, and only the rule is added.
const MERGE_MAX_REPLACED = 3
export const LINE_MAX_CHARS = 300
export const PIN_DEBOUNCE_MS = 15_000
export const PIN_RETRY_BASE_MS = 30_000
export const PIN_MAX_ATTEMPTS = 3

// The background pass's model call failing, as its warnings start (shown in Debug mode; see onFailure).
const EXTRACT_FAILED = "Learned couldn't check new messages"
// The give-up as the user reads it: what happened to them in plain words, without the model's reply or try count,
// which they can't act on. The technical reason goes to the log (GAVE_UP_LOG).
export const GAVE_UP = 'Learned skipped a few messages it couldn\'t check, and goes on with new ones'
const GAVE_UP_LOG = (why: string) => console.warn(`Kothar Memory: ${EXTRACT_FAILED}: gave up after ${PIN_MAX_ATTEMPTS} tries: ${why}`)
// A chat that had messages before Pinned existed: the first pass reads only this many of its latest.
export const BACKFILL_MESSAGES = 40
const USER_TEXT_MAX = 4_000
const TALK_TEXT_MAX = 600
const BATCH_MAX_CHARS = 24_000
const DISMISSED_MAX = 200
const TIMEOUT_MS = 180_000
// How many times Tidy asks again for a call the computer slept through.
const TIDY_SLEEP_RETRIES = 3

// by: 'user' for a message the user pinned, as the shared pinned.md had them (migrateLearned leaves those behind).
// topic: the heading it's under in learned-items.md; none is General.
export type LearnedLine = { text: string; from: number[]; by?: 'user'; topic?: string }
// open: the user's own fold of Learned in this chat's Memory tab (absent: Settings → Show Learned open).
// merging: rules the learn tool added that wait for their check against their topic (one model call each), oldest
// first, so a restart still checks them. tidied: the list's size (ownChars) when the user last kept or discarded a
// Tidy, so the Memory tab offers it again only once the list grows past that.
export type LearnedState = { cursor?: number; dismissed?: string[]; on?: boolean; open?: boolean; merging?: string[]; tidied?: number }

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

// The kinds of thing the background pass notices (Settings → Memory → Notice rules), each with the words it adds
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
  '{"lines":[{"text":"…","from":[ids],"topic":"…"}],"removed":[numbers of current lines]}',
  '- lines is the whole updated list: every current line you keep (same text and from), then new ones.',
  "- Give each new line a topic: one of the current list's topics (the [heading] before a line) if one fits, else a",
  '  new short one, such as "Design" or "PRs & git". Keep the topics few.',
  '- When a new message revokes or changes a current line, put its number in removed and, if changed, add the new',
  '  rule as a new line. Newer wins: "actually, do merge it" replaces "never merge".',
  "- A new line's from is the id of the message it came from. Write each line as one short sentence, under 200",
  "  characters, in the user's terms.",
  '- Nothing new: return the current list unchanged.',
  '- Inside a text, escape every double quote as \\" (or quote code with single quotes), so the reply stays valid JSON.',
]

export const EXTRACT_INSTRUCTIONS = extractInstructions()

// The user's global instructions (the global AGENTS.md, Settings → About you), as Learned's checks get them: Learned never
// keeps what they already say. Cut to this many characters, so one long file can't make every check expensive.
export const GLOBAL_MAX_CHARS = 8_000

/** The global instructions as the checks get them: comments and secrets out, cut short; '' for none. */
export const globalText = (text: string | undefined): string =>
  clip(redact((text ?? '').replace(/<!--[\s\S]*?-->/g, '')).trim(), GLOBAL_MAX_CHARS)

/** Whether the instructions already say the rule word for word (case and punctuation aside): no model call needed. */
export function saidIn(global: string, text: string): boolean {
  const rule = normalized(text)
  return !!rule && !!global && ` ${normalized(global)} `.includes(` ${rule} `)
}

// The user's instructions in a check's prompt, after everything else.
const instructionsBlock = (global: string) => `<instructions>\n${global}\n</instructions>`

// The check a rule the agent learns gets: against the rules of its topic only, so the call stays small and reliable.
export const MERGE_INSTRUCTIONS = [
  'An AI coding agent keeps a list of standing rules and facts, grouped by topic. It just noted a new one. Decide',
  "the new rule's topic, then compare it only with the listed rules: which of them does it repeat, change, or replace?",
  'A rule it merely sits beside (same topic, different point) is not one of them. Newer wins.',
  'Reply with JSON only: {"topic":"…","same":[numbers of listed rules]}',
  '- topic: one of the topics given, if one fits; else a new short one (at most 3 words). Keep the topics few.',
  '- same: [] when it says something new.',
].join('\n')

// The same check with the user's own instructions given too: a rule they already say isn't kept.
export const MERGE_GLOBAL_INSTRUCTIONS = [
  ...MERGE_INSTRUCTIONS.split('\n').slice(0, -3),
  "The user's own instructions are given too, in <instructions>. If they already say the new rule (in any words), it",
  'is covered. A rule that only touches the same subject, or says more than they do, is not covered.',
  'Reply with JSON only: {"topic":"…","same":[numbers of listed rules],"covered":true or false}',
  ...MERGE_INSTRUCTIONS.split('\n').slice(-2),
].join('\n')

/** The merge check's instructions: with the user's instructions given (global) or not, as before. */
export const mergeInstructions = (global: boolean) => (global ? MERGE_GLOBAL_INSTRUCTIONS : MERGE_INSTRUCTIONS)

// Tidy (the user starts it in the Memory tab): one call per topic, never the whole list at once.
export const TIDY_INSTRUCTIONS = [
  'An AI coding agent keeps a list of standing rules and facts. Here is one topic of it. Merge lines that say the same',
  'thing, or where a later one changes an earlier one (newer wins), into one short line each. Never drop a rule or a',
  "fact, and never merge lines that make different points. Each line's from must list every message id of the lines",
  'merged into it. Keep wording that needs no merging exactly as it is.',
  'Reply with JSON only: {"lines":[{"text":"…","from":[ids]}]}',
].join('\n')

// What Tidy's calls are told on top when the user's own instructions are given: lines those already say (or
// contradict) are named, with a short reason, and left out of lines. The user sees them before anything changes.
const TIDY_GLOBAL = [
  "The user's own instructions are given too, in <instructions>. They win. Name in covered every line they already",
  'say (in any words), and every line that contradicts them (conflict: true), each with a short reason (under 12',
  'words), and leave those lines out of lines. A line that only touches the same subject, or says more, stays.',
  'Reply with JSON only: {"lines":[…as above],"covered":[{"text":"the line as given","why":"…","conflict":false}]}',
]
/** A Tidy call's instructions, with the user's instructions given (global) or not, as before. */
export const tidyInstructions = (system: string, global: boolean) => (global ? `${system}\n${TIDY_GLOBAL.join('\n')}` : system)

// Tidy's first call when some lines have no topic yet: sorts them into topics (and merges their repeats).
export const SORT_INSTRUCTIONS = [
  'An AI coding agent keeps a list of standing rules and facts, grouped by topic. These lines have no topic yet. Give',
  'each a topic: one of the topics given if one fits, else a new short one (at most 3 words), such as "Talking to the',
  'user", "Design", "PRs & git", "Memory" or "Project". Use as few topics as fit, at most 8 in all. Merge lines',
  "that say the same thing into one; never drop a rule or a fact. Each line's from must list every message id of",
  'the lines merged into it. Keep wording that needs no merging exactly as it is.',
  'Reply with JSON only: {"lines":[{"text":"…","from":[ids],"topic":"…"}]}',
].join('\n')

export const PIN_TOOL_INSTRUCTIONS =
  "Learned (in your instructions, after the user's) holds your own items (from N) and goes to every session. Call " +
  'learn on your own, at once and without asking, when the user states something that passes this rule, and when ' +
  'they ask you to remember something. When they change or revoke one, learn the new one with replaces, or ' +
  'forget_learned the old one; forget_learned your own items once they are out of date.\n' +
  PIN_RULE

export const PIN_DESCRIPTION =
  'Note a standing rule, preference or correction (or core project context) in Learned, which every later session of ' +
  'this chat gets. Call it yourself, without asking, as soon as the user states one. Only if a session that ' +
  "doesn't know it would get something wrong; events, plans, dates, task details and secrets stay in memory. " +
  'replaces: an earlier line (its number or words) this one replaces. topic: its Learned heading, or a new short one.'

// Text that looks like a credential. Learned never keeps one, and the background pass never sends one to the model.
// The core has a check of its own (carryover.ts), which an extension can't import: both pass the same cases
// (packages/core/src/secret-cases.ts). A match loses what the user said, so ordinary words must never be one.
const SECRET_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{6,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{10,}/g,
  /\bAKIA[0-9A-Z]{12,}/g,
  /\bxox[abposr]-[A-Za-z0-9-]{8,}/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  /\bglpat-[A-Za-z0-9_-]{16,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]+)?/g,
  // A Bearer value: with a digit, so "bearer authentication/authorization" stays. Before the names below, which would
  // take "token: Bearer" and leave the value.
  /\bBearer\s+(?=[A-Za-z._~+/=-]*\d)[A-Za-z0-9._~+/=-]{16,}/gi,
  /\b(?:password|passwd|pwd|secret|token|api[_ -]?key|access[_ -]?key)\s*(?:is\s*)?[:=]\s*\S{4,}/gi,
  // The same as JSON writes it, the name in quotes; a type there ({"token": string}) is no secret.
  /\b(?:password|passwd|pwd|secret|token|api[_ -]?key|access[_ -]?key)["']\s*[:=]\s*["']?(?!(?:string|number|boolean|undefined)\b)[^\s"'<>]{6,}/gi,
  // A long run of mixed letters and digits, as random keys are.
  /\b(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[a-z])(?=[A-Za-z0-9+/_-]*[A-Z])[A-Za-z0-9+/_-]{32,}\b/g,
]
export const looksSecret = (text: string) => SECRET_PATTERNS.some((pattern) => new RegExp(pattern.source, pattern.flags.replace('g', '')).test(text))
export const redact = (text: string) => SECRET_PATTERNS.reduce((out, pattern) => out.replace(pattern, '[secret]'), text)

// For telling two lines apart: case, punctuation and spacing don't count.
export const normalized = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

// A line's source: "(from 12, 40)", the agent's, or "(you pinned 12)", a message the user pinned.
const SOURCE = /\s*\((from|you pinned) ((?:\d+)(?:,\s*\d+)*)\)$/
const SOURCE_TAIL = /\s*\((?:from|you pinned) [\d,\s]+\)$/

/** A topic as Learned keeps it: one line, short, no heading marks; undefined for none or General. */
export function cleanTopic(topic: unknown): string | undefined {
  if (typeof topic !== 'string') return undefined
  const clean = clip(oneLine(topic).replace(/^#+\s*/, '').replace(/[:[\]]/g, '').trim(), TOPIC_MAX_CHARS)
  if (!clean || normalized(clean) === normalized(GENERAL_TOPIC) || looksSecret(clean)) return undefined
  return clean
}

/**
 * The lines of a learned-items.md (or pinned.md): "- text (from 12, 40)", or "- text (you pinned 12)", each under the
 * "## Topic" heading before it (none before the first heading, or under "## General"). Anything else is skipped.
 */
export function parseLines(text: string | undefined): LearnedLine[] {
  const lines: LearnedLine[] = []
  let topic: string | undefined
  for (const raw of (text ?? '').split('\n')) {
    const heading = raw.match(/^\s*#{1,6}\s+(.*?)\s*$/)
    if (heading) {
      topic = cleanTopic(heading[1])
      continue
    }
    const match = raw.match(/^\s*[-*]\s+(.*?)\s*$/)
    if (!match?.[1]) continue
    const from = match[1].match(SOURCE)
    const body = from ? match[1].slice(0, from.index) : match[1]
    if (!body.trim()) continue
    const ids = from ? from[2]!.split(/,\s*/).map(Number) : []
    lines.push({ text: body.trim(), from: ids, ...(from?.[1] === 'you pinned' && { by: 'user' as const }), ...(topic && { topic }) })
  }
  return lines
}

/** The topics of a list in the order they first come, General (lines with none) last if it has any. */
export function topicsOf(lines: LearnedLine[]): (string | undefined)[] {
  const named = [...new Set(lines.flatMap((line) => (line.topic ? [line.topic] : [])))]
  return lines.some((line) => !line.topic) ? [...named, undefined] : named
}

/** The list grouped by topic, in topicsOf's order, each topic's lines as they were: the order the file keeps. */
export const grouped = (lines: LearnedLine[]) => topicsOf(lines).flatMap((topic) => lines.filter((line) => line.topic === topic))

export const lineText = ({ text, from, by }: LearnedLine) =>
  `- ${text}${from.length ? ` (${by === 'user' ? 'you pinned' : 'from'} ${from.join(', ')})` : ''}`
/** As learned-items.md keeps it: grouped under "## Topic" headings, or with no headings while there are no topics. */
export const linesText = (lines: LearnedLine[]) => {
  if (!lines.length) return ''
  const topics = topicsOf(lines)
  if (!topics.some(Boolean)) return lines.map(lineText).join('\n') + '\n'
  return topics.map((topic) => `## ${topic ?? GENERAL_TOPIC}\n${lines.filter((line) => line.topic === topic).map(lineText).join('\n')}\n`).join('\n')
}
// The length of the rules themselves, as the soft limit counts: no source tags, headings or list marks.
export const ownChars = (lines: LearnedLine[]) => lines.reduce((sum, line) => sum + line.text.length + 1, 0)
export const isUserPin = (line: LearnedLine) => line.by === 'user'
// The agent's lines: the ones the model merges and Tidy tidies, and counted against LEARNED_SOFT_CHARS.
export const agentLines = (lines: LearnedLine[]) => lines.filter((line) => !isUserPin(line))
/** A line as Learned keeps it: one line, cut short, no secret. Undefined for an empty or secret one. */
export function cleanLine(text: unknown, from: unknown, messageCount: number, topic?: unknown): LearnedLine | undefined {
  if (typeof text !== 'string') return undefined
  const clean = clip(oneLine(text).replace(/^[-*]\s+/, '').replace(SOURCE_TAIL, ''), LINE_MAX_CHARS)
  if (!clean || looksSecret(clean)) return undefined
  const ids = Array.isArray(from) ? from.filter((id): id is number => Number.isInteger(id) && id >= 0 && id < messageCount) : []
  const named = cleanTopic(topic)
  return { text: clean, from: [...new Set(ids)].sort((a, b) => a - b), ...(named && { topic: named }) }
}

/** The topic as the list already spells it (case and spacing aside), so "design" joins "Design"; else as given. */
export function matchTopic(lines: LearnedLine[], topic: string | undefined): string | undefined {
  if (!topic) return undefined
  return lines.find((line) => line.topic && normalized(line.topic) === normalized(topic))?.topic ?? topic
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

const parseJson = parseLooseJson

const TOPIC_MARK = /^\s*\[[^\]\n]{1,60}\]\s+/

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
 * neither kept nor listed in removed (so a line goes only when a message replaced or revoked it).
 */
export function applyExtraction(current: LearnedLine[], reply: Record<string, unknown>, dismissed: string[], messageCount: number, global = '') {
  if (!Array.isArray(reply.lines)) return undefined
  const gone = new Set(dismissed.map(normalized))
  const removed = new Set(Array.isArray(reply.removed) ? reply.removed.filter((n) => Number.isInteger(n)) : [])
  const removedTexts = new Set(current.filter((_, i) => removed.has(i + 1)).map((line) => normalized(line.text)))
  // A line it kept keeps its topic; a new one takes the reply's, as the list spells it.
  const topicOf = new Map(current.map((line) => [normalized(line.text), line.topic]))
  const lines = reply.lines.flatMap((item) => {
    const raw = item as { text?: unknown; from?: unknown; topic?: unknown }
    // The list it was shown starts each line with "[Topic] ": a reply that kept it is read without.
    const line = cleanLine(typeof raw?.text === 'string' ? raw.text.replace(TOPIC_MARK, '') : raw?.text, raw?.from, messageCount)
    const key = line && normalized(line.text)
    if (!line || gone.has(key!) || removedTexts.has(key!)) return []
    // A new line the user's instructions say word for word is theirs already.
    if (!topicOf.has(key!) && saidIn(global, line.text)) return []
    const topic = topicOf.has(key!) ? topicOf.get(key!) : matchTopic(current, cleanTopic(raw?.topic))
    return [{ ...line, ...(topic && { topic }) }]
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

/**
 * A Tidy call's reply for one topic's lines, applied: its lines, plus any old line whose sources it lost (nothing is
 * dropped). topic: the topic every line goes under, or undefined to take each line's own (the call that sorts
 * General), where a line it gave none stays General.
 */
export function applyTidy(current: LearnedLine[], reply: Record<string, unknown>, topic: string | undefined, known: LearnedLine[] = current) {
  if (!Array.isArray(reply.lines)) return undefined
  const covered = new Set(coveredOf(current, reply).map((c) => normalized(c.text)))
  if (covered.size) current = current.filter((line) => !covered.has(normalized(line.text)))
  // A merged line's sources can only be ones its lines had.
  const sources = new Set(current.flatMap((line) => line.from))
  const lines = reply.lines.flatMap((item) => {
    const raw = item as { text?: unknown; from?: unknown; topic?: unknown }
    const found = cleanLine(raw?.text, raw?.from, Number.MAX_SAFE_INTEGER)
    const line = found && { ...found, from: found.from.filter((id) => sources.has(id)) }
    if (!line || covered.has(normalized(line.text))) return []
    const named = topic ?? matchTopic(known, cleanTopic(raw?.topic))
    return [{ ...line, ...(named && { topic: named }) }]
  })
  const back = keptBack(current, lines).map((line) => (topic ? { ...line, topic } : line))
  return dedupe([...lines, ...back])
}

// A line Tidy found the user's own instructions already say (or, conflict, contradict), with its reason.
export type CoveredLine = { text: string; why?: string; conflict?: boolean }
const WHY_MAX_CHARS = 120

/**
 * The lines a Tidy reply names in covered, as the lines given spell them (by their words, closest match), each once.
 * One it names that isn't among them is ignored.
 */
export function coveredOf(lines: LearnedLine[], reply: Record<string, unknown>): CoveredLine[] {
  if (!Array.isArray(reply.covered)) return []
  const out: CoveredLine[] = []
  for (const item of reply.covered) {
    const raw = item as { text?: unknown; why?: unknown; conflict?: unknown }
    if (typeof raw?.text !== 'string') continue
    const at = findLine(lines, raw.text.replace(TOPIC_MARK, ''))
    const line = at >= 0 ? lines[at] : undefined
    if (!line || out.some((c) => normalized(c.text) === normalized(line.text))) continue
    const why = typeof raw.why === 'string' ? clip(oneLine(redact(raw.why)), WHY_MAX_CHARS) : ''
    out.push({ text: line.text, ...(why && { why }), ...(raw.conflict === true && { conflict: true }) })
  }
  return out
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
/** Queues a rule the learn tool added for its check against its topic (kept in the state file, so a restart keeps it). */
export const queueMerge = (storage: ExtensionStorage, text: string) => {
  const state = readState(storage)
  writeState(storage, { ...state, merging: [...(state.merging ?? []).filter((t) => normalized(t) !== normalized(text)), text] })
}
const unqueueMerge = (storage: ExtensionStorage, text: string) => {
  const state = readState(storage)
  const merging = (state.merging ?? []).filter((t) => normalized(t) !== normalized(text))
  const { merging: _, ...rest } = state
  writeState(storage, merging.length ? { ...rest, merging } : rest)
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
 * returns the updated list. A call that fails is retried up to PIN_MAX_ATTEMPTS times, then that batch is skipped (the
 * cursor moves on). Beside it, each rule the learn tool added is checked against its topic (merge), once: if that
 * call fails the rule just stays as it was added, with no warning; offline, it waits until Kothar is back online.
 * Neither ever shortens the list to fit a size.
 */
export function openLearnedQueue(deps: LearnedStoreDeps) {
  const attempts = new Map<string, number>()
  const report = (message: string, retrying = false) => deps.onFailure?.(message, retrying)
  const timers = deps.timers ?? unrefTimers

  const queue = openJobQueue<Job>({
    debounceMs: deps.debounceMs ?? PIN_DEBOUNCE_MS,
    retryBaseMs: deps.retryBaseMs ?? PIN_RETRY_BASE_MS,
    retryMaxMs: 600_000,
    now: deps.now,
    timers,
    whenOnline: deps.whenOnline,
    // A job's own reasons are whole messages (they start with "Learned"); anything else was thrown while reading.
    onFailure: (reason) => report(reason.startsWith('Learned ') ? reason : `${EXTRACT_FAILED}: ${reason}`, true),
    find(chatId) {
      const chat = deps.chat(chatId)
      if (!chat?.notices) return undefined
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
      const global = globalText(deps.global?.())
      let reply: Record<string, unknown> | undefined
      let reason = ''
      let slept = false
      let offline = false
      try {
        const text = await deps.complete({
          system: EXTRACT_INSTRUCTIONS,
          prompt: extractPrompt(lines, state.dismissed ?? [], chat.messages.slice(job.from, job.to), global),
          timeoutMs: TIMEOUT_MS,
          chatId,
        })
        reply = parseJson(text)
        if (!reply) reason = `the reply wasn't JSON (${clip(oneLine(text), 120) || 'empty'})`
      } catch (error) {
        reason = error instanceof Error ? error.message : String(error)
        slept = sleptThrough(error)
        offline = offlineFor(error)
      }
      return (): JobOutcome => {
        // The computer slept through the call: not a try, so it runs again at once.
        if (slept) return 'again'
        // Offline: not a try either; it runs again once Kothar is back online.
        if (offline) return 'offline'
        // Read again: the user or the learn tool may have changed the list while the call ran.
        const all = readLines(chat.storage)
        const now = agentLines(all)
        const nowState = readState(chat.storage)
        const updated = reply && applyExtraction(now, reply, nowState.dismissed ?? [], count, global)
        if (!updated) {
          const why = reason || 'the reply had no list'
          return failed(chatId, `${EXTRACT_FAILED}: ${why}`, () => {
            GAVE_UP_LOG(why)
            writeState(chat.storage, { ...nowState, cursor: job.to })
          }, GAVE_UP)
        }
        attempts.delete(chatId)
        const next = [...updated, ...all.filter(isUserPin)]
        if (linesText(next) !== linesText(all)) writeLines(chat.storage, next)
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
    // Skipping a batch needs nothing from the user and the pass goes on by itself: logged, and shown in Debug mode only.
    report(gaveUp, true)
    return 'done'
  }

  // The merge check, one rule at a time per chat, oldest first. Every outcome takes the rule off the waiting list (a
  // failed call leaves it as it was added, silently), but for a call slept through or made offline, which runs again.
  const merges = openJobQueue<{ text: string }>({
    debounceMs: deps.mergeDebounceMs ?? MERGE_DEBOUNCE_MS,
    retryBaseMs: deps.retryBaseMs ?? PIN_RETRY_BASE_MS,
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
      let slept = false
      let offline = false
      // The user's instructions say it word for word: it goes with no call.
      if (line && saidIn(global, line.text)) reply = { covered: true }
      // Nothing to compare with (neither rules of its topic nor the user's instructions) and a topic already: no call.
      else if (line && (candidates.length || !line.topic || global)) {
        try {
          reply = parseJson(
            await deps.complete({
              system: mergeInstructions(!!global),
              prompt: mergePrompt(lines, candidates, line, global),
              timeoutMs: TIMEOUT_MS,
              chatId,
            }),
          )
        } catch (error) {
          reply = undefined
          slept = sleptThrough(error)
          offline = offlineFor(error)
        }
      }
      return (): JobOutcome => {
        // The computer slept through the call: the rule stays waiting, and its check runs again at once.
        if (slept) return 'again'
        // Offline: it stays waiting too, and is checked once Kothar is back online.
        if (offline) return 'offline'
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
    // A rule the learn tool added (queueMerge) is waiting for its check.
    merge: (chatId: string) => merges.touch(chatId),
    forget(chatId: string) {
      queue.forget(chatId)
      merges.forget(chatId)
      attempts.delete(chatId)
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

// Tidy's preview, in TIDY_FILE until the user keeps or discards it: the agent's list as it was and as Tidy would leave
// it (both as learned-items.md writes them), and how many calls failed (their lines are left as they were).
// removed: the agent's lines Tidy takes out because the user's own instructions already say (or contradict) them.
export type TidyPreview = { before: string; after: string; failed: number; at: string; removed?: CoveredLine[] }

export const readTidy = (storage: ExtensionStorage): TidyPreview | undefined => {
  try {
    const parsed = JSON.parse(storage.read(TIDY_FILE) ?? 'null') as TidyPreview | null
    if (!parsed || typeof parsed.before !== 'string' || typeof parsed.after !== 'string') return undefined
    const removed = Array.isArray(parsed.removed) ? parsed.removed.filter((r) => typeof r?.text === 'string') : []
    const { removed: _, ...rest } = parsed
    return removed.length ? { ...rest, removed } : rest
  } catch {
    return undefined
  }
}

/**
 * Tidy: lines with no topic are sorted into topics first (one call), then each topic of two or more lines has its
 * repeats merged (one call per topic). A call that fails leaves its lines as they were. Nothing is written: the result
 * is a preview. progress: called before each call with (done, total). global: the user's own instructions (globalText),
 * given to each call so lines they already say or contradict come back in removed; then a topic of one line gets its
 * call too. '' (none) runs as before.
 */
export async function runTidy(
  lines: LearnedLine[],
  options: { complete(request: CompletionRequest): Promise<string>; chatId?: string; global?: string; progress?(done: number, total: number): void },
): Promise<{ lines: LearnedLine[]; failed: number; removed: CoveredLine[] }> {
  const own = agentLines(lines)
  const global = options.global ?? ''
  let failed = 0
  const removed: CoveredLine[] = []
  const call = async (system: string, prompt: string, sleeps = 0): Promise<Record<string, unknown> | undefined> => {
    try {
      return parseJson(
        await options.complete({
          system: tidyInstructions(system, !!global),
          prompt: global ? `${prompt}\n\n${instructionsBlock(global)}` : prompt,
          timeoutMs: TIMEOUT_MS,
          ...(options.chatId && { chatId: options.chatId }),
        }),
      )
    } catch (error) {
      // The computer slept through it: asked again, a few times, rather than counted as failed.
      return sleptThrough(error) && sleeps < TIDY_SLEEP_RETRIES ? call(system, prompt, sleeps + 1) : undefined
    }
  }
  // A reply applied: the lines it names in covered go to removed (once Tidy keeps its result).
  const take = (group: LearnedLine[], reply: Record<string, unknown> | undefined, applied: LearnedLine[] | undefined) => {
    if (applied && reply) removed.push(...coveredOf(group, reply))
    return applied
  }
  const list = (group: LearnedLine[]) => `<list>\n${group.map((l) => `- ${redact(l.text)}${l.from.length ? ` (from ${l.from.join(', ')})` : ''}`).join('\n')}\n</list>`
  const general = own.filter((l) => !l.topic)
  const named = () => topicsOf(current).filter((t): t is string => !!t)
  let current = own
  // With the user's instructions given, even a topic's one line may be theirs already.
  const least = global ? 1 : 2
  const groupsAfterSort = (lines: LearnedLine[]) => topicsOf(lines).filter((t): t is string => !!t && lines.filter((l) => l.topic === t).length >= least).length
  let total = (general.length ? 1 : 0) + groupsAfterSort(own)
  let done = 0
  if (general.length) {
    options.progress?.(done, total)
    const topics = named()
    const reply = await call(SORT_INSTRUCTIONS, `<topics>\n${topics.map((t) => `- ${t}`).join('\n') || '(none yet)'}\n</topics>\n\n${list(general)}`)
    const sorted = take(general, reply, reply && applyTidy(general, reply, undefined, current))
    if (sorted) current = [...current.filter((l) => l.topic), ...sorted]
    else failed++
    done++
    total = done + groupsAfterSort(current)
  }
  for (const topic of named()) {
    const group = current.filter((l) => l.topic === topic)
    if (group.length < least) continue
    options.progress?.(done, total)
    const reply = await call(TIDY_INSTRUCTIONS, `<topic>${topic}</topic>\n\n${list(group)}`)
    const tidied = take(group, reply, reply && applyTidy(group, reply, topic))
    if (tidied) current = [...current.filter((l) => l.topic !== topic), ...tidied]
    else failed++
    done++
  }
  return { lines: grouped(dedupe(current)), failed, removed }
}

/** Starts Tidy's preview, ready to keep or discard. */
export const writeTidy = (storage: ExtensionStorage, before: LearnedLine[], after: LearnedLine[], failed: number, at: string, removed: CoveredLine[] = []) =>
  storage.write(
    TIDY_FILE,
    JSON.stringify({ before: linesText(before), after: linesText(after), failed, at, ...(removed.length && { removed }) } satisfies TidyPreview, null, 2) + '\n',
  )

/**
 * Keeps Tidy's preview: the list as it was goes to TIDY_BACKUP_FILE first, then the tidied list is written with what
 * changed since the preview kept: a rule added since stays (after the tidied ones), one removed since stays out, and
 * the user's pins are untouched. Returns the new list, or undefined with no preview.
 */
export function keepTidy(storage: ExtensionStorage): LearnedLine[] | undefined {
  const preview = readTidy(storage)
  if (!preview) return undefined
  const all = readLines(storage)
  const now = agentLines(all)
  const before = new Set(parseLines(preview.before).map((l) => normalized(l.text)))
  const nowTexts = new Set(now.map((l) => normalized(l.text)))
  const removedSince = new Set([...before].filter((t) => !nowTexts.has(t)))
  const after = parseLines(preview.after).filter((l) => !removedSince.has(normalized(l.text)))
  const addedSince = now.filter((l) => !before.has(normalized(l.text)))
  const next = grouped([...after, ...addedSince.map((l) => ({ ...l, topic: matchTopic(after, l.topic) }))].map((l) => (l.topic ? l : { text: l.text, from: l.from })))
  const text = storage.read(LEARNED_FILE)
  if (text !== undefined) storage.write(TIDY_BACKUP_FILE, text)
  const kept = [...next, ...all.filter(isUserPin)]
  writeLines(storage, kept)
  storage.remove(TIDY_FILE)
  writeState(storage, { ...readState(storage), tidied: ownChars(next) })
  return kept
}

/** Discards Tidy's preview; the list stays as it is, and Tidy is offered again only once the list grows. */
export function discardTidy(storage: ExtensionStorage) {
  storage.remove(TIDY_FILE)
  writeState(storage, { ...readState(storage), tidied: ownChars(agentLines(readLines(storage))) })
}

/**
 * Whether the Memory tab offers Tidy: the list is past the soft limit and has grown since the last Tidy, or some of a
 * list with topics has none, or a rule is word for word in the user's instructions (global, globalText).
 */
export function tidyOffer(lines: LearnedLine[], state: LearnedState, global = ''): 'long' | 'unsorted' | 'covered' | undefined {
  const own = agentLines(lines)
  const size = ownChars(own)
  if (size > LEARNED_SOFT_CHARS && size > (state.tidied ?? 0)) return 'long'
  if (size === state.tidied) return undefined
  if (own.length >= 2 && own.some((l) => !l.topic) && own.some((l) => l.topic)) return 'unsorted'
  if (global && own.some((l) => saidIn(global, l.text))) return 'covered'
  return undefined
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
      return [`${heading}\n${linesText(grouped(kept)).trimEnd()}`]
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
