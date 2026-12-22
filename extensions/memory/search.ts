import type { MemoryMessage } from '@kothar/extension-api'
import { conversationIn, isConversation, isStale, oneLine, ownerOf, type Summaries, type Summary } from './tree.ts'

// search: finds a word, a name or a phrase in a chat's saved messages and its summary lines, so an agent can zoom
// straight to it instead of guessing which line to open. It reads only what memory already holds (the messages the host
// keeps numbered, the summaries read once per chat): no index, no model call, nothing leaves the Mac.

export const SEARCH_LIMIT = 10
export const SEARCH_MAX_LIMIT = 30
// A result's snippet: about this many characters around the first match.
export const SNIPPET_CHARS = 200
const SNIPPET_BEFORE = 60
// Occurrences counted per term toward the score; past this a term is just "everywhere" in the message.
const HITS_COUNTED = 5

export const SEARCH_INSTRUCTIONS =
  'search(query) finds exact words in your whole saved history, messages and summary lines, tool output too; all ' +
  'words must match, "quotes" match a phrase. To find a specific detail (a name, an error, a decision), search ' +
  'first, then zoom on the hits; a hit in a tool call names its reply, to zoom with tools=true. No hits? Try a ' +
  'synonym or fewer words, then walk down the summary tree with zoom. For broad questions ("what happened last ' +
  'week") use zoom and date.'

// One term of a query: what it matches, and whether it was a quoted phrase.
type Term = { text: string; pattern: RegExp }

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const WORD_CHAR = /[\p{L}\p{N}_]/u
const EDGE_PUNCTUATION = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu

/** The terms a query names: each "quoted phrase" whole, and every other word, lowercased, without the punctuation at
 * its ends ("DMG?" finds "DMG"). A phrase matches across any run of spaces or line breaks. */
export function parseQuery(query: string): string[] {
  const terms: string[] = []
  for (const [, phrase, word] of query.matchAll(/"([^"]*)"?|(\S+)/g)) {
    const term = phrase !== undefined ? oneLine(phrase) : word!.replace(EDGE_PUNCTUATION, '') || word!
    const lower = term.toLowerCase()
    if (lower && !terms.includes(lower)) terms.push(lower)
  }
  return terms
}

const termsOf = (query: string): Term[] =>
  parseQuery(query)
    // Longest first: a long term is usually the rarest, so most texts are passed over after one test.
    .sort((a, b) => b.length - a.length)
    .map((text) => ({ text, pattern: new RegExp(text.split(' ').map(escape).join('\\s+'), 'gi') }))

const wholeWordAt = (text: string, start: number, end: number) =>
  !WORD_CHAR.test(text[start - 1] ?? '') && !WORD_CHAR.test(text[end] ?? '')

// How well text matches every term, or undefined when one is missing; first: where the first match of the query's
// first term starts, for the snippet. Per term: a point for each occurrence (up to HITS_COUNTED), three more when one
// stands as a whole word. Five more when the words appear side by side in the query's order.
function scoreOf(text: string, terms: Term[], order: Term[], together: RegExp | undefined) {
  let score = 0
  let first = -1
  for (const term of terms) {
    term.pattern.lastIndex = 0
    let match = term.pattern.exec(text)
    if (!match) return undefined
    let hits = 0
    let whole = false
    for (; match && hits < HITS_COUNTED; match = term.pattern.exec(text)) {
      hits++
      whole ||= wholeWordAt(text, match.index, match.index + match[0].length)
      if (term === order[0] && first < 0) first = match.index
    }
    score += hits + (whole ? 3 : 0)
  }
  if (together) {
    together.lastIndex = 0
    const match = together.exec(text)
    if (match) {
      score += 5
      first = match.index
    }
  }
  return { score, first: Math.max(0, first) }
}

/** About SNIPPET_CHARS of text on one line around position at, with … where it was cut. */
export function snippetOf(text: string, at: number) {
  const start = Math.max(0, at - SNIPPET_BEFORE)
  const end = Math.min(text.length, start + SNIPPET_CHARS)
  return `${start > 0 ? '…' : ''}${oneLine(text.slice(start, end))}${end < text.length ? '…' : ''}`
}

// tool: for a hit in a tool call or its output, its own id; id is then the reply it belongs to (ownerOf).
export type SearchHit = { id: number; n: number; kind: string; at: string; score: number; snippet: string; tool?: number }
export type SearchOptions = { limit?: number; from?: number; to?: number }

// The tool call to a search tool (any engine's prefix: search, mcp__kothar__search) and its input.
const SEARCH_CALL = /^(?:\S*[_.:])?search (\{.*\})$/s

const isSearchCall = (message: MemoryMessage, query: string) => {
  const call = message.kind === 'tool' ? SEARCH_CALL.exec(message.text) : null
  try {
    return !!call && (JSON.parse(call[1]!) as { query?: unknown }).query === query
  } catch {
    return false
  }
}

/** Where the turn running this search starts, when the chat ends on this very call: a call is logged before it runs,
 * so the newest tool calls and output (others may run beside it) include a call to search with the same query. Its
 * turn starts at the message that woke the agent (the user's, or a subagent's report); without one, at the call.
 * undefined otherwise, such as for a subagent reading its parent's memory as it was at launch. */
export function runningTurnStart(messages: readonly MemoryMessage[], query: string): number | undefined {
  let id = messages.length - 1
  for (; id >= 0 && (messages[id]!.kind === 'tool' || messages[id]!.kind === 'echo'); id--) {
    if (!isSearchCall(messages[id]!, query)) continue
    const asked = messages.findLastIndex((m) => m.kind === 'user' || m.kind === 'work')
    return asked >= 0 ? asked : id
  }
  return undefined
}

/** Every message and summary line matching the query, best first, newer first among equal scores (a message before
 * the summary that ends on it), up to limit; total: how many matched in all. from and to (message ids, inclusive)
 * narrow it, to the summaries that overlap them too. A one-message summary is left out when its message matched.
 * The turn running this search (runningTurnStart) is left out unless to reaches into it: the agent has its own message
 * and call already, and they'd match every word and rank first. */
export function searchMemory(messages: readonly MemoryMessage[], summaries: Summaries | undefined, query: string, options: SearchOptions = {}) {
  const order = parseQuery(query)
  if (!order.length) throw new Error('search needs words to look for')
  const terms = termsOf(query)
  const firstTerm = terms.find((term) => term.text === order[0])!
  const words = order.filter((term) => !term.includes(' '))
  // Two or more plain words in a row in the text count extra, as if quoted.
  const together = !query.includes('"') && words.length > 1 ? new RegExp(words.map(escape).join('\\s+'), 'gi') : undefined
  const from = Math.max(0, options.from ?? 0)
  const end = options.to === undefined ? (runningTurnStart(messages, query) ?? messages.length) - 1 : options.to
  const to = Math.min(messages.length - 1, end)
  const limit = Math.min(SEARCH_MAX_LIMIT, Math.max(1, options.limit ?? SEARCH_LIMIT))

  const hits: SearchHit[] = []
  const matched = new Set<number>()
  for (let id = from; id <= to; id++) {
    const message = messages[id]!
    const found = scoreOf(message.text, terms, [firstTerm], together)
    if (!found) continue
    matched.add(id)
    const snippet = snippetOf(message.text, found.first)
    if (isConversation(message.kind)) hits.push({ id, n: 1, kind: message.kind, at: message.at, score: found.score, snippet })
    else hits.push({ id: ownerOf(messages, id), n: 1, kind: message.kind, at: message.at, score: found.score, snippet, tool: id })
  }
  if (summaries) {
    for (const summary of summaries.all() as Iterable<Summary>) {
      const { id, n, text, at } = summary
      if (id + n - 1 < from || id > to || isStale(messages, summary) || (n === 1 && matched.has(id))) continue
      // A summary of nothing but tool calls is left over from before the tree held only the conversation: no line now.
      if (conversationIn(messages, id, id + n) === 0) continue
      const found = scoreOf(text, terms, [firstTerm], together)
      if (found) hits.push({ id, n, kind: 'summary', at, score: found.score, snippet: snippetOf(text, found.first) })
    }
  }
  hits.sort((a, b) => b.score - a.score || b.id + b.n - (a.id + a.n) || a.n - b.n || (b.tool ?? -1) - (a.tool ?? -1))
  return { hits: hits.slice(0, limit), total: hits.length, from, to }
}

/** search's reply: one line per hit, `id|kind, at: snippet` (`id+n|summary` for a summary line), ready to zoom. */
export function search(messages: readonly MemoryMessage[], summaries: Summaries | undefined, query: string, options: SearchOptions = {}) {
  if (!messages.length) return 'This chat has no messages to search yet.'
  for (const [name, value] of Object.entries(options)) {
    if (value !== undefined && (!Number.isInteger(value) || value < 0)) throw new Error(`${name} must be a whole number from 0`)
  }
  if (options.from !== undefined && options.to !== undefined && options.from > options.to) throw new Error('from must not be past to')
  const { hits, total, from, to } = searchMemory(messages, summaries, query, options)
  if (to < from) return `Messages ${from}–${messages.length - 1} are this turn's own, which search leaves out. Give to to search them.`
  const range = `messages ${from}–${to}`
  if (!hits.length) {
    return `No matches for ${JSON.stringify(query)} in ${range}. Try a synonym or fewer words, or walk down the summary tree with zoom.`
  }
  const head =
    `${total === hits.length ? total : `${hits.length} of ${total}`} match${total === 1 ? '' : 'es'} for ` +
    `${JSON.stringify(query)} in ${range}, best first. zoom(id, 1) reads a message; zoom(id, n) opens a summary line.`
  const lines = hits.map(({ id, n, kind, at, snippet, tool }) =>
    tool !== undefined
      ? `${id}|${kind === 'echo' ? 'tool output' : 'tool call'} ${tool} under reply ${id}, ${at}: ${snippet} (zoom(${id}, 1, tools=true))`
      : `${n === 1 && kind !== 'summary' ? id : `${id}+${n}`}|${kind}, ${at}: ${snippet}`,
  )
  return [head, ...lines].join('\n')
}
