import type { ExtensionIcicleCell, ExtensionTone, MemoryMessage } from '@kothar/extension-api'
import { keyOf, nodeOf, parseKey, ZOOMABLE } from './map.ts'
import { lineReader, oneLine, viewItems, type Summaries, type ViewItem } from './tree.ts'

// The summary tree as an icicle chart (panel.ts draws it): the x axis is the chat's messages, each row a level of the
// tree (the largest blocks at the top, single messages at the bottom), and under them the row the next session gets.
// Only what's in the frame is read: the frame is the whole chat or one block of it, and rows go down only while they
// have few enough cells to read, so a chat of any length costs a few dozen nodes.

// The most cells a tree row may have; the rows stop above the first level with more.
export const MAX_CELLS = 24
// The most tree levels drawn under the frame's own.
export const MAX_LEVELS = 6
// How many of the frame's parents are drawn above it.
export const MAX_ANCESTORS = 2
// "Latest" frames the smallest block holding at least this many of the newest messages.
export const LATEST_SPAN = 32

// A block of the tree (id+n, n a power of two, id a multiple of n), which may run past the chat's end.
export type Block = { id: number; n: number }

// What the next session gets of a node:
// - sent: its summary is a line of the next session's view
// - pending: it's a line of the view, but its summary isn't written, so a clipped stand-in goes instead
// - own words: a line of the view in the message's own words (short enough to need no summary)
// - full: a message sent word for word
// - kept: not in the view; its summary is there for an agent to zoom into
// - unwritten: not in the view, and its summary isn't written yet
export type CellState = 'sent' | 'pending' | 'own words' | 'full' | 'kept' | 'unwritten'

export const STATE_TONE: Record<CellState, ExtensionTone | undefined> = {
  sent: 'success',
  pending: 'warning',
  'own words': 'muted',
  full: 'accent',
  kept: undefined,
  unwritten: 'faint',
}

export const STATE_LABEL: Record<CellState, string> = {
  sent: 'Sent as a summary',
  pending: 'Not summarized yet',
  'own words': 'Sent in its own words',
  full: 'Sent in full',
  kept: 'Kept for zoom',
  unwritten: 'Summary not written',
}

export const STATE_HINT: Record<CellState, string> = {
  sent: 'The next session gets this block as one line the summary model wrote.',
  pending: 'The next session gets a clipped stand-in for this block until its summary is written.',
  'own words': 'Short enough to need no summary: the next session gets the message’s own words as one line.',
  full: 'The next session gets these messages word for word.',
  kept: 'Not in the next session as a line of its own, but its summary is kept: an agent can zoom into it.',
  unwritten: 'The summary model hasn’t written this block’s summary yet.',
}

export const isPowerOfTwo = (n: number) => Number.isInteger(n) && n >= 1 && (n & (n - 1)) === 0
const floorPow2 = (x: number) => 2 ** (31 - Math.clz32(x))

// A frame the chart can show: a block of two or more that starts inside the chat.
export const isFrame = (count: number, block: Block | undefined): block is Block =>
  !!block && isPowerOfTwo(block.n) && block.n >= 2 && Number.isInteger(block.id) && block.id >= 0 && block.id % block.n === 0 && block.id < count

export const rangeOf = (count: number, frame: Block | undefined) =>
  frame ? { from: frame.id, to: Math.min(count, frame.id + frame.n) } : { from: 0, to: count }

// The smallest block holding the newest LATEST_SPAN messages; none when that's the whole chat.
export function latestFrame(count: number): Block | undefined {
  const start = Math.max(0, count - LATEST_SPAN)
  let n = 2
  while (Math.floor(start / n) !== Math.floor((count - 1) / n)) n *= 2
  const id = start - (start % n)
  return id === 0 && n >= count ? undefined : { id, n }
}

// The frame one level out from `frame`: its parent, or the whole chat once the parent holds all of it.
export function outerFrame(count: number, frame: Block): Block | undefined {
  const n = frame.n * 2
  const id = frame.id - (frame.id % n)
  return id === 0 && n >= count ? undefined : { id, n }
}

// A run of messages sent in full, as the chart's bottom row groups them: "full:532-600".
export const fullKey = (from: number, to: number) => `full:${from}-${to}`
export const parseFullKey = (key: string) => {
  const match = /^full:(\d+)-(\d+)$/.exec(key)
  return match ? { from: Number(match[1]), to: Number(match[2]) } : undefined
}

// What the next session gets, as the chart's bottom row: each view line, and each run of messages sent in full.
export function sessionRow(messages: MemoryMessage[], items: ViewItem[]) {
  const runs: { key: string; from: number; to: number; item?: ViewItem }[] = []
  for (const item of items) {
    const last = runs.at(-1)
    if (item.full && last && !last.item && last.to === item.id) {
      last.to = item.id + 1
      last.key = fullKey(last.from, last.to)
    } else if (item.full) runs.push({ key: fullKey(item.id, item.id + 1), from: item.id, to: item.id + 1 })
    else runs.push({ key: keyOf(item.id, item.n), from: item.id, to: item.id + item.n, item })
  }
  return runs
}

export type Chart = ReturnType<typeof treeChart>

export function treeChart(messages: MemoryMessage[], summaries: Summaries, frame: Block | undefined) {
  const count = messages.length
  const read = lineReader(messages, summaries)
  const items = viewItems(messages, summaries, { zoom: ZOOMABLE })
  const inView = new Map(items.filter((item) => !item.full).map((item) => [keyOf(item.id, item.n), item]))
  const fullIds = new Set(items.filter((item) => item.full).map((item) => item.id))

  const stateOf = (id: number, n: number): { state: CellState; text: string } => {
    if (n === 1 && fullIds.has(id)) return { state: 'full', text: oneLine(`${messages[id]!.kind}: ${messages[id]!.text}`) }
    const node = nodeOf(messages, summaries, id, n, read)
    const item = inView.get(keyOf(id, n))
    if (item) return { state: item.pending ? 'pending' : node.state === 'own words' ? 'own words' : 'sent', text: node.text }
    return { state: node.state === 'pending' ? 'unwritten' : 'kept', text: node.text }
  }

  const cellOf = (id: number, n: number): ExtensionIcicleCell & { state: CellState } => {
    const { state, text } = stateOf(id, n)
    const tone = STATE_TONE[state]
    return {
      key: keyOf(id, n),
      from: id,
      to: id + n,
      label: n === 1 ? `#${id}` : `#${id}–${id + n - 1}`,
      text: state === 'pending' || state === 'unwritten' ? 'Not summarized yet' : text,
      ...(tone && { tone }),
      state,
    }
  }

  const { from, to } = rangeOf(count, frame)
  const rows: { label: string; cells: (ExtensionIcicleCell & { state?: CellState })[] }[] = []
  if (frame) {
    for (let k = MAX_ANCESTORS; k >= 1; k--) {
      const n = frame.n * 2 ** k
      const id = frame.id - (frame.id % n)
      if (id + n <= count) rows.push({ label: levelLabel(n), cells: [cellOf(id, n)] })
    }
  }
  const top = frame ? frame.n : count ? floorPow2(count) : 1
  let levels = 0
  for (let n = top; n >= 1 && levels < MAX_LEVELS; n /= 2) {
    const first = from + ((n - (from % n)) % n)
    const ids: number[] = []
    for (let id = first; id + n <= Math.min(to, count) && ids.length <= MAX_CELLS; id += n) ids.push(id)
    if (ids.length > MAX_CELLS) break
    if (!ids.length) continue
    rows.push({ label: levelLabel(n), cells: ids.map((id) => cellOf(id, n)) })
    levels++
  }
  const session = sessionRow(messages, items)
    .filter((run) => run.to > from && run.from < to)
    .map((run) => {
      if (!run.item) {
        const size = run.to - run.from
        return {
          key: run.key,
          from: run.from,
          to: run.to,
          label: size === 1 ? `#${run.from}` : `#${run.from}–${run.to - 1}`,
          text: `${size} in full`,
          tone: STATE_TONE.full,
          state: 'full' as const,
        }
      }
      return cellOf(run.item.id, run.item.n)
    })
  rows.push({ label: 'Next session', cells: session })
  return { from, to, rows, items, stateOf }
}

export const levelLabel = (n: number) => (n === 1 ? 'Messages' : `Blocks of ${n}`)

// The keys of the chart's cells that lie inside `key`'s block (its parts), to highlight them.
export function partsOf(chart: Pick<Chart, 'rows'>, key: string | undefined) {
  const node = key ? (parseKey(key) ?? toRange(parseFullKey(key))) : undefined
  if (!node) return []
  const end = node.id + node.n
  const parts = new Set<string>()
  for (const row of chart.rows) {
    for (const cell of row.cells) {
      if (cell.key !== key && cell.from >= node.id && cell.to <= end && cell.to - cell.from < node.n) parts.add(cell.key)
    }
  }
  return [...parts]
}

const toRange = (run: { from: number; to: number } | undefined) => (run ? { id: run.from, n: run.to - run.from } : undefined)

// Whether `key` (a block or a run in full) has a cell in the chart.
export const shows = (chart: Pick<Chart, 'rows'>, key: string) => chart.rows.some((row) => row.cells.some((cell) => cell.key === key))

// A frame that shows `key`: the current one if it does, else the block of the tree whose rows reach it.
export function frameFor(messages: MemoryMessage[], summaries: Summaries, current: Block | undefined, key: string): Block | undefined {
  if (shows(treeChart(messages, summaries, current), key)) return current
  const node = parseKey(key)
  if (!node) return parseFullKey(key) ? latestFrame(messages.length) : current
  const n = Math.max(2, node.n * 8)
  return outerOrSelf(messages.length, { id: node.id - (node.id % n), n })
}

const outerOrSelf = (count: number, block: Block) => (block.id === 0 && block.n >= count ? undefined : block)
