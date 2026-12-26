// Learned: rules and facts the agent keeps in front of every session, so a standing rule from long ago ("always stack
// PRs") isn't lost when the summary tree compresses the message it came in. Two ways in: the agent notes one with its
// learn tool, and a background pass after each turn reads the user's new messages with the summary model. The list is
// the chat's learned-items.md, plain Markdown; the user forgets, edits or moves lines into an AGENTS.md (their own)
// from the Memory tab. (The user's own marks on messages are Bookmarks, which no session gets.)
//
// This file is the list itself: its lines, topics and files. Beside it: learned-prompts.ts (what models and agents are
// told), learned-queue.ts (the background pass, and the check of each learned rule), learned-tidy.ts (Tidy),
// learned-migrate.ts (files from before) and learned-service.ts, which runs it all for the extension.
import type { ChatEntry, ExtensionStorage } from '@kothar/extension-api'
import { readObject, setAside } from './saved-json.ts'
import { looksSecret, redact } from './secrets.ts'
import { clip, oneLine } from './tree.ts'

export const LEARNED_FILE = 'learned-items.md'
// The cursor (the first message not read yet), the lines the user deleted, and the chat's own switch.
export const LEARNED_STATE_FILE = 'learned-items.json'
// A soft limit on the agent's lines, counted without their source tags: past it the Memory tab offers Tidy, which merges
// repeats only once the user keeps its preview. Nothing is ever cut to fit: the whole list goes to every session.
export const LEARNED_SOFT_CHARS = 4_000
// The topic of a line that has none yet (written before topics, or noted while the model couldn't sort it). A file with
// no topics at all is written as before, with no headings.
export const GENERAL_TOPIC = 'General'
export const TOPIC_MAX_CHARS = 40
export const LINE_MAX_CHARS = 300
export const DISMISSED_MAX = 200

// by: 'user' for a message the user pinned, as the shared pinned.md had them (migrateLearned leaves those behind).
// topic: the heading it's under in learned-items.md; none is General.
export type LearnedLine = { text: string; from: number[]; by?: 'user'; topic?: string }
// open: the user's own fold of Learned in this chat's Memory tab (absent: Settings → Show Learned open).
// merging: rules the learn tool added that wait for their check against their topic (one model call each), oldest
// first, so a restart still checks them. tidied: the list's size (ownChars) when the user last kept or discarded a
// Tidy, so the Memory tab offers it again only once the list grows past that.
export type LearnedState = { cursor?: number; dismissed?: string[]; on?: boolean; open?: boolean; merging?: string[]; tidied?: number }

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

// A word in any script: letters with their marks, and digits; and the + or # that ends a name (C++, C#).
const WORD = /[\p{L}\p{Nd}][\p{L}\p{Mn}\p{Mc}\p{Nd}]*(?:(?<=\p{L})[+#]+(?![+#\p{L}\p{Nd}]))?/gu
/**
 * For telling two lines apart: case, punctuation and spacing don't count. Text with no words in it (an emoji) counts as
 * it is, so two such lines aren't taken for the same one.
 */
export const normalized = (text: string) => {
  // The mark that asks for an emoji's coloured form (U+FE0F) isn't a letter's.
  const plain = text.normalize('NFC').toLowerCase().replace(/\uFE0F/g, '')
  return plain.match(WORD)?.join(' ') ?? plain.trim()
}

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

export const dedupe = (lines: LearnedLine[]) => {
  const seen = new Set<string>()
  return lines.filter((line) => {
    const key = normalized(line.text)
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function byFirstSource(a: LearnedLine, b: LearnedLine) {
  return (a.from[0] ?? Infinity) - (b.from[0] ?? Infinity)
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

// The "[Topic] " a prompt puts before a line, which a reply may keep.
export const TOPIC_MARK = /^\s*\[[^\]\n]{1,60}\]\s+/

export const readLines = (storage: ExtensionStorage) => parseLines(storage.read(LEARNED_FILE))
/** The state as it is now, for a caller about to act on it: throws when the file can't be read just now. */
export const stateNow = (storage: ExtensionStorage): LearnedState => (readObject(storage, LEARNED_STATE_FILE) ?? {}) as LearnedState
/** The state to show or look up; {} when it can't be read. */
export const readState = (storage: ExtensionStorage): LearnedState => {
  try {
    return stateNow(storage)
  } catch {
    return {}
  }
}
/** Changes the state from what the file holds now. A damaged file is kept aside first; an unreadable one isn't touched. */
export const changeState = (storage: ExtensionStorage, change: (state: LearnedState) => LearnedState) => {
  const next = change(stateNow(storage))
  setAside(storage, LEARNED_STATE_FILE)
  storage.write(LEARNED_STATE_FILE, JSON.stringify(next, null, 2) + '\n')
}
export const writeLines = (storage: ExtensionStorage, lines: LearnedLine[]) => {
  if (lines.length) storage.write(LEARNED_FILE, linesText(lines))
  else storage.remove(LEARNED_FILE)
}
export const dismiss = (storage: ExtensionStorage, text: string) => {
  changeState(storage, (state) => ({
    ...state,
    dismissed: [...(state.dismissed ?? []).filter((d) => normalized(d) !== normalized(text)), text].slice(-DISMISSED_MAX),
  }))
}
/** Queues a rule the learn tool added for its check against its topic (kept in the state file, so a restart keeps it). */
export const queueMerge = (storage: ExtensionStorage, text: string) => {
  changeState(storage, (state) => ({ ...state, merging: [...(state.merging ?? []).filter((t) => normalized(t) !== normalized(text)), text] }))
}
/** Takes a rule off the ones waiting for their check. */
export const unqueueMerge = (storage: ExtensionStorage, text: string) => {
  changeState(storage, ({ merging: waiting = [], ...rest }) => {
    const merging = waiting.filter((t) => normalized(t) !== normalized(text))
    return merging.length ? { ...rest, merging } : rest
  })
}

/** A line the user or agent names: its number in the list (from 1), or its words (the closest match). */
export function findLine(lines: LearnedLine[], which: unknown): number {
  if (typeof which === 'number' || (typeof which === 'string' && /^\s*\d+\s*$/.test(which))) {
    const index = Number(which) - 1
    return index >= 0 && index < lines.length ? index : -1
  }
  const wanted = typeof which === 'string' ? normalized(which.replace(/^[-*]\s+/, '').replace(SOURCE_TAIL, '')) : ''
  if (!wanted) return -1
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

