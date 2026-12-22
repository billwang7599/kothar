import type { CompletionRequest, MemoryMessage, ExtensionStorage } from '@kothar/extension-api'
import { parseLooseJson, scanSummaries } from './json.ts'
import { type JobOutcome, offlineFor, openJobQueue, sleptThrough, timedOutAwake, type Timers } from './queue.ts'

// The zoomable summary tree: every message, and every aligned block of 2^k messages, gets a one-line summary in the
// chat's summaries.jsonl. A session's view shows the latest messages in full and older ones as id+n|text lines that
// cover more the older they are; zoom opens any line back to the original messages.
//
// The tree holds the conversation only (isConversation): the user's words, replies, reports and notes. Tool calls and
// their output (tool, echo) keep their ids, so nothing that names a message moves, but they're empty spots in the tree:
// never summarized, never a line, never sent in full. A block of nothing but tool calls has no line; a block with one
// such half takes the other half's line. Summaries written before this (which may mention tool calls) still match
// their blocks, so nothing is written again. zoom(id, 1, tools) gives a reply's tool calls when asked (toolsOf).

export const LINE_MAX_CHARS = 280
export const LINE_CHARS_PER_LEVEL = 40
export const SUMMARY_CLIP_FACTOR = 2
const PREVIOUS_PREVIEW_CHARS = 150
export const MESSAGE_MAX_CHARS = 4_000
export const TAIL_MAX_CHARS = 40_000
export const COMPACT_MIN_CHARS = TAIL_MAX_CHARS / 2
export const VIEW_MAX_CHARS = 48_000
export const LINES_PER_LEVEL = [16, 12, 8, 4]
export const ZOOM_PAGE_CHARS = 25_000
export const LEAF_INPUT_MAX_CHARS = 12_000
export const BATCH_MAX_ITEMS = 24
export const BATCH_MAX_INPUT_CHARS = 60_000
export const ITEM_MAX_ATTEMPTS = 3
// A lone item that runs out its whole time awake this many times is reported (once is quietly retried).
export const ITEM_TIMEOUTS_REPORTED = 2
export const COMPACT_DEBOUNCE_MS = 2_000
export const RETRY_BASE_MS = 10_000
export const RETRY_MAX_MS = 600_000
export const COMPLETE_TIMEOUT_MS = 180_000
// One tool call or output in zoom(id, 1, tools): cut past this, with how to read the rest.
export const TOOL_ENTRY_MAX_CHARS = 2_000

export const MEMORY_INSTRUCTIONS =
  'Each message you get starts with your memory of this chat: the whole conversation, oldest first. Older ' +
  'messages appear as one-line summaries, id+n|text, each covering messages id to id+n-1. Recent lines ' +
  'cover one message each; the older the messages, the more a line covers. The latest messages follow in full. ' +
  'Items are tagged by kind: user (the user\'s words), work (a report from a subagent or a message from another ' +
  'chat), talk (your replies) and note (a turn that ended early). Your tool calls and their output are left out ' +
  "(the gaps in the ids), so say in your reply what you learned that will matter later. The memory's latest word " +
  'on a thing is the truth.'

export const ZOOM_INSTRUCTIONS =
  'zoom(id, n) opens line id+n into the two lines of n/2 under it, and zoom(id, 1) gives message id whole, in ' +
  `pages of ${ZOOM_PAGE_CHARS.toLocaleString('en-US')} characters past that (offset and limit pick a part). You ` +
  'can zoom out too: zoom(id, n) opens any block with n a power of 2 and id a multiple of n. zoom(id, 1, tools: ' +
  "true) also gives the tool calls and output of reply id's turn, for when you need an exact command, path or " +
  'output. date(id) gives the ' +
  'date and time of message id. Before you act, guess or ask about something, find its latest mention and zoom ' +
  'until you have it whole. A line is a lead, not an answer: it drops or rewords exact paths, numbers, names, ' +
  'wording and reasons. Before you state one from the past, find the message (search for it, or zoom(id, 1)) and ' +
  "take it from there; if you can't, say you aren't sure. Only when the user asks you to forget or remove " +
  'something, forget(ids) removes those messages for good, after the user confirms.'

export const COMPACTOR_INSTRUCTIONS = `You write the memory of a long chat between a user and an AI agent. Each <item> is \
either one message to summarize, or two adjacent summaries (key|text lines, oldest first) to merge into one. Write \
one summary per item, as a single line of plain text.

Message kinds: user (the user's words), work (a report from a subagent or a message from another chat), talk (the \
agent's reply), note (a turn that ended early). Older summaries may also mention tool (a tool call) and echo (its \
output).

- Tag what you keep by kind, in order: "user: … work: … talk: …".
- Keep the specifics: the user's requests and decisions in their own words, names, ids, hashes, numbers, paths, \
URLs, commands, errors, and what is still open or undecided.
- max_chars is a hard limit. A merge must fit in about the length of one half, so compress both: keep decisions, \
outcomes, findings and open questions, and drop the steps that led to them. Never copy the halves or their keys.
- Drop greetings, filler and repetition. When a later part settles or reverses an earlier one, keep the outcome.
- A message may open with "(previous: …)", the message before it. That is context only; don't summarize it.
- No newlines, no preamble.

Reply with JSON only: {"summaries":[{"key":"<the item's key>","text":"<summary>"}]}, one entry per item.`

export type Summary = { id: number; n: number; text: string; at: string }
export type Summaries = ReturnType<typeof openSummaries>
// Where a chat's summaries live: summaries.jsonl in its folder, through the host's chat storage.
// write: replaces the whole file, to drop summaries (Summaries.drop); without it they're only forgotten.
export type SummaryFile = { read(): string | undefined; append(text: string): void; write?(text: string): void }
type Block = { id: number; n: number }
type LineOf = (id: number, n: number) => string | undefined

export const SUMMARIES_FILE = 'summaries.jsonl'
export const summaryFileOf = (storage: Pick<ExtensionStorage, 'read' | 'append' | 'write'>): SummaryFile => ({
  read: () => storage.read(SUMMARIES_FILE),
  append: (text) => storage.append(SUMMARIES_FILE, text),
  write: (text) => storage.write(SUMMARIES_FILE, text),
})

const keyOf = (id: number, n: number) => `${id}+${n}`

export function openSummaries(file: SummaryFile) {
  const records = new Map<string, Summary>()
  // Per change (an add or a drop), the lowest end (id + n) of the blocks it touched, in order: a cache of lines for the
  // messages before some point (openPendingScan) tells from it whether a change reached in.
  const changes: number[] = []
  const lowestEnd = (summaries: Iterable<Summary>) => {
    let low = Infinity
    for (const { id, n } of summaries) low = Math.min(low, id + n)
    return low
  }
  for (const line of (file.read() ?? '').split('\n')) {
    try {
      const { id, n, text, at } = JSON.parse(line)
      if (typeof text === 'string' && text && typeof at === 'string') records.set(keyOf(id, n), { id, n, text, at })
    } catch {}
  }
  return {
    get: (id: number, n: number) => records.get(keyOf(id, n)),
    // Every summary kept, in no set order (search reads them all).
    all: () => records.values(),
    // How many changes so far, and the lowest end of a block changed since then (Infinity when none).
    version: () => changes.length,
    changedSince(version: number) {
      let low = Infinity
      for (let i = version; i < changes.length; i++) low = Math.min(low, changes[i]!)
      return low
    },
    add(summaries: Summary[]) {
      if (!summaries.length) return
      file.append(summaries.map((summary) => JSON.stringify(summary) + '\n').join(''))
      for (const summary of summaries) records.set(keyOf(summary.id, summary.n), summary)
      changes.push(lowestEnd(summaries))
    },
    // Forgets the summaries `stale` picks and writes the file again without them, so their text leaves the disk too.
    // Returns how many went.
    drop(stale: (summary: Summary) => boolean) {
      const gone = [...records].filter(([, summary]) => stale(summary))
      if (!gone.length) return 0
      for (const [key] of gone) records.delete(key)
      changes.push(lowestEnd(gone.map(([, summary]) => summary)))
      file.write?.([...records.values()].map((summary) => JSON.stringify(summary) + '\n').join(''))
      return gone.length
    },
  }
}

// A summary that no longer matches the chat's messages: it reaches past them, or the message it ends on isn't the
// one it was written for (messages were deleted, so the ids after them moved).
export const isStale = (messages: readonly MemoryMessage[], { id, n, at }: Summary) =>
  id + n > messages.length || messages[id + n - 1]!.at !== at

export const lineMaxChars = (n: number) => LINE_MAX_CHARS + LINE_CHARS_PER_LEVEL * Math.log2(n)

export const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()
export const clip = (text: string, maxChars: number) =>
  text.length > maxChars ? `${text.slice(0, Math.max(0, maxChars - 1))}…` : text
const lowBit = (b: number) => b & -b

// Whether a message is part of the conversation the tree summarizes: anything but a tool call (tool) or its output (echo).
export const isConversation = (kind: string) => kind !== 'tool' && kind !== 'echo'
// A reply that closes a run of tool calls: the agent's words (talk) or a turn that ended early (note).
const isReply = (kind: string) => kind === 'talk' || kind === 'note'

// Per messages array, how many conversation messages come before each id (index id), worked out once per length.
const prefixes = new WeakMap<readonly MemoryMessage[], Int32Array>()
function prefixOf(messages: readonly MemoryMessage[]) {
  let prefix = prefixes.get(messages)
  if (prefix?.length !== messages.length + 1) {
    prefix = new Int32Array(messages.length + 1)
    for (let id = 0; id < messages.length; id++) prefix[id + 1] = prefix[id]! + (isConversation(messages[id]!.kind) ? 1 : 0)
    prefixes.set(messages, prefix)
  }
  return prefix
}
/** How many conversation messages ids from to `to` - 1 hold (clamped to the chat). */
export function conversationIn(messages: readonly MemoryMessage[], from: number, to: number) {
  const prefix = prefixOf(messages)
  const clamp = (x: number) => Math.max(0, Math.min(messages.length, x))
  return prefix[clamp(to)]! - prefix[clamp(from)]!
}

/** The reply a tool call or output belongs to: the next reply (talk or note) after it, else (its turn has none yet)
 * the conversation message before it. A conversation message is its own. */
export function ownerOf(messages: readonly MemoryMessage[], id: number): number {
  if (isConversation(messages[id]!.kind)) return id
  for (let next = id + 1; next < messages.length; next++) {
    const kind = messages[next]!.kind
    if (isReply(kind)) return next
  }
  for (let before = id - 1; before >= 0; before--) if (isConversation(messages[before]!.kind)) return before
  return id
}

/** The tool calls and output that belong to message id (ownerOf), oldest first. For a reply, those since the reply
 * before it (messages the user sent in between are skipped: the same turn); for any other message, only those after
 * it when no reply follows. */
export function toolsOf(messages: readonly MemoryMessage[], id: number): MemoryMessage[] {
  const tools: MemoryMessage[] = []
  if (isReply(messages[id]!.kind)) {
    for (let before = id - 1; before >= 0 && !isReply(messages[before]!.kind); before--) {
      if (!isConversation(messages[before]!.kind)) tools.push(messages[before]!)
    }
    return tools.reverse()
  }
  for (let next = id + 1; next < messages.length; next++) {
    if (!isConversation(messages[next]!.kind)) tools.push(messages[next]!)
    else if (isReply(messages[next]!.kind)) return []
  }
  return tools.filter((tool) => ownerOf(messages, tool.id) === id)
}
const floorPow2 = (x: number) => 2 ** (31 - Math.clz32(x))
export const escapeTag = (text: string, tag: string) => text.replace(new RegExp(`</(${tag})`, 'gi'), '<\\/$1')

// known: lines already worked out for some blocks, by key (openPendingScan's settled blocks), taken as they are.
export function lineReader(messages: MemoryMessage[], summaries: Summaries, known?: ReadonlyMap<string, string>): LineOf {
  const memo = new Map<string, string | undefined>(known)
  const lineOf: LineOf = (id, n) => {
    if (id + n > messages.length) return undefined
    // Nothing but tool calls: no line, '' (an empty spot, never undefined, so nothing waits on it).
    if (conversationIn(messages, id, id + n) === 0) return ''
    const key = keyOf(id, n)
    if (memo.has(key)) return memo.get(key)
    // A summary names its last message's time, so one left over from other numbering is ignored and redone.
    const stored = summaries.get(id, n)
    let line = stored?.at === messages[id + n - 1]!.at ? stored.text : undefined
    if (line === undefined && n === 1) {
      const { kind, text } = messages[id]!
      const verbatim = oneLine(`${kind}: ${text}`)
      if (verbatim.length <= LINE_MAX_CHARS) line = verbatim
    }
    if (line === undefined && n > 1) {
      const left = lineOf(id, n / 2)
      const right = lineOf(id + n / 2, n / 2)
      // A half of only tool calls: the block is the other half, with its line.
      if (left === '') line = right
      else if (right === '') line = left
      else if (left !== undefined && right !== undefined && left.length + 1 + right.length <= lineMaxChars(n)) {
        line = `${left} ${right}`
      }
    }
    memo.set(key, line)
    return line
  }
  return lineOf
}

// A view line: the block it covers and its text; pending: no summary yet, so the text is a clipped stand-in.
export type ViewLine = { id: number; n: number; text: string; pending: boolean }

function blockItems(messages: MemoryMessage[], lineOf: LineOf, { id, n }: Block): ViewLine[] {
  const line = lineOf(id, n)
  if (line === '') return []
  if (line !== undefined) return [{ id, n, text: line, pending: false }]
  const half = n / 2
  const left = n > 1 ? lineOf(id, half) : undefined
  const right = n > 1 ? lineOf(id + half, half) : undefined
  // One half is tool calls only: the block is the other half, as that half would be shown.
  if (left === '') return blockItems(messages, lineOf, { id: id + half, n: half })
  if (right === '') return blockItems(messages, lineOf, { id, n: half })
  if (left !== undefined && right !== undefined) {
    return [
      { id, n: half, text: left, pending: false },
      { id: id + half, n: half, text: right, pending: false },
    ]
  }
  return [{ id, n, text: fallbackLine(messages, lineOf, { id, n }), pending: true }]
}

const lineText = ({ id, n, text, pending }: ViewLine) => `${id}+${n}|${text}${pending ? ' (not summarized yet: zoom it)' : ''}`

export function fallbackLine(messages: MemoryMessage[], lineOf: LineOf, { id, n }: Block): string {
  if (n === 1) return clip(oneLine(`${messages[id]!.kind}: ${messages[id]!.text}`), lineMaxChars(1))
  const halves = [id, id + n / 2].filter((start) => lineOf(start, n / 2) !== '')
  if (halves.length < 2) {
    const start = halves[0]
    return start === undefined ? '' : (lineOf(start, n / 2) ?? fallbackLine(messages, lineOf, { id: start, n: n / 2 }))
  }
  const halfChars = Math.floor((lineMaxChars(n) - 1) / 2)
  const half = (start: number) =>
    clip(lineOf(start, n / 2) ?? fallbackLine(messages, lineOf, { id: start, n: n / 2 }), halfChars)
  return `${half(id)} ${half(id + n / 2)}`
}

// has: whether a block holds any conversation; one that doesn't is left out and not counted toward its level's lines.
function coverOf(ranges: [number, number][], perLevel: number, has: (block: Block) => boolean): Block[] {
  const blocks: Block[] = []
  let level = 0
  let count = 0
  for (const [start, end] of ranges) {
    for (let b = end; b > start; ) {
      const n = Math.min(2 ** level, lowBit(b), floorPow2(b - start))
      const block = { id: b - n, n }
      b -= n
      if (!has(block)) continue
      blocks.push(block)
      if (n === 2 ** level) count++
      if (count >= perLevel && b % 2 ** (level + 1) === 0) {
        level++
        count = 0
      }
    }
  }
  return blocks
}

export function fullMessage({ id, kind, text }: MemoryMessage, zoomable: boolean) {
  const rest = zoomable ? `; zoom(${id}) for the rest` : ''
  const body =
    zoomable && text.length > MESSAGE_MAX_CHARS
      ? `${text.slice(0, MESSAGE_MAX_CHARS)}… cut at ${MESSAGE_MAX_CHARS} of ${text.length} chars${rest}`
      : text
  return `<message id="${id}" kind="${kind}">\n${escapeTag(body, 'message')}\n</message>`
}

// What a session's view is made of, oldest first: summary lines (ViewLine) and the messages sent in full. memoryView
// joins them into the text; the Memory panel (map.ts) draws them.
export type ViewItem = (ViewLine & { full?: undefined }) | { id: number; n: 1; text: string; full: true }

// The latest messages in full: the message asked (the last user's or worker's) and the reply after it always, then the
// newest conversation messages, newest first, until there are `full` of them or the next would pass tailMaxChars.
// capped: the chars stopped it before `full` while older messages were left, so fewer went than asked for.
export type TailOptions = { full?: number; tailMaxChars?: number }
export function tailOf(messages: readonly MemoryMessage[], { full: count = Infinity, tailMaxChars = TAIL_MAX_CHARS }: TailOptions = {}) {
  const full = new Map<number, string>()
  const asked = messages.findLastIndex((m) => m.kind === 'user' || m.kind === 'work')
  const lastTalk = messages.findLastIndex((m) => m.kind === 'talk')
  for (const id of new Set([asked, lastTalk > asked ? lastTalk : -1])) {
    if (id >= 0) full.set(id, fullMessage(messages[id]!, true))
  }
  let budget = tailMaxChars - [...full.values()].reduce((sum, text) => sum + text.length, 0)
  let capped = false
  for (let id = messages.length - 1; id >= 0 && full.size < count; id--) {
    // Tool calls are never sent, not even the latest turn's: zoom(id, 1, tools) has them.
    if (full.has(id) || !isConversation(messages[id]!.kind)) continue
    const text = fullMessage(messages[id]!, true)
    if (text.length > budget) {
      capped = true
      break
    }
    budget -= text.length
    full.set(id, text)
  }
  return { full, capped }
}

// full: how many of the latest messages go in full (every one that fits tailMaxChars when absent). tailMaxChars: the
// most their text may come to (TAIL_MAX_CHARS unless a split view keeps room for its recent part). fullIds: exactly
// these go in full instead (the panel's map of a split view, nextFull).
export function viewItems(
  messages: MemoryMessage[],
  summaries: Summaries,
  options: TailOptions & { fullIds?: ReadonlySet<number> } = {},
): ViewItem[] {
  if (!messages.length) return []
  const { fullIds } = options
  const full = fullIds
    ? new Map([...fullIds].filter((id) => id < messages.length && isConversation(messages[id]!.kind)).sort((a, b) => b - a).map((id) => [id, fullMessage(messages[id]!, true)]))
    : tailOf(messages, options).full

  const ranges: [number, number][] = []
  for (let id = messages.length - 1, end = messages.length; id >= -1; id--) {
    if (id >= 0 && !full.has(id)) continue
    if (end > id + 1) ranges.push([id + 1, end])
    end = id
  }
  const lineOf = lineReader(messages, summaries)
  let lines: ViewLine[] = []
  for (const perLevel of LINES_PER_LEVEL) {
    lines = coverOf(ranges, perLevel, ({ id, n }) => conversationIn(messages, id, id + n) > 0).reverse().flatMap((block) => blockItems(messages, lineOf, block))
    if (lines.reduce((sum, line) => sum + lineText(line).length + 1, 0) <= VIEW_MAX_CHARS) break
  }

  const items: ViewItem[] = [...lines, ...[...full].map(([id, text]) => ({ id, n: 1 as const, text, full: true as const }))]
  return items.sort((a, b) => a.id - b.id)
}

// The text of one view item as the session gets it.
export const itemText = (item: ViewItem) => (item.full ? item.text : lineText(item))

export function memoryView(messages: MemoryMessage[], summaries: Summaries, options: TailOptions = {}) {
  const items = viewItems(messages, summaries, options)
  return items
    .map((item, i) => (i === 0 ? '' : item.full || items[i - 1]!.full ? '\n\n' : '\n') + itemText(item))
    .join('')
}

// The view split for the prompt cache. Engines cache the start of what they send and re-read it for a small part of
// the price, but only while it stays byte for byte the same; a view that changes every message is paid for again in
// full each time. So the view goes in two parts:
// - stable: the view as it was at the last rebuild, kept in FROZEN_FILE and sent unchanged message after message.
//   Kothar puts it at the end of the session's instructions, where engines cache it.
// - recent: every message since, in full (tool calls left out, as always), put before the new message.
// The recent part is paid for in full each message, and a rebuild pays for the instructions and the whole stable part
// again (at a longer-lived cache's price, REBUILD_COST of a recent char's on Claude). So the view is rebuilt once what
// the recent parts have cost since the last rebuild passes what a rebuild costs, or once the recent part would pass
// RECENT_MAX_CHARS. A rebuild puts everything so far in the stable part: lines for the older messages and the latest
// `full` messages in full (Settings → Memory → Messages in full, or the chat's own number), at most STABLE_TAIL_CHARS
// of them. Every rebuild pays for all of the stable part again, so a long tail in full there is the costliest part of
// memory on a long chat; the messages after it come in full in the recent part anyway, so every session gets at least
// `full` in full, and the asked message and the reply to it always go in full. Both parts together are never longer
// than one whole view (STABLE_TAIL_CHARS + RECENT_MAX_CHARS = TAIL_MAX_CHARS). Before the first rebuild the stable part
// is empty: a short chat goes in full, all of it recent. A new `full` rebuilds at the next message.
// The number only picks which messages are sent in full: summaries are by message ids, so changing it writes none
// again.
// A summary written since the rebuild shows at the next one; until then its block keeps its stand-in line, and zoom
// reads the summary.
export const FROZEN_FILE = 'frozen.json'
export const RECENT_MAX_CHARS = 16_000
// How many of the latest messages a rebuild keeps in full in the stable part, unless set (Messages in full), and the
// range the setting takes.
export const FULL_MESSAGES = 4
export const FULL_MESSAGES_MIN = 2
export const FULL_MESSAGES_MAX = 100
// The most those messages may come to, whatever the number: a long message is cut at MESSAGE_MAX_CHARS, but a big
// number of them could still crowd out the rest. Past it, fewer go in full (the Memory tab says so).
export const STABLE_TAIL_CHARS = TAIL_MAX_CHARS - RECENT_MAX_CHARS
// A setting or saved value as a number of messages in full: a whole number in range, else undefined.
export const fullCount = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(FULL_MESSAGES_MAX, Math.max(FULL_MESSAGES_MIN, Math.round(value))) : undefined
// A rebuild's cost per char against the recent part's: Claude's hour-long cache write against its five-minute one.
export const REBUILD_COST = 1.6
// The instructions a rebuild sends again with the stable part, about (Kothar's own and the engine's, before memory).
export const INSTRUCTIONS_CHARS = 12_000
// full: the number of messages in full it was made with (absent in one from before the setting: taken as any).
// zoom: left from when a view could be made without zoom (no "zoom it" notes). Every view has them now, so one saved
// with zoom: false is rebuilt, as it always was; new ones still write zoom: true, so an older Kothar reuses them.
export type Frozen = { upTo: number; at: string; zoom?: boolean; text: string; full?: number }
export type SplitView = { stable: string; recent: string }
type FrozenStorage = Pick<ExtensionStorage, 'read' | 'write'>

// The saved stable part, if it still matches the chat: it names its last message's time, so one made before messages
// were deleted (their ids moved) is rebuilt, and one made without zoom or for another number in full too.
export function readFrozen(storage: Pick<ExtensionStorage, 'read'>, messages: readonly MemoryMessage[], full?: number): Frozen | undefined {
  try {
    const saved = JSON.parse(storage.read(FROZEN_FILE) ?? 'null') as Frozen | null
    if (!saved || !Number.isInteger(saved.upTo) || saved.upTo < 1 || typeof saved.text !== 'string') return undefined
    if (saved.zoom === false || saved.upTo > messages.length || messages[saved.upTo - 1]!.at !== saved.at) return undefined
    if (full !== undefined && saved.full !== undefined && saved.full !== full) return undefined
    return saved
  } catch {
    return undefined
  }
}

// The recent part from message `from` on, and what the recent parts have come to since `from`: each turn after it saw
// the messages before its own (a turn starts with a user's or worker's message), and this one sees them all.
function recentOf(messages: readonly MemoryMessage[], from: number) {
  const texts: string[] = []
  let chars = 0
  let sent = 0
  for (const message of messages.slice(from)) {
    if (!isConversation(message.kind)) continue
    if ((message.kind === 'user' || message.kind === 'work') && chars) sent += chars
    const text = fullMessage(message, true)
    texts.push(text)
    chars += text.length + (texts.length > 1 ? 2 : 0)
  }
  return { text: texts.join('\n\n'), sent: sent + chars }
}

// Whether the next view rebuilds, and the stable part it would keep otherwise.
function planOf(messages: readonly MemoryMessage[], storage: Pick<ExtensionStorage, 'read'>, full: number) {
  const saved = readFrozen(storage, messages, full)
  const stable = saved?.text ?? ''
  const recent = recentOf(messages, saved?.upTo ?? 0)
  const rebuild = recent.text.length > RECENT_MAX_CHARS || recent.sent >= REBUILD_COST * (stable.length + INSTRUCTIONS_CHARS)
  return { saved, stable, recent: recent.text, rebuild }
}

export type SplitOptions = { full?: number }
export function splitView(messages: MemoryMessage[], summaries: Summaries, storage: FrozenStorage, { full = FULL_MESSAGES }: SplitOptions = {}): SplitView | string {
  if (!messages.length) return ''
  const plan = planOf(messages, storage, full)
  if (!plan.rebuild) return { stable: plan.stable, recent: plan.recent }
  const text = memoryView(messages, summaries, { full, tailMaxChars: STABLE_TAIL_CHARS })
  const frozen: Frozen = { upTo: messages.length, at: messages.at(-1)!.at, zoom: true, text, full }
  try {
    storage.write(FROZEN_FILE, JSON.stringify(frozen) + '\n')
  } catch {
    // Not saved: the next message rebuilds it, as this one did.
  }
  return { stable: text, recent: '' }
}

// Which messages the next session gets in full, read-only (the Memory tab's map): the latest `full` as the stable part
// keeps them (at its last rebuild, or now if the next message rebuilds) and every one since. capped: how many it keeps,
// when fewer than `full` fit STABLE_TAIL_CHARS.
export function nextFull(messages: readonly MemoryMessage[], storage: Pick<ExtensionStorage, 'read'>, { full = FULL_MESSAGES }: SplitOptions = {}) {
  const ids = new Set<number>()
  if (!messages.length) return { ids }
  const plan = planOf(messages, storage, full)
  const upTo = plan.rebuild ? messages.length : (plan.saved?.upTo ?? 0)
  const tail = upTo ? tailOf(messages.slice(0, upTo), { full, tailMaxChars: STABLE_TAIL_CHARS }) : undefined
  for (const id of tail?.full.keys() ?? []) ids.add(id)
  for (let id = upTo; id < messages.length; id++) if (isConversation(messages[id]!.kind)) ids.add(id)
  return { ids, ...(tail?.capped && { capped: tail.full.size }) }
}

const checkId = (messages: MemoryMessage[], id: number) => {
  if (!Number.isInteger(id) || id < 0 || id >= messages.length) {
    const has = messages.length ? `messages 0 to ${messages.length - 1}` : 'no messages yet'
    throw new Error(`No message ${id}; this chat has ${has}`)
  }
  return messages[id]!
}

export function zoom(
  messages: MemoryMessage[],
  summaries: Summaries,
  id: number,
  n = 1,
  offset = 0,
  limit = ZOOM_PAGE_CHARS,
  tools = false,
) {
  const message = checkId(messages, id)
  if (!Number.isInteger(n) || n < 1 || (n & (n - 1)) !== 0) throw new Error(`zoom(${id}, ${n}): n must be a power of 2`)
  if (id % n !== 0) throw new Error(`zoom(${id}, ${n}): id must be a multiple of n`)
  if (tools && n !== 1) throw new Error(`zoom(${id}, ${n}): tools opens one reply's tool calls; use n=1`)
  if (n === 1) {
    const { kind, at } = message
    const text = tools ? message.text + toolsText(messages, id) : message.text
    if (!Number.isInteger(offset) || offset < 0 || (offset > 0 && offset >= text.length)) {
      throw new Error(`zoom(${id}, 1): offset must be from 0 to ${Math.max(0, text.length - 1)}`)
    }
    const end = Math.min(text.length, offset + Math.min(Math.max(1, Math.floor(limit)), ZOOM_PAGE_CHARS))
    const paged = offset > 0 || end < text.length ? `, chars ${offset}–${end} of ${text.length}` : ''
    const more = end < text.length ? `\n\n(more: zoom(${id}, 1, offset=${end}${tools ? ', tools=true' : ''}))` : ''
    return `${id}|${kind}, ${at}${paged}\n\n${text.slice(offset, end)}${more}`
  }
  const lineOf = lineReader(messages, summaries)
  const half = n / 2
  const blocks: Block[] = []
  for (const start of [id, id + half]) {
    const end = Math.min(start + half, messages.length)
    for (let b = start; b < end; b += blocks.at(-1)!.n) {
      blocks.push({ id: b, n: Math.min(b === 0 ? Infinity : lowBit(b), floorPow2(end - b)) })
    }
  }
  const items = blocks.flatMap((block) => blockItems(messages, lineOf, block))
  if (!items.length) return `${id}+${n}|(only tool calls: zoom a reply with tools=true for them)`
  const lines = items.map((line) => lineText(line))
  // A summary in the result (not the messages' own words): say how to reach them, as agents tend to stop at a summary.
  return items.some((line) => line.text !== wordForWord(messages, line)) ? [...lines, ZOOM_SUMMARY_NOTE].join('\n') : lines.join('\n')
}

// Under a zoom result that holds a summary line.
export const ZOOM_SUMMARY_NOTE =
  '(Summary lines are leads, not answers: they leave out or reword exact paths, numbers, names, wording and ' +
  "reasons. Search for one, or zoom(id, 1), for a message's own words.)"

// A block's messages word for word, as one line: what its line is when nothing in it was summarized.
const wordForWord = (messages: MemoryMessage[], { id, n }: Block) =>
  messages
    .slice(id, id + n)
    .filter((m) => isConversation(m.kind))
    .map((m) => oneLine(`${m.kind}: ${m.text}`))
    .join(' ')

// What zoom(id, 1, tools) adds after the message: its turn's tool calls and output, each cut at TOOL_ENTRY_MAX_CHARS.
function toolsText(messages: MemoryMessage[], id: number) {
  const tools = toolsOf(messages, id)
  if (!tools.length) {
    const owner = isConversation(messages[id]!.kind) ? undefined : ownerOf(messages, id)
    const next = !isReply(messages[id]!.kind) && messages.slice(id + 1).find((m) => isReply(m.kind))
    const where =
      owner !== undefined && owner !== id
        ? ` This is one; its turn's are under reply ${owner}: zoom(${owner}, 1, tools=true).`
        : next
          ? ` Its turn's are under reply ${next.id}: zoom(${next.id}, 1, tools=true).`
          : ''
    return `\n\n--- No tool calls of its own.${where} ---`
  }
  const calls = tools.filter((tool) => tool.kind === 'tool').length
  const entries = tools.map(({ id: toolId, kind, text }) => {
    const body =
      text.length > TOOL_ENTRY_MAX_CHARS
        ? `${text.slice(0, TOOL_ENTRY_MAX_CHARS)}… cut at ${TOOL_ENTRY_MAX_CHARS} of ${text.length} chars; zoom(${toolId}) for all`
        : text
    return `${toolId}|${kind}: ${body}`
  })
  const head = `--- Its turn's tool calls: ${calls} call${calls === 1 ? '' : 's'}, ids ${tools[0]!.id}–${tools.at(-1)!.id} ---`
  return `\n\n${head}\n${entries.join('\n')}`
}

export const dateOf = (messages: MemoryMessage[], id: number) => checkId(messages, id).at

// The blocks ready to summarize: no line yet, and both halves have one (or a single message). from: blocks that end at
// or before it are left out (openPendingScan knows they all have lines), with lineOf knowing those blocks' lines.
export function pendingOf(messages: MemoryMessage[], summaries: Summaries, from = 0, lineOf = lineReader(messages, summaries)): Block[] {
  const pending: Block[] = []
  for (let n = 1; n <= messages.length; n *= 2) {
    for (let id = Math.floor(from / n) * n; id + n <= messages.length; id += n) {
      if (lineOf(id, n) !== undefined) continue
      if (n === 1 || (lineOf(id, n / 2) !== undefined && lineOf(id + n / 2, n / 2) !== undefined)) {
        pending.push({ id, n })
      }
    }
  }
  return pending.sort((a, b) => b.id + b.n - (a.id + a.n) || a.n - b.n)
}

// The aligned blocks that make up messages 0 to upTo - 1, biggest (oldest) first: one per bit of upTo.
function blocksBefore(upTo: number): Block[] {
  const blocks: Block[] = []
  for (let n = floorPow2(Math.max(1, upTo)), id = 0; n >= 1 && id < upTo; n /= 2) {
    if (upTo & n) {
      blocks.push({ id, n })
      id += n
    }
  }
  return blocks
}

// pendingOf for a chat that grows, without reading the whole chat each time. The messages before a point whose blocks
// all have lines (settled: every block inside them has a line, so none is pending) are kept with the lines of the few
// blocks that make them up (blocksBefore); the next scan starts there and reads those lines from the cache. A block's
// line depends only on its own messages and the summaries inside it, so the cache holds while the message it ends on is
// the same one (its time) and no summary inside it was added or dropped (Summaries.changedSince); otherwise, or for
// other Summaries, it scans the whole chat again. The result is always pendingOf's.
export function openPendingScan() {
  type Settled = { summaries: Summaries; version: number; upTo: number; at?: string; lines: Map<string, string> }
  const settled = new Map<string, Settled>()
  return {
    pending(chatId: string, messages: MemoryMessage[], summaries: Summaries): Block[] {
      let known = settled.get(chatId)
      const holds =
        known &&
        known.summaries === summaries &&
        known.upTo <= messages.length &&
        (known.upTo === 0 || messages[known.upTo - 1]!.at === known.at) &&
        summaries.changedSince(known.version) > known.upTo
      if (!holds) known = undefined
      const version = summaries.version()
      const lineOf = lineReader(messages, summaries, known?.lines)
      const pending = pendingOf(messages, summaries, known?.upTo ?? 0, lineOf)
      // Settled up to just before the earliest end of a pending block: every block before it has a line.
      let upTo = messages.length
      for (const { id, n } of pending) upTo = Math.min(upTo, id + n - 1)
      const lines = new Map<string, string>()
      for (const { id, n } of blocksBefore(upTo)) lines.set(keyOf(id, n), lineOf(id, n)!)
      settled.set(chatId, { summaries, version, upTo, at: messages[upTo - 1]?.at, lines })
      return pending
    },
    forget(chatId: string) {
      settled.delete(chatId)
    },
  }
}

function itemInput(messages: MemoryMessage[], lineOf: LineOf, { id, n }: Block) {
  const key = keyOf(id, n)
  if (n > 1) {
    const half = n / 2
    const halves = `${id}+${half}|${lineOf(id, half)}\n${id + half}+${half}|${lineOf(id + half, half)}`
    return `<item key="${key}" max_chars="${lineMaxChars(n)}">\n${halves}\n</item>`
  }
  const { kind, text } = messages[id]!
  const headChars = Math.floor((LEAF_INPUT_MAX_CHARS * 2) / 3)
  const body =
    text.length > LEAF_INPUT_MAX_CHARS
      ? `${text.slice(0, headChars)}\n… [${text.length - LEAF_INPUT_MAX_CHARS} chars cut] …\n` +
        text.slice(text.length - (LEAF_INPUT_MAX_CHARS - headChars))
      : text
  // The conversation message before it: tool calls between are no context for a summary of the conversation.
  let before = id - 1
  while (before >= 0 && !isConversation(messages[before]!.kind)) before--
  const previous = messages[before]
  const context = previous
    ? `(previous: ${previous.kind}: ${oneLine(previous.text).slice(0, PREVIOUS_PREVIEW_CHARS)})\n`
    : ''
  return `<item key="${key}" kind="${kind}" max_chars="${lineMaxChars(1)}">\n${context}${escapeTag(body, 'item')}\n</item>`
}

// The summaries in a reply, by key. A reply with stray quotes in a text (common in chats about code) is repaired; one
// that still won't parse is read entry by entry, for the keys that were sent. Undefined when nothing can be read.
export function parseReply(reply: string, keys: readonly string[] = []) {
  const clean = (text: string) => oneLine(text.replace(/\b\d+\+\d+\|/g, ''))
  const lines = new Map<string, string>()
  const { summaries } = parseLooseJson(reply) ?? {}
  if (Array.isArray(summaries)) {
    for (const entry of summaries) {
      const { key, text } = (entry ?? {}) as { key?: unknown; text?: unknown }
      const line = typeof text === 'string' ? clean(text) : ''
      if (typeof key === 'string' && line && (!keys.length || keys.includes(key))) lines.set(key, line)
    }
    return lines
  }
  for (const [key, text] of scanSummaries(reply, keys)) {
    const line = clean(text)
    if (line) lines.set(key, line)
  }
  return lines.size ? lines : undefined
}

type CompactorChat = { messages: MemoryMessage[]; summaries: Summaries }

export function openCompactor(options: {
  chat(chatId: string): CompactorChat | undefined
  complete(request: CompletionRequest): Promise<string>
  // The summarizer's instructions as the user left them (the prompt "summarizer-tree"), else COMPACTOR_INSTRUCTIONS.
  system?(): string
  onFailure?(reason: string): void
  // Resolves once Kothar is back online (host.whenOnline): calls made offline wait for it, with no warning.
  whenOnline?(): Promise<void>
  // How many calls run at once (the setting "Summaries at once"); 1 when absent. A chat with more ready items than
  // one batch takes more than one of them, once every other chat with work has one.
  limit?(): number
  debounceMs?: number
  retryBaseMs?: number
  retryMaxMs?: number
  minChars?: number
  now?(): number
  timers?: Timers
}) {
  const minChars = options.minChars ?? COMPACT_MIN_CHARS
  // A chat's batch size, when below BATCH_MAX_ITEMS. A failed call halves it, down to one item; each success grows it
  // back by a quarter (at least one), so a chat whose batches are too big doesn't jump straight back to failing.
  const batchMaxItems = new Map<string, number>()
  // Chats whose last call failed: they take one call at a time until one works.
  const failingChats = new Set<string>()
  // mark: how many calls had succeeded at the item's first failed try, then at its last try alone. timeouts: how many
  // times it ran out its time awake, sent alone.
  const items = new Map<string, { tries: number; mark: number; alone: boolean; timeouts?: number }>()
  let successes = 0
  // Each chat's items in a call that hasn't committed yet, so its next call takes the items after them. A ready item
  // never waits on another ready one (pendingOf lists a block only once both its halves are written), so calls on
  // disjoint items can run at once; their commits each add to the same Summaries, one after the other.
  const inFlight = new Map<string, Set<string>>()
  // Each chat's pending blocks, scanned only past what's already summarized; and its conversation's size so far, the
  // count kept up to the last message read (its time, to tell a chat that changed under it, which is counted again).
  const scan = openPendingScan()
  const sizes = new Map<string, { upTo: number; at?: string; chars: number }>()
  const charsOf = (chatId: string, messages: readonly MemoryMessage[]) => {
    let size = sizes.get(chatId)
    if (!size || size.upTo > messages.length || (size.upTo > 0 && messages[size.upTo - 1]!.at !== size.at)) size = { upTo: 0, chars: 0 }
    let chars = size.chars
    for (let id = size.upTo; id < messages.length; id++) if (isConversation(messages[id]!.kind)) chars += messages[id]!.text.length
    sizes.set(chatId, { upTo: messages.length, at: messages.at(-1)?.at, chars })
    return chars
  }

  const queue = openJobQueue({
    onFailure: options.onFailure,
    whenOnline: options.whenOnline,
    limit: options.limit,
    perChat: options.limit,
    debounceMs: options.debounceMs ?? COMPACT_DEBOUNCE_MS,
    retryBaseMs: options.retryBaseMs ?? RETRY_BASE_MS,
    retryMaxMs: options.retryMaxMs ?? RETRY_MAX_MS,
    now: options.now,
    timers: options.timers,
    find(chatId) {
      const chat = options.chat(chatId)
      // Only the conversation is ever summarized or sent, so only it counts toward the size that starts summaries.
      const chars = chat ? charsOf(chatId, chat.messages) : 0
      const pending = chat && chars > minChars ? scan.pending(chatId, chat.messages, chat.summaries) : []
      const failedAlone = (block: Block) => items.get(`${chatId}:${keyOf(block.id, block.n)}`)?.alone === true
      const sent = inFlight.get(chatId)
      // A chat whose calls are failing takes one at a time, while its batches shrink. A batch split for running out of
      // time isn't a failure: both halves go at once.
      if (sent?.size && failingChats.has(chatId)) return undefined
      const ready = pending.filter((b) => !sent?.has(keyOf(b.id, b.n)))
      if (!chat || !ready.length) return undefined
      return { ...chat, pending: [...ready.filter((b) => !failedAlone(b)), ...ready.filter(failedAlone)] }
    },
    async work(chatId, { messages, summaries, pending }) {
      const lineOf = lineReader(messages, summaries)
      const batch: (Block & { input: string })[] = []
      let promptChars = 0
      for (const block of pending.slice(0, batchMaxItems.get(chatId) ?? BATCH_MAX_ITEMS)) {
        const input = itemInput(messages, lineOf, block)
        if (batch.length && promptChars + 2 + input.length > BATCH_MAX_INPUT_CHARS) break
        promptChars += (batch.length ? 2 : 0) + input.length
        batch.push({ ...block, input })
      }
      const sent = inFlight.get(chatId) ?? new Set<string>()
      inFlight.set(chatId, sent)
      for (const { id, n } of batch) sent.add(keyOf(id, n))
      let lines: Map<string, string> | undefined
      let reason = ''
      let slept = false
      let offline = false
      let timedOut = false
      try {
        const prompt = batch.map((item) => item.input).join('\n\n')
        const reply = await options.complete({
          system: options.system?.() ?? COMPACTOR_INSTRUCTIONS,
          // No schema: asked for one, Claude Code answers in two turns (the reply, then the schema's tool call), which
          // doubles the time; the instructions ask for JSON, and parseReply takes it from plain text.
          prompt,
          timeoutMs: COMPLETE_TIMEOUT_MS,
          chatId,
        })
        lines = parseReply(
          reply,
          batch.map(({ id, n }) => keyOf(id, n)),
        )
        if (!lines) reason = `the reply wasn't JSON (${clip(oneLine(reply), 200) || 'empty'})`
      } catch (error) {
        reason = error instanceof Error ? error.message : String(error)
        slept = sleptThrough(error)
        offline = offlineFor(error)
        timedOut = timedOutAwake(error)
      }

      return (): JobOutcome => {
        for (const { id, n } of batch) sent.delete(keyOf(id, n))
        if (!sent.size) inFlight.delete(chatId)
        // The computer slept through the call: nothing failed, so it runs again as it was, at once.
        if (slept) return 'again'
        // Offline: nothing failed, and the batch isn't split; it runs as it was once Kothar is back online.
        if (offline) return 'offline'
        // Too big to finish in time: split it, and send both halves now.
        if (timedOut && batch.length > 1) {
          batchMaxItems.set(chatId, Math.floor(batch.length / 2))
          return 'again'
        }
        if (lines) successes++
        const written: Summary[] = []
        for (const { id, n } of batch) {
          const itemKey = `${chatId}:${keyOf(id, n)}`
          const at = messages[id + n - 1]!.at
          const line = lines?.get(keyOf(id, n))
          if (line !== undefined) {
            items.delete(itemKey)
            const kind = n === 1 ? messages[id]!.kind : undefined
            const tagged = kind && !line.startsWith(`${kind}:`) ? `${kind}: ${line}` : line
            written.push({ id, n, text: clip(tagged, lineMaxChars(n) * SUMMARY_CLIP_FACTOR), at })
            continue
          }
          // A failed call counts against one item only when it was sent alone and the engine has worked since its
          // last try, so an outage never turns items into fallbacks.
          const item = items.get(itemKey)
          const alone = lines === undefined && batch.length === 1
          const counts = lines !== undefined || (alone && item !== undefined && successes > item.mark)
          const tries = (item?.tries ?? 0) + (counts ? 1 : 0)
          if (tries < ITEM_MAX_ATTEMPTS) {
            const mark = alone || !item ? successes : item.mark
            items.set(itemKey, { ...item, tries, mark, alone: alone || item?.alone === true })
            continue
          }
          items.delete(itemKey)
          written.push({ id, n, text: fallbackLine(messages, lineOf, { id, n }), at })
        }
        try {
          summaries.add(written)
        } catch {
          return 'drop'
        }
        if (lines && written.length) {
          failingChats.delete(chatId)
          const size = batchMaxItems.get(chatId)
          if (size !== undefined) {
            const grown = size + Math.max(1, Math.ceil(size / 4))
            if (grown >= BATCH_MAX_ITEMS) batchMaxItems.delete(chatId)
            else batchMaxItems.set(chatId, grown)
          }
          return 'done'
        }
        failingChats.add(chatId)
        batchMaxItems.set(chatId, Math.max(1, Math.floor(batch.length / 2)))
        // One item alone that ran out its time awake: retried quietly once, reported if it does it again.
        if (timedOut) {
          const itemKey = `${chatId}:${keyOf(batch[0]!.id, batch[0]!.n)}`
          const item = items.get(itemKey)
          const timeouts = (item?.timeouts ?? 0) + 1
          if (item) items.set(itemKey, { ...item, timeouts })
          return { failed: reason, quiet: timeouts < ITEM_TIMEOUTS_REPORTED }
        }
        return { failed: reason || 'the model left every item out' }
      }
    },
  })
  return {
    ...queue,
    // A removed chat's caches go with it.
    forget(chatId: string) {
      scan.forget(chatId)
      sizes.delete(chatId)
      queue.forget(chatId)
    },
  }
}
