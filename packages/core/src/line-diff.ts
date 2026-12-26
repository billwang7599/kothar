// A line diff of two texts, for the changes line: how many lines were added and removed, and a unified patch (as git
// writes one) for its diff view. Myers' O(ND) algorithm over lines, after trimming the lines both ends share. A pair too
// far apart to diff quickly (more than MAX_EDITS edits) counts as every old line removed and every new one added.

const MAX_EDITS = 4000
const CONTEXT = 3

type Op = { kind: ' ' | '-' | '+'; text: string }

const linesOf = (text: string) => {
  if (!text) return []
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines
}

// The part of a and b that differs: from start to endA and endB, without the lines both begin and end with.
function trimmed(a: string[], b: string[]) {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  return { start, endA, endB }
}

// Both sides' lines as numbers, the same number for the same line, so the search compares numbers, not text. alone:
// how many of them are on one side only, each of which is an edit whatever the rest turns out to be.
function numbered(a: string[], b: string[]) {
  const ids = new Map<string, number>()
  const idsOf = (lines: string[]) =>
    Int32Array.from(lines, (line) => {
      const known = ids.get(line)
      if (known !== undefined) return known
      ids.set(line, ids.size)
      return ids.size - 1
    })
  const x = idsOf(a)
  const onlyInB = ids.size
  const y = idsOf(b)
  const inB = new Uint8Array(ids.size)
  for (const id of y) inB[id] = 1
  const sharedX = x.filter((id) => inB[id])
  const sharedY = y.filter((id) => id < onlyInB)
  return { x, y, sharedX, sharedY, alone: x.length - sharedX.length + (y.length - sharedY.length) }
}

/**
 * Myers' search: the fewest edits turning a into b, or undefined past max. frontiers, when given, gets what each step
 * started from, to walk back through: for step d, the furthest x on each diagonal from -d-1 to d+1.
 */
function fewestEdits(a: Int32Array, b: Int32Array, max: number, frontiers?: Int32Array[]): number | undefined {
  const n = a.length
  const m = b.length
  const offset = max + 1
  const v = new Int32Array(2 * max + 3)
  for (let d = 0; d <= max; d++) {
    frontiers?.push(v.slice(offset - d - 1, offset + d + 2))
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? v[offset + k + 1]! : v[offset + k - 1]! + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x++
        y++
      }
      v[offset + k] = x
      if (x >= n && y >= m) return d
    }
  }
  return undefined
}

// The edit script turning a into b, as kept, removed and added lines in order.
function script(a: string[], b: string[]): Op[] {
  const { start, endA, endB } = trimmed(a, b)
  const head = a.slice(0, start).map((text): Op => ({ kind: ' ', text }))
  const tail = a.slice(endA).map((text): Op => ({ kind: ' ', text }))
  return [...head, ...middle(a.slice(start, endA), b.slice(start, endB)), ...tail]
}

function middle(a: string[], b: string[]): Op[] {
  const all = (): Op[] => [...a.map((text): Op => ({ kind: '-', text })), ...b.map((text): Op => ({ kind: '+', text }))]
  if (!a.length || !b.length) return all()
  const lines = numbered(a, b)
  if (lines.alone > MAX_EDITS) return all()
  const frontiers: Int32Array[] = []
  const found = fewestEdits(lines.x, lines.y, Math.min(a.length + b.length, MAX_EDITS), frontiers)
  if (found === undefined) return all()
  // Walk back through the saved frontiers.
  const ops: Op[] = []
  let x = a.length
  let y = b.length
  for (let d = found; d > 0; d--) {
    const from = (diagonal: number) => frontiers[d]![diagonal + d + 1]!
    const k = x - y
    const down = k === -d || (k !== d && from(k - 1) < from(k + 1))
    const prevK = down ? k + 1 : k - 1
    const prevX = from(prevK)
    const prevY = prevX - prevK
    while (x > prevX && y > prevY) {
      ops.push({ kind: ' ', text: a[--x]! })
      y--
    }
    if (down) ops.push({ kind: '+', text: b[--y]! })
    else ops.push({ kind: '-', text: a[--x]! })
  }
  while (x > 0 && y > 0) {
    ops.push({ kind: ' ', text: a[--x]! })
    y--
  }
  return ops.reverse()
}

export type LineDiff = { added: number; removed: number }

/** The lines a patch of before → after adds and removes. Counted without making the patch, so it keeps no steps. */
export function countLines(before: string, after: string): LineDiff {
  const a = linesOf(before)
  const b = linesOf(after)
  const { start, endA, endB } = trimmed(a, b)
  const removed = endA - start
  const added = endB - start
  if (!removed || !added || Math.abs(added - removed) > MAX_EDITS) return { added, removed }
  // Lines on one side only are edits already, so only the others are searched.
  const { sharedX, sharedY, alone } = numbered(a.slice(start, endA), b.slice(start, endB))
  if (alone > MAX_EDITS) return { added, removed }
  const shared = Math.min(sharedX.length + sharedY.length, MAX_EDITS - alone)
  const found = fewestEdits(sharedX, sharedY, shared)
  if (found === undefined) return { added, removed }
  // Every edit adds or removes a line, and together they make up the difference in length.
  const edits = found + alone
  return { added: (edits + added - removed) / 2, removed: (edits + removed - added) / 2 }
}

// A unified patch of before → after, named name (a path as the user knows it), with CONTEXT lines around each change.
export function unifiedPatch(name: string, before: string | undefined, after: string | undefined): string {
  const ops = script(linesOf(before ?? ''), linesOf(after ?? ''))
  const header = [
    `diff --git a/${name} b/${name}`,
    ...(before === undefined ? ['new file mode 100644'] : after === undefined ? ['deleted file mode 100644'] : []),
    `--- ${before === undefined ? '/dev/null' : `a/${name}`}`,
    `+++ ${after === undefined ? '/dev/null' : `b/${name}`}`,
  ]
  const changed = ops.flatMap((op, i) => (op.kind === ' ' ? [] : [i]))
  if (!changed.length) return header.join('\n') + '\n'
  // Group changes whose context touches into hunks.
  const hunks: [number, number][] = []
  for (const i of changed) {
    const last = hunks.at(-1)
    if (last && i - last[1] <= 2 * CONTEXT + 1) last[1] = i
    else hunks.push([i, i])
  }
  // Line numbers before each op.
  const oldAt: number[] = []
  const newAt: number[] = []
  let o = 1
  let w = 1
  for (const op of ops) {
    oldAt.push(o)
    newAt.push(w)
    if (op.kind !== '+') o++
    if (op.kind !== '-') w++
  }
  const body = hunks.flatMap(([first, last]) => {
    const from = Math.max(0, first - CONTEXT)
    const to = Math.min(ops.length - 1, last + CONTEXT)
    const slice = ops.slice(from, to + 1)
    const oldCount = slice.filter((op) => op.kind !== '+').length
    const newCount = slice.filter((op) => op.kind !== '-').length
    const oldStart = oldCount ? oldAt[from]! : oldAt[from]! - 1
    const newStart = newCount ? newAt[from]! : newAt[from]! - 1
    return [`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`, ...slice.map((op) => op.kind + op.text)]
  })
  return [...header, ...body].join('\n') + '\n'
}
