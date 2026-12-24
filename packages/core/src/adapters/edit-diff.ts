// An edit's diff (EditDiff) from what an engine reported: its old and new text, a unified patch, or hunks it already
// numbered. Each adapter reads its own engine's shape and passes the parts here; Kothar never reads the file or runs git.
import type { DiffHunk, EditDiff } from '@kothar/extension-api'

// Unchanged lines kept on each side of a change.
const CONTEXT = 3
// The most lines an event carries for one file, and the longest line: past these an edit is cut (omitted counts it), so
// a huge Write or a minified file never bloats the log or the window. The step shows far fewer either way.
export const DIFF_MAX_LINES = 1000
const MAX_LINE_CHARS = 1000
// Past this many cells, comparing old and new line by line costs more than a tidy diff is worth: the middle is shown as
// all removed, then all added.
const MAX_CELLS = 1_000_000

const linesOf = (text: string | undefined) => (text ? text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n') : [])

type Op = { sign: ' ' | '-' | '+'; text: string; old: number; now: number }

// The lines of before and after as kept, removed and added, each with its line number before and after (0-based).
function compare(a: string[], b: string[]): Op[] {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const ops: Op[] = []
  // Of the unchanged lines before and after the middle, only the CONTEXT next to it can show in a hunk.
  for (let i = Math.max(0, start - CONTEXT); i < start; i++) ops.push({ sign: ' ', text: a[i]!, old: i, now: i })
  const midA = a.slice(start, endA)
  const midB = b.slice(start, endB)
  if (midA.length * midB.length > MAX_CELLS) {
    midA.forEach((text, i) => ops.push({ sign: '-', text, old: start + i, now: start }))
    midB.forEach((text, j) => ops.push({ sign: '+', text, old: endA, now: start + j }))
  } else {
    // Longest common run of lines, from the end, so the walk below goes forward.
    const n = midA.length
    const m = midB.length
    const shared = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) shared[i]![j] = midA[i] === midB[j] ? shared[i + 1]![j + 1]! + 1 : Math.max(shared[i + 1]![j]!, shared[i]![j + 1]!)
    }
    let i = 0
    let j = 0
    while (i < n || j < m) {
      if (i < n && j < m && midA[i] === midB[j]) {
        ops.push({ sign: ' ', text: midA[i]!, old: start + i, now: start + j })
        i++
        j++
      } else if (i < n && (j === m || shared[i + 1]![j]! >= shared[i]![j + 1]!)) {
        ops.push({ sign: '-', text: midA[i]!, old: start + i, now: start + j })
        i++
      } else {
        ops.push({ sign: '+', text: midB[j]!, old: start + i, now: start + j })
        j++
      }
    }
  }
  const tail = Math.min(a.length - endA, CONTEXT)
  for (let k = 0; k < tail; k++) ops.push({ sign: ' ', text: a[endA + k]!, old: endA + k, now: endB + k })
  return ops
}

const counted = (hunks: DiffHunk[]) => {
  let added = 0
  let removed = 0
  for (const hunk of hunks) for (const line of hunk.lines) {
    if (line[0] === '+') added++
    else if (line[0] === '-') removed++
  }
  return { added, removed }
}

// The hunks cut to DIFF_MAX_LINES lines and each line to MAX_LINE_CHARS; omitted counts the lines left out.
function capped(path: string, hunks: DiffHunk[], change?: EditDiff['change'], counts = counted(hunks)): EditDiff {
  const { added, removed } = counts
  const kept: DiffHunk[] = []
  let left = DIFF_MAX_LINES
  let omitted = 0
  for (const hunk of hunks) {
    const lines = hunk.lines.slice(0, Math.max(0, left)).map((line) => (line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line))
    omitted += hunk.lines.length - lines.length
    left -= lines.length
    if (lines.length) kept.push({ ...hunk, lines })
  }
  return { path, ...(change && { change }), hunks: kept, added, removed, ...(omitted > 0 && { omitted }) }
}

/**
 * The diff from a file's (or a part's) text before to after. numbered: the texts are the whole file, so lines get their
 * numbers; an edit's old and new strings are only a part, so theirs aren't known. A missing before is a new file.
 */
export function diffOfTexts(
  path: string,
  before: string | undefined,
  after: string | undefined,
  options: { numbered?: boolean; change?: EditDiff['change'] } = {},
): EditDiff {
  return cappedOps(path, compare(linesOf(before), linesOf(after)), options.numbered ?? false, options.change)
}

// hunksOf then capped, without making the lines capped would cut: a huge new file builds its first DIFF_MAX_LINES lines,
// not all of them.
function cappedOps(path: string, ops: Op[], numbered: boolean, change?: EditDiff['change']): EditDiff {
  let added = 0
  let removed = 0
  const changedAt: number[] = []
  for (let i = 0; i < ops.length; i++) {
    const sign = ops[i]!.sign
    if (sign === ' ') continue
    changedAt.push(i)
    if (sign === '+') added++
    else removed++
  }
  const kept: DiffHunk[] = []
  let left = DIFF_MAX_LINES
  let omitted = 0
  let k = 0
  while (k < changedAt.length) {
    const from = Math.max(0, changedAt[k]! - CONTEXT)
    let to = changedAt[k]!
    while (k + 1 < changedAt.length && changedAt[k + 1]! - to <= 2 * CONTEXT + 1) to = changedAt[++k]!
    k++
    const end = Math.min(ops.length, to + CONTEXT + 1)
    const take = Math.min(end - from, Math.max(0, left))
    omitted += end - from - take
    left -= take
    if (!take) continue
    const lines: string[] = []
    for (let i = from; i < from + take; i++) {
      const line = ops[i]!.sign + ops[i]!.text
      lines.push(line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line)
    }
    const first = ops[from]!
    kept.push({ ...(numbered && { oldStart: first.old + 1, newStart: first.now + 1 }), lines })
  }
  return { path, ...(change && { change }), hunks: kept, added, removed, ...(omitted > 0 && { omitted }) }
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

/** The diff in a unified patch's hunks (git's or diff -u's); headers are skipped. Undefined when it has no hunk. */
export function diffOfPatch(path: string, patch: string, change?: EditDiff['change']): EditDiff | undefined {
  const hunks: DiffHunk[] = []
  let hunk: DiffHunk | undefined
  const lines = patch.replace(/\r\n/g, '\n').split('\n')
  while (lines.length && lines.at(-1) === '') lines.pop()
  for (const line of lines) {
    const head = line.match(HUNK)
    if (head) {
      hunk = { oldStart: Number(head[1]), newStart: Number(head[2]), lines: [] }
      hunks.push(hunk)
      continue
    }
    if (!hunk) continue
    if (line.startsWith('diff --git')) hunk = undefined
    else if (line[0] === '+' || line[0] === '-' || line[0] === ' ') hunk.lines.push(line)
    // An empty line in a hunk is a kept blank line whose space was trimmed.
    else if (line === '') hunk.lines.push(' ')
  }
  return hunks.length ? capped(path, hunks, change) : undefined
}

/** A diff from hunks the engine numbered itself, such as Claude Code's structuredPatch. */
export function diffOfHunks(path: string, hunks: DiffHunk[], change?: EditDiff['change']): EditDiff {
  return capped(path, hunks, change)
}

/** One file's diffs as one: several edits to the same file in one call (MultiEdit). */
export function joinDiffs(path: string, diffs: EditDiff[]): EditDiff {
  const counts = { added: diffs.reduce((n, d) => n + d.added, 0), removed: diffs.reduce((n, d) => n + d.removed, 0) }
  const joined = capped(path, diffs.flatMap((d) => d.hunks), diffs.find((d) => d.change)?.change, counts)
  const omitted = (joined.omitted ?? 0) + diffs.reduce((n, d) => n + (d.omitted ?? 0), 0)
  return { ...joined, ...(omitted > 0 && { omitted }) }
}

/** The diffs that show a change (an edit whose old and new text are the same has none), or undefined for none. */
export function changed(diffs: (EditDiff | undefined)[]): EditDiff[] | undefined {
  const kept = diffs.filter((d): d is EditDiff => !!d?.hunks.length)
  return kept.length ? kept : undefined
}
