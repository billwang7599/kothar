import type { MapPart, MemoryMap, PartKind } from './map.ts'

// Exploring a chat's history in the Memory popup (panel.ts), cheaply at every size. The first look is an estimate: a
// bar of a few bands drawn from the map's totals, never one mark per summary. Zooming into a stretch of the log splits
// it into at most MAX_CHILDREN groups along the summary tree's own blocks, so only those few groups are read; a stretch
// of MESSAGES_AT messages or fewer lists its messages instead, MESSAGE_PAGE at a time.

export type Range = { from: number; to: number }

export const MAX_CHILDREN = 16
export const MESSAGES_AT = 64
export const MESSAGE_PAGE = 20

// Oldest first, as the log runs left to right: summaries, then what waits for one, then one line each, then in full.
export const KIND_ORDER: PartKind[] = ['summary', 'pending', 'left out', 'lines', 'full']

// The estimate: one band per kind, as wide as its share of the messages, in KIND_ORDER. The real runs interleave a
// little (a short message's own line between two summaries); the bands don't, which is the point: a few numbers, drawn
// at once at any size.
export type Band = { kind: PartKind; count: number }
export function bandsOf(map: Pick<MemoryMap, 'parts'>): Band[] {
  const counts = new Map<PartKind, number>()
  for (const part of map.parts) counts.set(part.kind, (counts.get(part.kind) ?? 0) + part.to - part.from)
  return KIND_ORDER.flatMap((kind) => (counts.get(kind) ? [{ kind, count: counts.get(kind)! }] : []))
}

// Where each kind starts and ends in the log (its first message to past its last), for opening the popup on it.
export function spanOf(parts: readonly MapPart[], kind: PartKind): Range | undefined {
  const own = parts.filter((part) => part.kind === kind)
  return own.length ? { from: own[0]!.from, to: own.at(-1)!.to } : undefined
}

// The groups a stretch splits into: the tree's aligned blocks of the smallest size that makes MAX_CHILDREN or fewer
// (one more when the stretch doesn't start on a block's edge), cut to the stretch. block: set when the group is a whole
// block of the tree (it has a summary of its own); a group cut at an edge of the stretch, or at the chat's end, isn't.
export type Group = Range & { block?: { id: number; n: number } }
export function groupsOf({ from, to }: Range, count: number): Group[] {
  const size = to - from
  if (size <= 0) return []
  let n = 1
  while (Math.ceil(size / n) > MAX_CHILDREN) n *= 2
  const groups: Group[] = []
  for (let start = from - (from % n); start < to; start += n) {
    const a = Math.max(from, start)
    const b = Math.min(to, start + n)
    const whole = a === start && b === start + n && b <= count
    groups.push({ from: a, to: b, ...(whole && { block: { id: start, n } }) })
  }
  return groups
}

// Whether a stretch is short enough to list its messages instead of groups.
export const listsMessages = ({ from, to }: Range) => to - from <= MESSAGES_AT

// How most of a stretch reaches the next session: the kind covering the most of its messages (ties go to the
// sharper one, later in KIND_ORDER). parts are the map's, oldest first and touching.
export function kindOf(parts: readonly MapPart[], { from, to }: Range): PartKind | undefined {
  const counts = new Map<PartKind, number>()
  // Parts are sorted, so a binary search finds the first one reaching past `from`.
  let lo = 0
  let hi = parts.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (parts[mid]!.to <= from) lo = mid + 1
    else hi = mid
  }
  for (let i = lo; i < parts.length && parts[i]!.from < to; i++) {
    const part = parts[i]!
    const overlap = Math.min(to, part.to) - Math.max(from, part.from)
    if (overlap > 0) counts.set(part.kind, (counts.get(part.kind) ?? 0) + overlap)
  }
  let best: PartKind | undefined
  for (const kind of KIND_ORDER) if ((counts.get(kind) ?? 0) >= (best ? counts.get(best)! : 1)) best = kind
  return best
}

// A stretch as "from-to", the popup's action value, and back. Only a stretch inside the chat parses.
export const rangeKey = ({ from, to }: Range) => `${from}-${to}`
export function parseRange(value: unknown, count: number): Range | undefined {
  const match = typeof value === 'string' ? /^(\d+)-(\d+)$/.exec(value) : null
  if (!match) return undefined
  const from = Number(match[1])
  const to = Number(match[2])
  return from < to && to <= count ? { from, to } : undefined
}
