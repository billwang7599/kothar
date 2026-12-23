// The diff painter, kept out of diff-view.tsx so an edit step's diff in the transcript (chat/edit-diff.tsx) paints
// without loading the whole diff view, which loads late.
import { coloursIn, languageOfPath } from './code-colours.ts'
import type { HighlightModule, Run } from './highlight.ts'
import { changedWords, type Span } from './word-diff.ts'

export type DiffLine = { text: string; kind: 'meta' | 'hunk' | 'add' | 'del' | 'context'; old?: number; new?: number }

export const gitPath = (path: string) => path.replace(/^"(.*)"$/, '$1').replace(/^[ab]\//, '')

/** A run of a line's code, with its syntax class and whether it's a word that changed. */
export type Piece = { text: string; className?: string; changed?: boolean }
/** A line's code (without its sign) as pieces; coloured when its file's language is one Kothar knows. */
export type Painted = { pieces: Piece[]; coloured: boolean }

const isBody = (line: DiffLine | undefined) =>
  !!line && (line.kind === 'add' || line.kind === 'del' || line.kind === 'context' || (line.kind === 'meta' && line.text.startsWith('\\')))

// The runs cut at each span's edges, the pieces inside a span marked changed.
function splitAt(runs: Run[], spans: Span[]): Piece[] {
  if (!spans.length) return runs
  const pieces: Piece[] = []
  let at = 0
  for (const run of runs) {
    const end = at + run.text.length
    let from = at
    for (const [start, stop] of spans) {
      if (stop <= from || start >= end) continue
      if (start > from) pieces.push({ ...run, text: run.text.slice(from - at, start - at) })
      const to = Math.min(stop, end)
      pieces.push({ ...run, text: run.text.slice(Math.max(start, from) - at, to - at), changed: true })
      from = to
    }
    if (from < end) pieces.push({ ...run, text: run.text.slice(from - at) })
    at = end
  }
  return pieces
}

export type Colour = HighlightModule['highlightLines']

function paintHunk(lines: DiffLine[], from: number, to: number, language: string | undefined, colour: Colour | undefined) {
  const body = Array.from({ length: to - from }, (_, k) => from + k).filter((i) => lines[i]!.kind !== 'meta')
  const colours = new Map<number, Run[]>()
  for (const side of ['del', 'add'] as const) {
    const taken = body.filter((i) => lines[i]!.kind !== (side === 'del' ? 'add' : 'del'))
    const runs = colour?.(taken.map((i) => lines[i]!.text.slice(1)).join('\n'), language)
    if (!runs) continue
    taken.forEach((i, k) => {
      if (lines[i]!.kind === side || (side === 'add' && lines[i]!.kind === 'context')) colours.set(i, runs[k] ?? [])
    })
  }
  const marks = new Map<number, Span[]>()
  for (let k = 0; k < body.length; ) {
    const run = (kind: DiffLine['kind']) => {
      const found: number[] = []
      while (k < body.length && lines[body[k]!]!.kind === kind) found.push(body[k++]!)
      return found
    }
    const removed = run('del')
    const added = run('add')
    if (!removed.length && !added.length) k++
    removed.forEach((r, n) => {
      const a = added[n]
      const words = a === undefined ? undefined : changedWords(lines[r]!.text.slice(1), lines[a]!.text.slice(1))
      if (!words || a === undefined) return
      marks.set(r, words.before)
      marks.set(a, words.after)
    })
  }
  const painted = new Map<number, Painted>()
  for (const i of body) {
    const runs = colours.get(i)
    const spans = marks.get(i) ?? []
    if (runs || spans.length) painted.set(i, { pieces: splitAt(runs ?? [{ text: lines[i]!.text.slice(1) }], spans), coloured: !!runs })
  }
  return painted
}

/**
 * The code of each hunk line before end: syntax colours from each hunk's old side (context and removed lines) and new
 * side (context and added lines) read as continuous text, and the changed words of each removed line paired in order
 * with an added line after it. cache keeps each hunk's paint, so paging in more lines paints only the new ones.
 * colour: the syntax colouring (code-colours.ts), once it's in; until then lines paint with their changed words only.
 */
export function paintDiff(
  lines: DiffLine[],
  end: number,
  cache = new Map<string, Map<number, Painted>>(),
  colour: Colour | undefined = coloursIn()?.highlightLines,
) {
  const painted = new Map<number, Painted>()
  let language: string | undefined
  for (let i = 0; i < end; i++) {
    const { kind, text } = lines[i]!
    if (kind === 'meta') {
      if (text.startsWith('diff --git')) language = undefined
      else if (/^(---|\+\+\+) /.test(text) && !text.endsWith(' /dev/null')) language = languageOfPath(gitPath(text.slice(4).replace(/\t.*$/, '')))
      continue
    }
    if (kind !== 'hunk') continue
    let stop = i + 1
    while (stop < end && isBody(lines[stop])) stop++
    const key = `${colour ? 'coloured' : 'plain'}:${i}:${stop}`
    let hunk = cache.get(key)
    if (!hunk) {
      hunk = paintHunk(lines, i + 1, stop, language, colour)
      cache.set(key, hunk)
    }
    for (const [at, paint] of hunk) painted.set(at, paint)
    i = stop - 1
  }
  return painted
}
