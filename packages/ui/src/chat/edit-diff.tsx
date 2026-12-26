// An edit step's diff in the transcript: what the agent's edit changed, as its engine reported it (EditDiff), drawn
// under the step's row. Kothar never reads the file or runs git for it. Shown folded to its first lines, with Show all.
import { useMemo } from 'react'
import type { EditDiff } from '@kothar/extension-api'
import { languageOfPath, useColours } from '../code-colours.ts'
import { paintDiff, type DiffLine, type Painted } from '../diff-paint.ts'
import { useEdgeFade } from '../controls.tsx'
import { PathLabel } from '../path-label.tsx'
import { foldKey, useFold } from './folds.ts'
import { MONO_COUNT } from '../shared-classes.ts'

/** Lines a diff shows while folded; one with only a few more shows whole, as hiding two lines saves nothing. */
export const DIFF_PREVIEW_LINES = 8
const FOLD_SLACK = 2
/** The most lines one diff draws, opened: past these the rest is counted, not drawn, so a huge edit never slows the chat. */
export const DIFF_DRAW_LINES = 400

// One formatter for every row: toLocaleString builds a new one per call (26 ms over a chat's edit rows at startup, 4x CPU).
const COUNT = new Intl.NumberFormat('en-US')
const count = (n: number) => COUNT.format(n)

/** Lines added and removed across a step's diffs. */
function diffTotals(diffs: EditDiff[]) {
  return { added: diffs.reduce((n, d) => n + d.added, 0), removed: diffs.reduce((n, d) => n + d.removed, 0) }
}

/** +N −M for a step's row, in the changes line's style: mono, tabular, green and red, a zero left out. */
export function DiffCounts({ diffs }: { diffs: EditDiff[] }) {
  const { added, removed } = diffTotals(diffs)
  if (!added && !removed) return null
  return (
    <span className={MONO_COUNT} data-diff-counts>
      <span className="sr-only">{[added && `${count(added)} ${added === 1 ? 'line' : 'lines'} added`, removed && `${count(removed)} removed`].filter(Boolean).join(', ')}</span>
      <span aria-hidden="true">
        {added ? <span className="text-green">+{added}</span> : null}
        {added && removed ? ' ' : null}
        {removed ? <span className="text-red">−{removed}</span> : null}
      </span>
    </span>
  )
}

// A diff as the shared diff painter reads it: a file header for the language, then each hunk's header and lines, each
// line with its number before and after when the engine gave them.
type Shaped = { lines: DiffLine[]; body: number }
const shapes = new WeakMap<EditDiff, Shaped>()
function shapeOf(diff: EditDiff): Shaped {
  let shaped = shapes.get(diff)
  if (shaped) return shaped
  const lines: DiffLine[] = [{ text: `+++ b/${diff.path}`, kind: 'meta' }]
  let body = 0
  for (const hunk of diff.hunks) {
    lines.push({ text: '@@', kind: 'hunk' })
    let old = hunk.oldStart
    let now = hunk.newStart
    for (const text of hunk.lines) {
      body++
      if (text[0] === '+') lines.push({ text, kind: 'add', ...(now !== undefined && { new: now++ }) })
      else if (text[0] === '-') lines.push({ text, kind: 'del', ...(old !== undefined && { old: old++ }) })
      else lines.push({ text: text || ' ', kind: 'context', ...(old !== undefined && { old: old++ }), ...(now !== undefined && { new: now++ }) })
    }
  }
  shaped = { lines, body }
  shapes.set(diff, shaped)
  return shaped
}

// Each diff's paint, kept by the diff so a redraw or opening it doesn't paint again (paintDiff's cache, per hunk).
const paints = new WeakMap<EditDiff, Map<string, Map<number, Painted>>>()
const paintCache = (diff: EditDiff) => {
  let cache = paints.get(diff)
  if (!cache) paints.set(diff, (cache = new Map()))
  return cache
}

// The index just past the nth body line (hunk headers don't count), so a fold shows that many lines of code.
function endAfter(lines: DiffLine[], n: number) {
  for (let i = 0, seen = 0; i < lines.length; i++) if (lines[i]!.kind !== 'meta' && lines[i]!.kind !== 'hunk' && ++seen === n) return i + 1
  return lines.length
}

const TINT: Partial<Record<DiffLine['kind'], string>> = { add: 'bg-green/10', del: 'bg-red/10' }
const SIGN: Partial<Record<DiffLine['kind'], string>> = { add: 'text-green', del: 'text-red' }
const CHANGED: Partial<Record<DiffLine['kind'], string>> = { add: 'bg-green/20', del: 'bg-red/20' }

function Code({ line, painted }: { line: DiffLine; painted?: Painted }) {
  const code = line.text.slice(1)
  return (
    <span className={`pr-12 ${painted?.coloured ? 'text-text' : line.kind === 'context' ? 'text-muted' : 'text-text'}`}>
      {painted
        ? painted.pieces.map((piece, k) =>
            piece.className || piece.changed ? (
              <span key={k} className={`${piece.className ?? ''} ${piece.changed ? `rounded-xs ${CHANGED[line.kind] ?? ''}` : ''}`} data-changed={piece.changed || undefined}>
                {piece.text}
              </span>
            ) : (
              piece.text
            ),
          )
        : code || ' '}
    </span>
  )
}

/** One file's diff: its lines in a sunken well that scrolls sideways inside itself, folded past a few lines. */
function FileDiff({ diff, named, fold }: { diff: EditDiff; named: boolean; fold?: string }) {
  const { lines, body } = shapeOf(diff)
  const [chosen, setOpen] = useFold(fold)
  // A line wider than the well fades out at its edge, as in a code block.
  const [edge] = useEdgeFade<HTMLDivElement>()
  const folds = body > DIFF_PREVIEW_LINES + FOLD_SLACK
  const open = !folds || !!chosen
  const drawn = Math.min(body, open ? DIFF_DRAW_LINES : DIFF_PREVIEW_LINES)
  const end = endAfter(lines, drawn)
  // Plain until the colours load (code-colours.ts); a language Kothar can't colour stays plain with its changed words.
  const language = languageOfPath(diff.path)
  const colour = useColours(!!language, language)?.highlightLines
  const painted = useMemo(() => paintDiff(lines, end, paintCache(diff), colour), [lines, end, diff, colour])
  const unshown = body - drawn + (diff.omitted ?? 0)
  const numbered = lines.some((l) => l.old !== undefined || l.new !== undefined)
  const gutter = numbered ? String(lines.reduce((n, l) => Math.max(n, l.new ?? l.old ?? 0), 0)).length : 0
  const whole = body + (diff.omitted ?? 0)
  const firstHunk = lines.findIndex((l) => l.kind === 'hunk')
  return (
    <div className="flex min-w-0 flex-col gap-4" data-edit-diff={diff.path}>
      {named && (
        <div className="flex min-w-0 items-center gap-8 text-xs">
          <PathLabel path={diff.path} className="min-w-0 flex-1 basis-0 font-mono text-faint" />
          {diff.change === 'add' && <span className="shrink-0 text-faint">New file</span>}
          {diff.change === 'delete' && <span className="shrink-0 text-faint">Deleted</span>}
          <DiffCounts diffs={[diff]} />
        </div>
      )}
      <div className="relative min-w-0 overflow-hidden rounded-lg border bg-panel shadow-sunken">
        <div ref={edge} className="edge-fade overflow-x-auto py-4 font-mono text-xs leading-[1.5]" role="list" aria-label={`Changes to ${diff.path}`} data-diff-lines>
          {/* As wide as the longest line, at least the well's width, so a tinted line spans the whole well as it scrolls. */}
          <div className="w-max min-w-full whitespace-pre" data-diff-body>
            {lines.slice(0, end).map((line, i) => {
              if (line.kind === 'meta') return null
              if (line.kind === 'hunk') {
                // Between hunks only: a quiet mark for the lines left out between them.
                if (i === firstHunk) return null
                return (
                  <div key={i} aria-hidden="true" className="px-8 text-faint select-none" data-diff-gap>
                    ⋯
                  </div>
                )
              }
              return (
                <div key={i} role="listitem" className={`flex ${TINT[line.kind] ?? ''}`} data-kind={line.kind}>
                  {numbered && (
                    <span aria-hidden="true" className="shrink-0 pr-8 pl-8 text-right text-faint tabular-nums select-none" style={{ width: `calc(${gutter}ch + 16px)` }}>
                      {line.kind === 'del' ? line.old : line.new}
                    </span>
                  )}
                  <span aria-hidden="true" className={`w-[2ch] shrink-0 text-center select-none ${numbered ? '' : 'ml-4'} ${SIGN[line.kind] ?? 'text-faint'}`}>
                    {line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '}
                  </span>
                  <span className="sr-only">{line.kind === 'add' ? 'Added: ' : line.kind === 'del' ? 'Removed: ' : ''}</span>
                  <Code line={line} painted={painted.get(i)} />
                </div>
              )
            })}
          </div>
        </div>
        {folds && !open && <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-linear-to-b from-transparent to-panel" />}
      </div>
      {open && unshown > 0 && (
        <div className="text-sm text-faint" data-diff-unshown>
          {count(unshown)} more {unshown === 1 ? 'line' : 'lines'} not shown
        </div>
      )}
      {folds && (
        <button
          type="button"
          className="flex h-24 w-full items-center rounded px-8 text-left text-sm text-muted transition-colors hover:bg-wash hover:text-text"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          data-diff-fold
        >
          {open ? 'Show less' : whole > DIFF_DRAW_LINES ? `Show first ${count(DIFF_DRAW_LINES)} of ${count(whole)} lines` : `Show all ${count(whole)} lines`}
        </button>
      )}
    </div>
  )
}

/**
 * A step's diffs, under its row: one file's lines with no name (the row says it), or each file named with its counts.
 * fold: the key each file's Show all is kept under (folds.ts), so it outlasts the row leaving the page.
 */
export function EditDiffs({ diffs, chatId, toolId }: { diffs: EditDiff[]; chatId: string; toolId: string }) {
  const shown = diffs.filter((d) => d.hunks.length)
  if (!shown.length) return null
  const named = shown.length > 1
  return (
    <div className="flex min-w-0 flex-col gap-8 pl-26" data-edit-diffs>
      {shown.map((diff, k) => (
        <FileDiff key={`${k}:${diff.path}`} diff={diff} named={named} fold={foldKey(chatId, 'diff', `${toolId}:${k}`)} />
      ))}
    </div>
  )
}
