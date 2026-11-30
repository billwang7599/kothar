export type Span = [from: number, to: number]

// Past this many token pairs, comparing a line pair costs more than its marks are worth.
const MAX_CELLS = 40_000
const TOKEN = /\w+|\s+|[^\w\s]/g

/**
 * Where a removed line and the added line that replaced it differ, as spans of each, by words, runs of spaces and single
 * symbols. Undefined when the two share less than half their text, so a rewritten line isn't covered in marks.
 */
export function changedWords(before: string, after: string): { before: Span[]; after: Span[] } | undefined {
  if (before === after) return { before: [], after: [] }
  const a = before.match(TOKEN) ?? []
  const b = after.match(TOKEN) ?? []
  if (a.length * b.length > MAX_CELLS) return undefined
  const shared = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      shared[i]![j] = a[i] === b[j] ? shared[i + 1]![j + 1]! + a[i]!.length : Math.max(shared[i + 1]![j]!, shared[i]![j + 1]!)
    }
  }
  if (4 * shared[0]![0]! < before.length + after.length) return undefined
  const spans = { before: [] as Span[], after: [] as Span[] }
  const mark = (list: Span[], from: number, to: number) => {
    const last = list.at(-1)
    if (last && last[1] === from) last[1] = to
    else list.push([from, to])
  }
  let i = 0
  let j = 0
  let at = 0
  let bt = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      at += a[i++]!.length
      bt += b[j++]!.length
    } else if (j < b.length && (i === a.length || shared[i]![j + 1]! >= shared[i + 1]![j]!)) {
      mark(spans.after, bt, (bt += b[j++]!.length))
    } else {
      mark(spans.before, at, (at += a[i++]!.length))
    }
  }
  return spans
}
