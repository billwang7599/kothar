import { memo, startTransition, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import type { ExtensionAction, ExtensionDiffAnnotation, ExtensionDiffComment, ExtensionView } from '@kothar/extension-api'
import { Button, Hint, showToast } from './controls.tsx'
import { Callout, type NoticeTone } from './banners.tsx'
import { coloursIn, languageOfPath, useColours } from './code-colours.ts'
import type { HighlightModule, Run } from './highlight.ts'
import { changedWords, type Span } from './word-diff.ts'

/**
 * An extension's diff view (ExtensionView 'diff'): a unified diff, its lines numbered from the hunk headers and wrapped
 * so it never scrolls sideways, with comments the user writes on a line or a range of lines. The extension keeps the
 * comments; this keeps only the one being written.
 */
type DiffNode = Extract<ExtensionView, { type: 'diff' }>
type Act = (action: ExtensionAction) => void

export type DiffLine = { text: string; kind: 'meta' | 'hunk' | 'add' | 'del' | 'context'; old?: number; new?: number }

const MAX_DIFF_LINES = 800
// Unchanged lines kept beside a change, and the fewest a fold hides.
const FOLD_KEEP = 3
const FOLD_MIN = 4
const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

/** The diff's lines, as text.split('\n') counts them (a last newline dropped), with each one's line numbers. */
export function diffLines(text: string): DiffLine[] {
  let old = 0
  let now = 0
  let inHunk = false
  return text
    .replace(/\n$/, '')
    .split('\n')
    .map((line): DiffLine => {
      const hunk = line.match(HUNK)
      if (hunk) {
        old = Number(hunk[1])
        now = Number(hunk[2])
        inHunk = true
        return { text: line, kind: 'hunk' }
      }
      if (!inHunk || line.startsWith('\\')) return { text: line, kind: 'meta' }
      if (line.startsWith('diff --git')) {
        inHunk = false
        return { text: line, kind: 'meta' }
      }
      if (line.startsWith('+')) return { text: line, kind: 'add', new: now++ }
      if (line.startsWith('-')) return { text: line, kind: 'del', old: old++ }
      return { text: line, kind: 'context', old: old++, new: now++ }
    })
}

// A path in git's header, without its a/ or b/ and quotes.
const gitPath = (path: string) => path.replace(/^"(.*)"$/, '$1').replace(/^[ab]\//, '')

/** One file's git header lines in plain words, or undefined for a plain edit. named: start with the file's path. */
export function headerText(lines: string[], named = false): string | undefined {
  const parts: string[] = []
  let path: string | undefined
  let renamed: string | undefined
  let oldMode: string | undefined
  let newMode: string | undefined
  for (const line of lines) {
    const git = line.match(/^diff --git (?:"?a\/)(.+?)"? "?b\/(.+?)"?$/)
    if (git) path = git[2]
    else if (line.startsWith('+++ ') && line !== '+++ /dev/null') path = gitPath(line.slice(4))
    else if (line.startsWith('new file mode')) parts.push('New file')
    else if (line.startsWith('deleted file mode')) parts.push('Deleted file')
    else if (line.startsWith('rename from ')) renamed = line.slice('rename from '.length)
    else if (line.startsWith('rename to ')) path = line.slice('rename to '.length)
    else if (line.startsWith('old mode ')) oldMode = line.slice('old mode '.length)
    else if (line.startsWith('new mode ')) newMode = line.slice('new mode '.length)
    else if (/^Binary files .* differ$/.test(line)) parts.push('Binary file: no text diff')
  }
  if (renamed) parts.unshift(`Renamed from ${renamed}`)
  if (oldMode && newMode) parts.push(`Mode changed from ${oldMode} to ${newMode}`)
  if (named && path) parts.unshift(path)
  return parts.length ? parts.join(' · ') : undefined
}

// Each file's run of header lines: what to say at its first line, and the lines it hides.
function headers(lines: DiffLine[]) {
  const runs: { start: number; end: number }[] = []
  let i = 0
  while (i < lines.length) {
    const starts = lines[i]!.kind === 'meta' && (i === 0 || lines[i]!.text.startsWith('diff --git'))
    if (!starts) {
      i++
      continue
    }
    let end = i
    while (end + 1 < lines.length && lines[end + 1]!.kind === 'meta' && !lines[end + 1]!.text.startsWith('diff --git')) end++
    runs.push({ start: i, end })
    i = end + 1
  }
  const named = runs.length > 1
  const said = new Map<number, string>()
  const hidden = new Set<number>()
  for (const { start, end } of runs) {
    const text = headerText(lines.slice(start, end + 1).map((l) => l.text), named)
    for (let at = start; at <= end; at++) hidden.add(at)
    if (text) said.set(start, text)
  }
  return { said, hidden }
}

const changes = (line: DiffLine | undefined) => line?.kind === 'add' || line?.kind === 'del'

/**
 * Runs of unchanged lines before end long enough to fold, each from its first hidden line to its last, with FOLD_KEEP
 * lines left beside each change. A run holding a line kept(i) says to keep, such as one with a comment, stays open.
 */
export function foldRuns(lines: DiffLine[], end: number, kept: (i: number) => boolean = () => false): Map<number, number> {
  const folds = new Map<number, number>()
  for (let i = 0; i < end; ) {
    if (lines[i]!.kind !== 'context') {
      i++
      continue
    }
    let stop = i
    while (stop + 1 < end && lines[stop + 1]!.kind === 'context') stop++
    const from = i + (changes(lines[i - 1]) ? FOLD_KEEP : 0)
    const to = stop - (changes(lines[stop + 1]) ? FOLD_KEEP : 0)
    let keep = false
    for (let k = from; k <= to && !keep; k++) keep = kept(k)
    if (to - from + 1 >= FOLD_MIN && !keep) folds.set(from, to)
    i = stop + 1
  }
  return folds
}

/** The row a diff shows for a line of the new file: its own, else the nearest one it shows. */
export function rowOfLine(lines: DiffLine[], line: number): number | undefined {
  let best: number | undefined
  let gap = Infinity
  lines.forEach((l, i) => {
    if (l.new === undefined || Math.abs(l.new - line) >= gap) return
    gap = Math.abs(l.new - line)
    best = i
  })
  return best
}

/** The line in the new file a diff line stands at: its own, or for a removed line the next one after it. */
export function newLineAt(lines: DiffLine[], i: number): number | undefined {
  for (let k = i; k < lines.length && lines[k]!.kind !== 'hunk' && lines[k]!.kind !== 'meta'; k++) if (lines[k]!.new !== undefined) return lines[k]!.new
  for (let k = i - 1; k >= 0 && lines[k]!.kind !== 'hunk' && lines[k]!.kind !== 'meta'; k--) if (lines[k]!.new !== undefined) return lines[k]!.new! + 1
  const hunk = lines.slice(0, i).reverse().find((l) => l.kind === 'hunk')?.text.match(HUNK)
  return hunk ? Math.max(1, Number(hunk[2])) : undefined
}

const foldId = (line: DiffLine) => `${line.old}:${line.new}`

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

type Colour = HighlightModule['highlightLines']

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

// The last few diffs' lines and hunk paints, by their text, so redrawing or paging in more lines doesn't paint again.
const parsed = new Map<string, { lines: DiffLine[]; hunks: Map<string, Map<number, Painted>> }>()
function parsedOf(text: string) {
  let entry = parsed.get(text)
  if (!entry) {
    entry = { lines: diffLines(text), hunks: new Map() }
    parsed.set(text, entry)
    if (parsed.size > 8) parsed.delete(parsed.keys().next().value!)
  }
  return entry
}
const paintedOf = (text: string, end: number, colour: Colour | undefined) => {
  const { lines, hunks } = parsedOf(text)
  return paintDiff(lines, end, hunks, colour)
}

const NO_PAINT = new Map<number, Painted>()

const MARK: Partial<Record<DiffLine['kind'], string>> = { add: 'bg-green/20', del: 'bg-red/20' }

const LineCode = memo(function LineCode({ line, painted }: { line: DiffLine; painted?: Painted }) {
  return (
    <span className={`min-w-0 flex-1 pr-8 whitespace-pre-wrap break-all ${MARK[line.kind] ? 'diff-tinted' : ''}`}>
      {painted ? (
        <>
          {line.text[0]}
          <span className={painted.coloured ? 'text-text' : undefined}>
            {painted.pieces.map((piece, k) =>
              piece.className || piece.changed ? (
                <span key={k} className={`${piece.className ?? ''} ${piece.changed ? MARK[line.kind] : ''}`} data-changed={piece.changed || undefined}>
                  {piece.text}
                </span>
              ) : (
                piece.text
              ),
            )}
          </span>
        </>
      ) : (
        line.text || ' '
      )}
    </span>
  )
})

const TONE: Record<DiffLine['kind'], string> = {
  meta: 'text-faint',
  hunk: 'text-accent',
  add: 'bg-green/10 text-green',
  del: 'bg-red/10 text-red',
  context: 'text-muted',
}

const commentable = (line: DiffLine) => line.kind === 'add' || line.kind === 'del' || line.kind === 'context'

// What a line is, for a screen reader and the gutter +'s name.
const lineName = (line: DiffLine) =>
  line.kind === 'add' ? `added line ${line.new}` : line.kind === 'del' ? `removed line ${line.old}` : `line ${line.new}`

// A comment half written survives the panel drawing again and the popup closing, until its diff's key changes.
type Draft = { start: number; end: number; text: string }
const drafts = new Map<string, Draft>()

function CommentBox({
  initial,
  label,
  onSave,
  onCancel,
  onChange,
}: {
  initial: string
  label: string
  onSave: (text: string) => void
  onCancel: () => void
  onChange?: (text: string) => void
}) {
  const [text, setText] = useState(initial)
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => box.current?.focus(), [])
  const save = () => text.trim() && onSave(text.trim())
  const keys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      save()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onCancel()
    }
  }
  return (
    <div className="flex min-w-0 flex-col gap-6 border-y bg-panel px-8 py-6 font-sans" data-comment-box>
      <textarea
        ref={box}
        aria-label={label}
        className="min-h-56 w-full min-w-0 resize-y px-8 py-6 text-sm leading-[1.5] focus:border-accent"
        placeholder="What should change here?"
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          onChange?.(e.target.value)
        }}
        onKeyDown={keys}
      />
      <div className="flex flex-wrap items-center gap-6">
        <Button size="small" variant="primary" disabled={!text.trim()} onClick={save}>
          Save
        </Button>
        <Button size="small" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  )
}

function Comment({ comment, node, act }: { comment: ExtensionDiffComment; node: DiffNode; act: Act }) {
  const [editing, setEditing] = useState(false)
  if (editing && node.comment) {
    return (
      <CommentBox
        initial={comment.text}
        label="Edit comment"
        onSave={(text) => {
          act({ name: node.comment!, value: { id: comment.id, text } })
          setEditing(false)
        }}
        onCancel={() => setEditing(false)}
      />
    )
  }
  return (
    <div className="flex min-w-0 flex-col gap-2 border-y border-accent/30 bg-accent/5 px-8 py-6 font-sans text-sm text-text" data-comment={comment.id}>
      {comment.label && (
        <Hint text={comment.label} whenCut>
          <span className="min-w-0 truncate text-xs text-faint">{comment.label}</span>
        </Hint>
      )}
      <p className="min-w-0 whitespace-pre-wrap wrap-break-word">{comment.text}</p>
      {(node.comment || node.remove) && (
        <div className="flex items-center gap-4">
          {node.comment && (
            <Button size="small" variant="ghost" onClick={() => setEditing(true)}>
              Edit
            </Button>
          )}
          {node.remove && (
            <Button size="small" variant="ghost" onClick={() => removeComment(comment, node, act)}>
              Delete
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

/** Deletes a comment, with an Undo that sends it back as an edit of its id, which the extension puts back in place. */
function removeComment(comment: ExtensionDiffComment, node: DiffNode, act: Act) {
  act({ name: node.remove!, value: comment.id })
  if (!node.comment) return
  showToast({ message: 'Comment deleted', action: { label: 'Undo', run: () => act({ name: node.comment!, value: { id: comment.id, text: comment.text } }) } })
}

// Each severity's tone is the shared notice's (banners.tsx), so a warning here is the same amber as anywhere else. The
// glyph gives each a shape of its own, so the severity never rests on colour alone.
const SEVERITY: Record<ExtensionDiffAnnotation['severity'], { icon: string; word: string; tone: NoticeTone }> = {
  error: { icon: '⊗', word: 'Error', tone: 'error' },
  warning: { icon: '⚠', word: 'Warning', tone: 'warning' },
  info: { icon: 'ⓘ', word: 'Info', tone: 'info' },
}

const problemName = (a: ExtensionDiffAnnotation) => `${SEVERITY[a.severity].word}: ${a.message} (${a.source}${a.rule ? ` ${a.rule}` : ''})`

/** One annotation: its severity as an icon and a word, its message, and the tool and rule. at: a button naming its line. */
function Problem({ a, k, node, act, at }: { a: ExtensionDiffAnnotation; k: number; node: DiffNode; act: Act; at?: number }) {
  const s = SEVERITY[a.severity]
  return (
    <Callout
      flush
      dot={false}
      tone={s.tone}
      role="group"
      tabIndex={-1}
      data-problem={k}
      aria-label={problemName(a)}
      className="font-sans focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
      lead={
        <>
          {at !== undefined &&
            (node.open ? (
              <Button size="small" variant="ghost" onClick={() => act({ name: node.open!, value: { line: at } })} aria-label={openHint(at)}>
                Line {at}
              </Button>
            ) : (
              <span className="shrink-0 text-xs text-faint">Line {at}</span>
            ))}
          <span className="shrink-0 font-medium">
            <span aria-hidden="true">{s.icon}</span> {s.word}
          </span>
        </>
      }
      action={
        <>
          <span className="min-w-0 text-xs wrap-break-word text-faint">
            {a.source}
            {a.rule ? ` · ${a.rule}` : ''}
          </span>
          {node.annotationButton && a.id && (
            <Hint text={node.annotationButton.hint}>
              <Button size="small" variant="ghost" onClick={() => act({ name: node.annotationButton!.action, value: a.id })}>
                {node.annotationButton.label}
              </Button>
            </Hint>
          )}
        </>
      }
    >
      {a.message}
    </Callout>
  )
}

// The way N last left a diff, so the next file's diff starts on its first problem (or Shift+N's on its last).
let jumping: { by: 1 | -1; until: number } | undefined

/** Tests: forgets how N last left a diff, so the next test's diff doesn't start on a problem. */
export function resetDiffViewForTests() {
  jumping = undefined
}

const COMMENT_HINT = 'Comment on this line (C). Shift-click another, or Shift+↑/↓, to take the lines between.'
const openHint = (line: number) => `Open line ${line} in your editor (O)`

export function DiffView({ node, act }: { node: DiffNode; act: Act }) {
  const lines = useMemo(() => parsedOf(node.text).lines, [node.text])
  const page = node.maxLines ?? MAX_DIFF_LINES
  const [limit, setLimit] = useState(page)
  const [draft, setDraftState] = useState<Draft | undefined>(() => drafts.get(node.key))
  const [anchor, setAnchor] = useState<number>()
  const [cursor, setCursor] = useState<number>()
  const [range, setRange] = useState<number>()
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const goToLine = node.goTo?.line
  const goToRow = useMemo(() => (goToLine === undefined ? undefined : rowOfLine(lines, goToLine)), [lines, goToLine])
  const [keyed, setKeyed] = useState(node.key)
  if (keyed !== node.key) {
    setKeyed(node.key)
    setDraftState(drafts.get(node.key))
    setAnchor(undefined)
    setCursor(undefined)
    setRange(undefined)
    setLimit(page)
    setOpened(new Set())
  }
  const reach = Math.max(-1, draft?.end ?? -1, goToRow ?? -1, ...(node.comments ?? []).map((c) => c.end ?? -1))
  // A page counts the file's own lines, not git's headers.
  let end = lines.length
  for (let i = 0, body = 0; i < lines.length; i++) if (commentable(lines[i]!) && ++body === limit) {
    end = i + 1
    break
  }
  const showing = Math.min(lines.length, Math.max(end, reach + 1))
  const shown = lines.slice(0, showing)
  const cut = lines.length - shown.length
  const bodyOf = (some: DiffLine[]) => some.filter(commentable).length
  const { said, hidden } = headers(shown)
  // Lines paint plain first and take their colours after that frame, so a long diff opens as fast as a plain one.
  const [paintFor, setPaintFor] = useState<{ text: string; to: number }>()
  useEffect(() => {
    const frame = requestAnimationFrame(() => startTransition(() => setPaintFor({ text: node.text, to: showing })))
    return () => cancelAnimationFrame(frame)
  }, [node.text, showing])
  const paintTo = paintFor?.text === node.text ? Math.min(paintFor.to, showing) : 0
  // The syntax colours load late (code-colours.ts): until they're in, lines paint with their changed words only.
  const colour = useColours(true)?.highlightLines
  const painted = useMemo(() => (paintTo ? paintedOf(node.text, paintTo, colour) : NO_PAINT), [node.text, paintTo, colour])
  const commented = (i: number) =>
    i === goToRow ||
    (draft !== undefined && i >= draft.start && i <= draft.end) ||
    (node.comments ?? []).some((c) => c.start !== undefined && i >= c.start && i <= c.end!)
  const folds = new Map([...foldRuns(shown, shown.length, commented)].filter(([from]) => !opened.has(foldId(shown[from]!))))
  const inFold = new Set<number>()
  for (const [from, to] of folds) for (let k = from + 1; k <= to; k++) inFold.add(k)
  const isFold = (i: number) => folds.has(i)
  const lineIndex = useMemo(() => {
    const at = new Map<number, number>()
    lines.forEach((l, i) => l.kind !== 'del' && l.new !== undefined && !at.has(l.new) && at.set(l.new, i))
    return at
  }, [lines])
  const inline = new Map<number, number[]>()
  const elsewhere: number[] = []
  ;(node.annotations ?? []).forEach((a, k) => {
    const i = lineIndex.get(a.line)
    if (i !== undefined && i < showing) inline.set(i, [...(inline.get(i) ?? []), k])
    else elsewhere.push(k)
  })
  elsewhere.sort((x, y) => node.annotations![x]!.line - node.annotations![y]!.line)
  const order = [...[...inline.entries()].sort(([x], [y]) => x - y).flatMap(([i, ks]) => ks.map((k) => ({ k, i }))), ...elsewhere.map((k) => ({ k, i: Infinity }))]
  const foldProblems = (from: number, to: number) => {
    let n = 0
    for (const [i, ks] of inline) if (i >= from && i <= to) n += ks.length
    return n
  }
  const can = (i: number) => !!node.comment && !!shown[i] && commentable(shown[i]!) && !isFold(i) && !inFold.has(i)
  const stop = (i: number) => can(i) || isFold(i)
  const first = shown.findIndex((_, i) => stop(i))
  const at = cursor !== undefined && stop(cursor) ? cursor : first
  const openFold = (i: number) => {
    setOpened(new Set([...opened, foldId(shown[i]!)]))
    if (node.comment) {
      setCursor(i)
      setFocusing(i)
    }
  }
  const openLine = (i: number) => {
    const line = newLineAt(shown, i)
    if (node.open && line !== undefined) act({ name: node.open, value: { line } })
  }

  const rows = useRef(new Map<number, HTMLElement>())
  const box = useRef<HTMLDivElement>(null)
  const focusing = useRef<number>(undefined)
  useEffect(() => {
    if (focusing.current === undefined) return
    rows.current.get(focusing.current)?.focus()
    focusing.current = undefined
  })
  const scrolledTo = useRef<string>(undefined)
  useEffect(() => {
    const key = node.goTo?.key
    if (key === undefined || goToRow === undefined || scrolledTo.current === key) return
    const row = rows.current.get(goToRow)
    if (!row) return
    scrolledTo.current = key
    row.scrollIntoView?.({ block: 'center' })
    if (!row.hasAttribute('tabindex')) return
    setCursor(goToRow)
    setFocusing(goToRow)
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once per goTo key, not on every draw
  }, [node.goTo?.key, goToRow])
  const problemFocus = useRef<number>(undefined)
  useEffect(() => {
    if (problemFocus.current === undefined) return
    box.current?.querySelector<HTMLElement>(`[data-problem="${problemFocus.current}"]`)?.focus()
    problemFocus.current = undefined
  })
  const focusProblem = (k: number) => {
    const i = order.find((o) => o.k === k)?.i
    const fold = i === undefined ? undefined : [...folds].find(([from, to]) => i >= from && i <= to)
    if (fold) setOpened(new Set([...opened, foldId(shown[fold[0]]!)]))
    problemFocus.current = k
    box.current?.querySelector<HTMLElement>(`[data-problem="${k}"]`)?.focus()
  }
  useEffect(() => {
    if (!jumping || jumping.until < Date.now() || !order.length) return
    const by = jumping.by
    jumping = undefined
    focusProblem((by === 1 ? order[0] : order.at(-1))!.k)
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once a new diff arrives, not on every draw
  }, [node.key, order.length])
  const jump = (by: 1 | -1, from: Element) => {
    const problem = from.closest('[data-problem]')?.getAttribute('data-problem')
    const line = from.closest('[data-line], [data-fold]')
    const at = line ? Number(line.getAttribute('data-line') ?? line.getAttribute('data-fold')) : by === 1 ? -1 : Infinity
    let next: number
    if (problem !== null && problem !== undefined) next = order.findIndex((o) => o.k === Number(problem)) + by
    else if (by === 1) next = order.findIndex((o) => o.i > at)
    else next = order.findLastIndex((o) => o.i <= at)
    if (next < 0 || next >= order.length) {
      if (!node.jump) return
      jumping = { by, until: Date.now() + 5000 }
      act({ name: node.jump, value: { by } })
      return
    }
    focusProblem(order[next]!.k)
  }
  const boxKeys = (e: KeyboardEvent<HTMLDivElement>) => {
    const viewed = (e.key === 'v' || e.key === 'V') && !e.shiftKey && node.viewed
    if ((e.key !== 'n' && e.key !== 'N' && !viewed) || e.metaKey || e.ctrlKey || e.altKey) return
    if (!(e.target instanceof Element) || e.target.closest('textarea, input, [contenteditable="true"]')) return
    if (viewed) {
      e.preventDefault()
      act({ name: viewed })
      return
    }
    if (!order.length && !node.jump) return
    e.preventDefault()
    jump(e.shiftKey ? -1 : 1, e.target)
  }
  const setFocusing = (i: number) => {
    focusing.current = i
    rows.current.get(i)?.focus()
  }
  // Radix's dialog takes Esc on the document in the capture phase, so the window marks it first.
  const ranging = range !== undefined
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || !(e.target instanceof Node) || !box.current?.contains(e.target)) return
      const inBox = e.target instanceof Element && e.target.closest('[data-comment-box]')
      if (inBox || (ranging && e.target instanceof Element && e.target.closest('[data-line]'))) e.preventDefault()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [ranging])

  const setDraft = (next: Draft | undefined) => {
    if (next) drafts.set(node.key, next)
    else drafts.delete(node.key)
    setDraftState(next)
  }
  const open = (start: number, end: number) => setDraft({ start, end, text: drafts.get(node.key)?.text ?? '' })
  const pick = (i: number, e: MouseEvent) => {
    if (!can(i)) return
    // Selecting text to copy isn't a click on the line.
    if (window.getSelection()?.toString()) return
    const from = e.shiftKey && anchor !== undefined ? anchor : i
    const [start, end] = from <= i ? [from, i] : [i, from]
    setAnchor(e.shiftKey && anchor !== undefined ? anchor : i)
    setCursor(i)
    setRange(undefined)
    open(start, end)
  }
  const done = (line: number) => {
    setDraft(undefined)
    setAnchor(undefined)
    setRange(undefined)
    setCursor(line)
    setFocusing(line)
  }
  const step = (i: number, by: 1 | -1) => {
    for (let next = i + by; next >= 0 && next < shown.length; next += by) if (stop(next)) return next
    return i
  }
  const keys = (i: number, e: KeyboardEvent<HTMLElement>) => {
    if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey) return
    if (isFold(i) && (e.key === 'Enter' || e.key === ' ' || e.key === 'c' || e.key === 'C' || e.key === 'o' || e.key === 'O')) {
      if (e.key !== 'Enter' && e.key !== ' ') e.preventDefault()
      return
    }
    if ((e.key === 'o' || e.key === 'O') && node.open) {
      e.preventDefault()
      openLine(i)
      return
    }
    const move = (to: number) => {
      e.preventDefault()
      if (e.shiftKey) setRange(range ?? i)
      else setRange(undefined)
      setCursor(to)
      setFocusing(to)
    }
    if (e.key === 'ArrowDown') move(step(i, 1))
    else if (e.key === 'ArrowUp') move(step(i, -1))
    else if (e.key === 'Home' && first >= 0) move(first)
    else if (e.key === 'End') move(step(shown.length, -1))
    else if (e.key === 'c' || e.key === 'C' || e.key === 'Enter') {
      e.preventDefault()
      const from = range ?? i
      setAnchor(from)
      setRange(undefined)
      open(Math.min(from, i), Math.max(from, i))
    } else if (e.key === 'Escape' && range !== undefined) {
      setRange(undefined)
    }
  }

  const byEnd = new Map<number, ExtensionDiffComment[]>()
  const loose: ExtensionDiffComment[] = []
  for (const c of node.comments ?? []) {
    if (c.start === undefined || c.end === undefined || c.end >= shown.length) loose.push(c)
    else byEnd.set(c.end, [...(byEnd.get(c.end) ?? []), c])
  }
  const [lo, hi] = range === undefined ? [-1, -1] : [Math.min(range, at), Math.max(range, at)]
  const marked = (i: number) =>
    (i >= lo && i <= hi) ||
    (draft && i >= draft.start && i <= draft.end) ||
    (node.comments ?? []).some((c) => c.start !== undefined && i >= c.start && i <= c.end!)
  const gutter = Math.max(String(shown.reduce((n, l) => Math.max(n, l.new ?? l.old ?? 0), 0)).length, 2)
  const numberWidth = { width: `max(${gutter + 1}ch, 24px)` }
  const count = (n: number) => n.toLocaleString('en-US')
  return (
    <div
      ref={box}
      className={`scroll-inset scroll-inset-tight flex min-w-0 flex-col overflow-x-hidden overflow-y-auto rounded border bg-bg font-mono text-xs leading-[1.5] ${node.fill ? 'min-h-0 flex-1' : 'max-h-480'}`}
      data-diff={node.key}
      onKeyDown={boxKeys}
    >
      {loose.length > 0 && (
        <div className="flex flex-col gap-2 py-4">
          <span className="px-8 font-sans text-xs text-faint">On lines no longer in this diff</span>
          {loose.map((c) => (
            <Comment key={c.id} comment={c} node={node} act={act} />
          ))}
        </div>
      )}
      <div className="py-4" role="list" aria-label="Diff">
        {shown.map((line, i) => {
          if (inFold.has(i)) return null
          const ref = (el: HTMLElement | null) => {
            if (el) rows.current.set(i, el)
            else rows.current.delete(i)
          }
          if (isFold(i)) {
            const to = folds.get(i)!
            const n = to - i + 1
            const where = shown[i]!.new !== undefined ? `, lines ${shown[i]!.new}–${shown[to]!.new}` : ''
            const inside = foldProblems(i, to)
            const problems = inside ? ` · ${inside} ${inside === 1 ? 'problem' : 'problems'}` : ''
            return (
              <div key={i} role="listitem" className="min-w-0">
                <button
                  ref={ref}
                  type="button"
                  data-fold={i}
                  tabIndex={node.comment ? (i === at ? 0 : -1) : 0}
                  aria-label={`Show ${n} unchanged lines${where}${problems}`}
                  className="flex min-h-24 w-full min-w-0 items-center gap-8 bg-raised/60 px-8 text-left font-sans text-xs text-muted hover:text-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                  onClick={() => openFold(i)}
                  onKeyDown={(e) => keys(i, e)}
                  onFocus={() => i !== at && setCursor(i)}
                >
                  <span aria-hidden="true" className="shrink-0 text-faint">⋯</span>
                  <span className="min-w-0 truncate">
                    {n.toLocaleString('en-US')} unchanged lines
                    {problems && <span className="text-amber">{problems}</span>}
                  </span>
                </button>
              </div>
            )
          }
          if (hidden.has(i)) {
            const text = said.get(i)
            return text ? (
              <Hint key={i} text={text} whenCut>
                <div role="listitem" className="min-w-0 truncate px-8 py-2 font-sans text-faint" data-header={i}>
                  {text}
                </div>
              </Hint>
            ) : null
          }
          const takes = can(i)
          const number = line.new ?? line.old
          const name = takes ? `Comment on ${lineName(line)}` : undefined
          const plus = (
            <button
              type="button"
              tabIndex={-1}
              aria-label={name}
              data-comment-plus
              className="absolute top-1/2 left-0 z-1 flex size-24 -translate-y-1/2 items-center justify-center surface-over rounded-sm border bg-panel font-sans text-sm text-accent opacity-0 shadow-raised group-hover/line:opacity-100 group-focus/line:opacity-100 motion-safe:transition-opacity"
              onClick={(e) => {
                e.stopPropagation()
                pick(i, e)
              }}
            >
              +
            </button>
          )
          const opens = !!node.open && commentable(line) && number !== undefined
          const target = opens ? newLineAt(shown, i) : undefined
          const numberLink = (
            <button
              type="button"
              tabIndex={-1}
              aria-label={target === undefined ? undefined : openHint(target)}
              data-open-line={target}
              className="flex shrink-0 cursor-pointer items-start justify-end px-4 text-faint select-none hover:text-accent hover:underline"
              style={numberWidth}
              onClick={(e) => {
                e.stopPropagation()
                openLine(i)
              }}
            >
              {number}
            </button>
          )
          return (
            <div key={i} role="listitem" className="min-w-0">
              <div
                ref={ref}
                data-goto={i === goToRow || undefined}
                className={`group/line relative flex min-w-0 ${TONE[line.kind]} ${i === goToRow ? `shadow-[inset_3px_0_0_var(--accent)] ${line.kind === 'context' ? 'bg-accent/15' : ''}` : ''} ${marked(i) ? 'outline outline-1 -outline-offset-1 outline-accent/50' : ''} ${takes ? 'cursor-pointer hover:brightness-125 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent' : ''}`}
                data-line={i}
                {...(takes && {
                  tabIndex: i === at ? 0 : -1,
                  'aria-label': `${lineName(line)}: ${line.text.slice(1) || 'blank'}`,
                  onClick: (e: MouseEvent) => pick(i, e),
                  onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => keys(i, e),
                  onFocus: () => i !== at && setCursor(i),
                })}
              >
                {node.comment && (
                  <span className="relative w-24 shrink-0" data-comment-gutter>
                    {takes && (i === at ? <Hint text={COMMENT_HINT}>{plus}</Hint> : plus)}
                  </span>
                )}
                {opens ? (
                  i === at && target !== undefined ? <Hint text={openHint(target)}>{numberLink}</Hint> : numberLink
                ) : (
                  <span aria-hidden="true" className="shrink-0 px-4 text-right text-faint select-none" style={numberWidth}>
                    {number ?? ''}
                  </span>
                )}
                <LineCode line={line} painted={painted.get(i)} />
              </div>
              {inline.get(i)?.map((k) => <Problem key={`p${k}`} a={node.annotations![k]!} k={k} node={node} act={act} />)}
              {byEnd.get(i)?.map((c) => <Comment key={c.id} comment={c} node={node} act={act} />)}
              {draft && draft.end === i && node.comment && (
                <CommentBox
                  key={`${draft.start}:${draft.end}`}
                  initial={draft.text}
                  label={draft.start === draft.end ? 'Comment on this line' : 'Comment on these lines'}
                  onChange={(text) => drafts.set(node.key, { ...draft, text })}
                  onSave={(text) => {
                    act({ name: node.comment!, value: { start: draft.start, end: draft.end, text } })
                    done(draft.end)
                  }}
                  onCancel={() => done(draft.end)}
                />
              )}
            </div>
          )
        })}
      </div>
      {elsewhere.length > 0 && (
        <div className="flex flex-col gap-2 border-t py-4" data-problems-elsewhere>
          <span className="px-8 font-sans text-xs text-faint">On other lines of this file</span>
          {elsewhere.map((k) => (
            <Problem key={`p${k}`} a={node.annotations![k]!} k={k} node={node} act={act} at={node.annotations![k]!.line} />
          ))}
        </div>
      )}
      {cut > 0 && (
        <div className="flex flex-wrap items-center gap-x-8 gap-y-4 border-t px-8 py-6 font-sans text-sm text-muted" data-diff-more>
          <span>
            Showing {count(bodyOf(shown))} of {count(bodyOf(lines))} lines
          </span>
          <Button size="small" onClick={() => setLimit(bodyOf(shown) + page)}>
            Show more
          </Button>
        </div>
      )}
    </div>
  )
}
