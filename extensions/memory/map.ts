import type { MemoryMessage } from '@kothar/extension-api'
import { rollingParts, rollingSummaryText, type Rolling } from './rolling.ts'
import { fallbackLine, fullMessage, itemText, lineReader, oneLine, viewItems, type Summaries } from './tree.ts'

// The data the Memory panel draws (panel.ts): what the next session sees of a chat, as ranges of its log, and the
// summary tree as an outline the user opens one node at a time. Read-only: nothing here writes or asks for summaries.
// It reuses the view's own code (viewItems, rollingParts), so the map always matches what's sent.
//
// Sessions with the Kothar MCP server (zoom) get a slightly different view from those without (long messages cut,
// "zoom it" notes); the map assumes zoom, as every built-in engine has it.

export const ZOOMABLE = true
// A rough count for people, not a tokenizer's: about four characters a token for English and code.
export const approxTokens = (chars: number) => Math.round(chars / 4)

// How a range of the log reaches the session:
// - full: each message whole
// - summary: as summaries written by the model (tree lines, or the rolling summary)
// - pending: as a clipped stand-in, because its summary isn't written yet (the tree's "not summarized yet")
// - lines: one short line per message (the tree's short messages and joined pairs; rolling's messages since the summary)
// - left out: in no part of the view (rolling: older than the lines, newer than the summary)
export type PartKind = 'full' | 'summary' | 'pending' | 'lines' | 'left out'

// One run of the log: messages from to `to` - 1, how many characters they hold, and how many the view spends on them.
export type MapPart = { kind: PartKind; from: number; to: number; chars: number; sent: number }

export type MemoryMap = {
  mode: 'tree' | 'rolling'
  messages: number
  chars: number
  sent: number
  parts: MapPart[]
  // Nothing in the view is a summary, a stand-in or cut: the chat goes in whole. (The tree's lines here are short
  // messages in their own words.)
  whole: boolean
}

const charsOf = (messages: readonly MemoryMessage[], from: number, to: number) => {
  let sum = 0
  for (let id = from; id < to; id++) sum += messages[id]!.text.length
  return sum
}

// Adds a run to parts, joining it to the last one when they're the same kind and touch.
const push = (parts: MapPart[], part: MapPart) => {
  const last = parts.at(-1)
  if (last && last.kind === part.kind && last.to === part.from) {
    last.to = part.to
    last.chars += part.chars
    last.sent += part.sent
  } else parts.push({ ...part })
}

const mapOf = (mode: MemoryMap['mode'], messages: readonly MemoryMessage[], parts: MapPart[]): MemoryMap => ({
  mode,
  messages: messages.length,
  chars: parts.reduce((sum, part) => sum + part.chars, 0),
  sent: parts.reduce((sum, part) => sum + part.sent, 0),
  parts,
  whole: parts.every((part) => part.kind === 'full' || (mode === 'tree' && part.kind === 'lines')),
})

// A view line that wasn't written by the model: a short message's own words, or two short halves joined.
const isOwnWords = (summaries: Summaries, messages: readonly MemoryMessage[], id: number, n: number) =>
  summaries.get(id, n)?.at !== messages[id + n - 1]!.at

export function treeMap(messages: MemoryMessage[], summaries: Summaries): MemoryMap {
  const parts: MapPart[] = []
  for (const item of viewItems(messages, summaries, { zoom: ZOOMABLE })) {
    const kind: PartKind = item.full
      ? 'full'
      : item.pending
        ? 'pending'
        : isOwnWords(summaries, messages, item.id, item.n)
          ? 'lines'
          : 'summary'
    const to = item.id + item.n
    push(parts, { kind, from: item.id, to, chars: charsOf(messages, item.id, to), sent: itemText(item, ZOOMABLE).length + 1 })
  }
  return mapOf('tree', messages, parts)
}

export function rollingMap(messages: MemoryMessage[], rolling: Rolling | undefined): MemoryMap {
  if (!messages.length) return mapOf('rolling', messages, [])
  const { summary, from, omitted, start, gap } = rollingParts(messages, rolling, ZOOMABLE)
  const parts: MapPart[] = []
  if (summary) push(parts, { kind: 'summary', from: 0, to: from, chars: charsOf(messages, 0, from), sent: rollingSummaryText(summary).length })
  if (omitted > from) push(parts, { kind: 'left out', from, to: omitted, chars: charsOf(messages, from, omitted), sent: 0 })
  if (start > omitted) {
    const sent = gap.reduce((sum, line) => sum + line.length + 1, 0)
    push(parts, { kind: 'lines', from: omitted, to: start, chars: charsOf(messages, omitted, start), sent })
  }
  const tail = messages.slice(start).reduce((sum, message) => sum + fullMessage(message, ZOOMABLE).length + 2, 0)
  push(parts, { kind: 'full', from: start, to: messages.length, chars: charsOf(messages, start, messages.length), sent: tail })
  return mapOf('rolling', messages, parts)
}

// The summary tree as an outline. A node is a block of the log (id, n): a power of two n, id a multiple of n. The
// outline's top rows are what the session sees (viewItems); opening a node shows its two halves, down to messages.
export type NodeState = 'full' | 'summary' | 'pending' | 'own words'
export type OutlineRow = { key: string; id: number; n: number; depth: number; state: NodeState; text: string; open: boolean }

export const keyOf = (id: number, n: number) => `${id}+${n}`
export const parseKey = (key: string) => {
  const match = /^(\d+)\+(\d+)$/.exec(key)
  return match ? { id: Number(match[1]), n: Number(match[2]) } : undefined
}
// A block that exists in a log of `count` messages.
export const isNode = (count: number, id: number, n: number) =>
  Number.isInteger(id) && Number.isInteger(n) && n >= 1 && (n & (n - 1)) === 0 && id % n === 0 && id >= 0 && id + n <= count

export function nodeOf(messages: MemoryMessage[], summaries: Summaries, id: number, n: number, read = lineReader(messages, summaries)) {
  const line = read(id, n)
  const state: NodeState =
    line === undefined ? 'pending' : isOwnWords(summaries, messages, id, n) ? 'own words' : 'summary'
  return { state, text: line ?? fallbackLine(messages, read, { id, n }) }
}

// The rows shown: each top row, then, under each open node, its halves (depth + 1), recursively. Only open nodes are
// walked, so a chat of any length costs the top rows plus what the user opened.
export function treeOutline(messages: MemoryMessage[], summaries: Summaries, open: ReadonlySet<string>): OutlineRow[] {
  const read = lineReader(messages, summaries)
  const rows: OutlineRow[] = []
  const walk = (id: number, n: number, depth: number) => {
    const key = keyOf(id, n)
    const isOpen = n > 1 && open.has(key)
    rows.push({ key, id, n, depth, ...nodeOf(messages, summaries, id, n, read), open: isOpen })
    if (isOpen) {
      walk(id, n / 2, depth + 1)
      walk(id + n / 2, n / 2, depth + 1)
    }
  }
  for (const item of viewItems(messages, summaries, { zoom: ZOOMABLE })) {
    if (item.full) {
      const message = messages[item.id]!
      rows.push({ key: keyOf(item.id, 1), id: item.id, n: 1, depth: 0, state: 'full', text: oneLine(`${message.kind}: ${message.text}`), open: false })
    } else walk(item.id, item.n, 0)
  }
  return rows
}

// How many blocks of the tree still wait for their summary (compaction), and how many there are in all.
export function pendingCount(messages: MemoryMessage[], summaries: Summaries) {
  const read = lineReader(messages, summaries)
  let pending = 0
  let total = 0
  for (let n = 1; n <= messages.length; n *= 2) {
    for (let id = 0; id + n <= messages.length; id += n) {
      total++
      if (read(id, n) === undefined) pending++
    }
  }
  return { pending, total }
}
