// A line diff of two texts, for the changes line: how many lines were added and removed, and a unified patch (as git
// writes one) for its diff view. Myers' O(ND) algorithm over lines, after trimming the lines both ends share. A pair too
// far apart to diff quickly (more than MAX_EDITS edits) counts as every old line removed and every new one added.

export const MAX_EDITS = 4000
const CONTEXT = 3

type Op = { kind: ' ' | '-' | '+'; text: string }

const linesOf = (text: string) => {
  if (!text) return []
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines
}

// The edit script turning a into b, as kept, removed and added lines in order.
function script(a: string[], b: string[]): Op[] {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const head: Op[] = a.slice(0, start).map((text) => ({ kind: ' ', text }))
  const tail: Op[] = a.slice(endA).map((text) => ({ kind: ' ', text }))
  const x = a.slice(start, endA)
  const y = b.slice(start, endB)
  return [...head, ...middle(x, y), ...tail]
}

function middle(a: string[], b: string[]): Op[] {
  const n = a.length
  const m = b.length
  const all = (): Op[] => [...a.map((text): Op => ({ kind: '-', text })), ...b.map((text): Op => ({ kind: '+', text }))]
  if (!n || !m) return all()
  const max = Math.min(n + m, MAX_EDITS)
  const offset = max + 1
  const v = new Int32Array(2 * max + 3)
  const trace: Int32Array[] = []
  let found = -1
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice())
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? v[offset + k + 1]! : v[offset + k - 1]! + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x++
        y++
      }
      v[offset + k] = x
      if (x >= n && y >= m) {
        found = d
        break
      }
    }
  }
  if (found < 0) return all()
  // Walk back through the saved frontiers.
  const ops: Op[] = []
  let x = n
  let y = m
  for (let d = found; d > 0; d--) {
    const prev = trace[d]!
    const k = x - y
    const down = k === -d || (k !== d && prev[offset + k - 1]! < prev[offset + k + 1]!)
    const prevK = down ? k + 1 : k - 1
    const prevX = prev[offset + prevK]!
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

export function countLines(before: string, after: string): LineDiff {
  const ops = script(linesOf(before), linesOf(after))
  return { added: ops.filter((op) => op.kind === '+').length, removed: ops.filter((op) => op.kind === '-').length }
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
