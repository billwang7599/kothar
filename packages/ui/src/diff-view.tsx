import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import type { ExtensionAction, ExtensionDiffComment, ExtensionView } from '@kothar/extension-api'
import { Button, Hint } from './controls.tsx'

/**
 * An extension's diff view (ExtensionView 'diff'): a unified diff, its lines numbered from the hunk headers and wrapped
 * so it never scrolls sideways, with comments the user writes on a line or a range of lines. The extension keeps the
 * comments; this keeps only the one being written.
 *
 * From the keyboard the diff is one tab stop: ↑ and ↓ move between lines, Shift+↑/↓ takes a range, and C or Enter
 * starts a comment on it. Esc drops the range, or the comment being written, before it closes a popup. With a mouse,
 * a line's gutter + (or the line itself) starts one, and Shift-click takes the lines between. A long diff shows its
 * first maxLines and pages in the rest. git's header lines fold into one plain line per file.
 */
type DiffNode = Extract<ExtensionView, { type: 'diff' }>
type Act = (action: ExtensionAction) => void

export type DiffLine = { text: string; kind: 'meta' | 'hunk' | 'add' | 'del' | 'context'; old?: number; new?: number }

const MAX_DIFF_LINES = 800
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

/**
 * git's header lines for one file (diff --git, index, ---, +++, new file mode…), said in plain words, or undefined when
 * there's nothing to say (a plain edit). named: say which file, for a diff of more than one.
 */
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

// Each file's run of header lines: the index of its first line with what to say there (or undefined), and every index
// it hides. A "\ No newline at end of file" inside a hunk isn't a header and stays.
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
      {comment.label && <span className="min-w-0 truncate text-xs text-faint" title={comment.label}>{comment.label}</span>}
      <p className="min-w-0 whitespace-pre-wrap wrap-anywhere">{comment.text}</p>
      {(node.comment || node.remove) && (
        <div className="flex items-center gap-4">
          {node.comment && (
            <Button size="small" variant="ghost" onClick={() => setEditing(true)}>
              Edit
            </Button>
          )}
          {node.remove && (
            <Button size="small" variant="ghost" onClick={() => act({ name: node.remove!, value: comment.id })}>
              Delete
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

const COMMENT_HINT = 'Comment on this line (C). Shift-click another, or Shift+↑/↓, to take the lines between.'

export function DiffView({ node, act }: { node: DiffNode; act: Act }) {
  const lines = diffLines(node.text)
  const page = node.maxLines ?? MAX_DIFF_LINES
  const [limit, setLimit] = useState(page)
  const [draft, setDraftState] = useState<Draft | undefined>(() => drafts.get(node.key))
  // Shift-click's other end.
  const [anchor, setAnchor] = useState<number>()
  // The keyboard's line (the diff's one tab stop), and the other end of a Shift+↑/↓ range.
  const [cursor, setCursor] = useState<number>()
  const [range, setRange] = useState<number>()
  const [keyed, setKeyed] = useState(node.key)
  if (keyed !== node.key) {
    setKeyed(node.key)
    setDraftState(drafts.get(node.key))
    setAnchor(undefined)
    setCursor(undefined)
    setRange(undefined)
    setLimit(page)
  }
  // A comment or a draft further down than a page shows its lines, rather than hiding under "Show more".
  const reach = Math.max(-1, draft?.end ?? -1, ...(node.comments ?? []).map((c) => c.end ?? -1))
  // A page is counted in the diff's own lines (added, removed, unchanged), not git's headers, so the numbers match the
  // file: the page ends after the limit-th of them.
  let end = lines.length
  for (let i = 0, body = 0; i < lines.length; i++) if (commentable(lines[i]!) && ++body === limit) {
    end = i + 1
    break
  }
  const shown = lines.slice(0, Math.max(end, reach + 1))
  const cut = lines.length - shown.length
  const bodyOf = (some: DiffLine[]) => some.filter(commentable).length
  const { said, hidden } = headers(shown)
  const can = (i: number) => !!node.comment && !!shown[i] && commentable(shown[i]!)
  const first = shown.findIndex((_, i) => can(i))
  const at = cursor !== undefined && can(cursor) ? cursor : first

  const rows = useRef(new Map<number, HTMLDivElement>())
  const box = useRef<HTMLDivElement>(null)
  // The line to focus once it's drawn (after a move, or after a comment box closes).
  const focusing = useRef<number>(undefined)
  useEffect(() => {
    if (focusing.current === undefined) return
    rows.current.get(focusing.current)?.focus()
    focusing.current = undefined
  })
  const setFocusing = (i: number) => {
    focusing.current = i
    rows.current.get(i)?.focus()
  }
  // Esc in a comment box, or with a range taken, cancels that and keeps the popup open: Radix's dialog listens on the
  // document in the capture phase, so this marks the key first, from the window.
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
  // The next line that takes a comment, from i in this direction, or i itself at either end.
  const step = (i: number, by: 1 | -1) => {
    for (let next = i + by; next >= 0 && next < shown.length; next += by) if (can(next)) return next
    return i
  }
  const keys = (i: number, e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey) return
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
  const count = (n: number) => n.toLocaleString('en-US')
  return (
    <div
      ref={box}
      className={`scroll-inset scroll-inset-tight flex min-w-0 flex-col overflow-x-hidden overflow-y-auto rounded border bg-bg font-mono text-xs leading-[1.5] ${node.fill ? 'min-h-0 flex-1' : 'max-h-480'}`}
      data-diff={node.key}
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
          if (hidden.has(i)) {
            const text = said.get(i)
            return text ? (
              <div key={i} role="listitem" className="min-w-0 truncate px-8 py-2 font-sans text-faint" title={text} data-header={i}>
                {text}
              </div>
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
          return (
            <div key={i} role="listitem" className="min-w-0">
              <div
                ref={(el) => {
                  if (el) rows.current.set(i, el)
                  else rows.current.delete(i)
                }}
                className={`group/line relative flex min-w-0 ${TONE[line.kind]} ${marked(i) ? 'outline outline-1 -outline-offset-1 outline-accent/50' : ''} ${takes ? 'cursor-pointer hover:brightness-125 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent' : ''}`}
                data-line={i}
                {...(takes && {
                  tabIndex: i === at ? 0 : -1,
                  'aria-label': `${lineName(line)}: ${line.text.slice(1) || 'blank'}`,
                  onClick: (e: MouseEvent) => pick(i, e),
                  onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => keys(i, e),
                  onFocus: () => i !== at && setCursor(i),
                })}
              >
                {takes && (i === at ? <Hint text={COMMENT_HINT}>{plus}</Hint> : plus)}
                <span aria-hidden="true" className="shrink-0 px-4 text-right text-faint select-none" style={{ width: `max(${gutter + 1}ch, 24px)` }}>
                  {number ?? ''}
                </span>
                <span className="min-w-0 flex-1 pr-8 whitespace-pre-wrap break-all">{line.text || ' '}</span>
              </div>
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
