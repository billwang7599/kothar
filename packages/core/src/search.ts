import type { ChatEntry, FindHit, SearchHit } from './shared.ts'

/** What search reads of a chat: its name and its log (as loaded from log.jsonl and appended to since). */
export type Searchable = { id: string; name: string; entries: readonly ChatEntry[] }

const SEARCH_LIMIT = 50
const SNIPPET_BEFORE = 40
const SNIPPET_LENGTH = 160
const MAX_QUERY = 200

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const textOf = (entry: ChatEntry): { kind: SearchHit['kind']; text: string } | undefined => {
  if (entry.type === 'user.message') return { kind: 'user', text: entry.text }
  if (entry.type === 'text.completed') return { kind: 'text', text: entry.text }
  if (entry.type === 'worker.report') return { kind: 'report', text: entry.text }
  return undefined
}

/**
 * Message text matching `query`, case-insensitively: newest first, one hit per message, at most `limit`. Each hit
 * carries a one-line snippet around the match, where the match sits in it, and `nth`: how many earlier messages in
 * the same chat also match, so the UI can find that message on screen.
 */
export function searchChats(chats: readonly Searchable[], query: string, limit = SEARCH_LIMIT): SearchHit[] {
  const needle = query.trim().slice(0, MAX_QUERY)
  if (!needle) return []
  const pattern = new RegExp(escape(needle), 'iu')
  const hits: SearchHit[] = []
  for (const chat of chats) {
    let nth = 0
    for (const [index, entry] of chat.entries.entries()) {
      const found = textOf(entry)
      if (!found) continue
      const match = pattern.exec(found.text)
      if (!match) continue
      const { at, ...rest } = { at: entry.at, ...snippet(found.text, match.index, match[0].length) }
      hits.push({ chatId: chat.id, at, kind: found.kind, nth: nth++, entry: index, ...rest })
    }
  }
  return hits.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit)
}

/** At most this many messages come back from Find in this chat: far more than anyone steps through. */
export const FIND_LIMIT = 2000

/**
 * Find in this chat: each message (user message, reply or report) whose text holds `query`, case-insensitively, oldest
 * first, with how many times it does. A reply or report is counted as the transcript draws it, with Markdown's marks
 * left out (a search for `**` finds nothing there); your own messages show as you typed them.
 */
export function findInChat(entries: readonly ChatEntry[], query: string, limit = FIND_LIMIT): { hits: FindHit[]; capped?: true } {
  const needle = query.trim().slice(0, MAX_QUERY)
  if (!needle) return { hits: [] }
  const pattern = new RegExp(escape(needle), 'giu')
  const hits: FindHit[] = []
  for (const [entry, logged] of entries.entries()) {
    const found = textOf(logged)
    if (!found) continue
    // Cheap check first: most messages don't match at all.
    pattern.lastIndex = 0
    if (!pattern.test(found.text)) continue
    const shown = found.kind === 'user' ? found.text : plainText(found.text).text
    const count = shown.match(pattern)?.length ?? 0
    if (!count) continue
    if (hits.length === limit) return { hits, capped: true }
    hits.push({ entry, count })
  }
  return { hits }
}

// Markdown that previews leave out: a line's leading marks (headings, quotes, list bullets, task boxes), whole lines
// that are only markup (code fences, rules, a table's |---| row), and inline marks (bold, italics, strikes, code
// ticks, a link's brackets and address). A table's pipes become spaces.
const LINE_LEAD = /^[ \t]*(?:>[ \t]?)*[ \t]*(?:#{1,6}[ \t]+|(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?/
const MARKUP_LINE = /^[ \t]*(?:(?:```|~~~).*|([-*_])(?:[ \t]*\1){2,}[ \t]*|(?=[|: \t-]*\|)(?=[|: \t-]*-)[|: \t-]+)$/
// Paired inline marks, each pattern's first group the mark: code ticks, then bold and strikes, then italics.
const PAIRED = [/(`+)[^\n]*?\1/g, /(?<![\w*~])(\*\*|__|~~)(?=\S)[^\n]*?\S\1(?![\w*~])/g, /(?<![\w*])([*_])(?=[^\s*])[^\n]*?[^\s*]\1(?![\w*])/g]
const LINK = /(!?\[)[^\]\n]*(\]\([^)\s]*(?:\s+"[^"\n]*")?\))/g

/**
 * `text` as a preview reads it: Markdown marks left out and whitespace runs as one space, with `from[i]`, the index
 * in `text` of the preview's character i, so a match found in the raw text can be placed in it.
 */
function plainText(text: string): { text: string; from: number[] } {
  const drop = new Uint8Array(text.length)
  const space = new Uint8Array(text.length)
  const cut = (start: number, length: number) => drop.fill(1, start, start + length)
  let offset = 0
  for (const line of text.split('\n')) {
    if (MARKUP_LINE.test(line)) cut(offset, line.length)
    else {
      cut(offset, LINE_LEAD.exec(line)![0].length)
      if (line.trimStart().startsWith('|')) for (const [i, c] of [...line].entries()) if (c === '|') space[offset + i] = 1
    }
    offset += line.length + 1
  }
  for (const pattern of PAIRED)
    for (const m of text.matchAll(pattern)) {
      if (drop[m.index]) continue
      cut(m.index, m[1]!.length)
      cut(m.index + m[0].length - m[1]!.length, m[1]!.length)
    }
  for (const m of text.matchAll(LINK)) {
    cut(m.index, m[1]!.length)
    cut(m.index + m[0].length - m[2]!.length, m[2]!.length)
  }
  let out = ''
  const from: number[] = []
  for (let i = 0; i < text.length; i++) {
    if (drop[i]) continue
    const white = space[i] === 1 || /\s/.test(text[i]!)
    if (white && out.endsWith(' ')) continue
    out += white ? ' ' : text[i]
    from.push(i)
  }
  return { text: out, from }
}

// How much of a long message around a match is read for its preview, out to whole lines.
const WINDOW_BEFORE = 400
const WINDOW_AFTER = 800

function snippet(raw: string, index: number, length: number) {
  const from = index > WINDOW_BEFORE ? raw.lastIndexOf('\n', index - WINDOW_BEFORE) + 1 : 0
  const next = raw.indexOf('\n', index + length + WINDOW_AFTER)
  const to = next < 0 ? raw.length : next
  const more = { before: from > 0, after: to < raw.length }
  const plain = plainText(raw.slice(from, to))
  // Where the match sits in the preview: its characters that weren't markup. A match that is all markup (a search for
  // `**`) has none, so the preview shows the raw text instead.
  const at = index - from
  let first = plain.from.findIndex((i) => i >= at)
  let last = first
  while (first >= 0 && last < plain.from.length && plain.from[last]! < at + length) last++
  if (first < 0 || last === first) return flatSnippet(raw, index, length, { before: false, after: false })
  if (plain.text[first] === ' ' && last - first > 1) first++
  if (plain.text[last - 1] === ' ' && last - first > 1) last--
  return flatSnippet(plain.text, first, last - first, more)
}

function flatSnippet(text: string, index: number, length: number, more: { before: boolean; after: boolean }) {
  const start = Math.max(0, index - SNIPPET_BEFORE)
  const end = Math.min(text.length, Math.max(index + length, start + SNIPPET_LENGTH))
  const lead = start > 0 || more.before ? '…' : ''
  const raw = text.slice(start, end)
  // One line: whitespace runs become a space, so the match's place in the snippet has to be counted after that.
  const flat = (s: string) => s.replace(/\s+/g, ' ')
  const before = lead + flat(raw.slice(0, index - start)).trimStart()
  const match = flat(raw.slice(index - start, index - start + length))
  const after = flat(raw.slice(index - start + length)).trimEnd() + (end < text.length || more.after ? '…' : '')
  return { snippet: before + match + after, match: { start: before.length, length: match.length } }
}
