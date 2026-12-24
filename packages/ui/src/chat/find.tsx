// Find in this chat (⌘F, Ctrl+F elsewhere): a small bar over the transcript's top edge. The core searches the chat's
// whole log, so a match in a message that isn't loaded or drawn is found too (the transcript keeps only a few screens
// of a long chat); stepping to one brings its message into view as a search match from ⌘O does (search.tsx's reveal,
// which loads its page first), then marks the match itself. Matches are marked with the CSS Custom Highlight API, so
// the transcript's own nodes are never touched; where a browser lacks it, the bar still finds and scrolls.
import { m, useReducedMotion } from 'motion/react'
import { memo, useCallback, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import type { ClientMessage, CoreMessage, FindHit } from '@kothar/core/shared'
import { Button, Hint, MOTION } from '../controls.tsx'
import { Icon } from '../panel-icons.tsx'
import { revealLater } from '../search.tsx'
import { formatBinding, useShortcuts } from '../shortcuts.ts'
import { viewTo } from './view-owner.ts'

type Results = Omit<Extract<CoreMessage, { type: 'find.results' }>, 'type' | 'id'>

/** How long typing rests before the chat is searched. */
export const FIND_DEBOUNCE_MS = 120
/** The highlights' names: every match, and the one the bar is on (styles.css draws them). */
export const FIND_HIGHLIGHT = 'kothar-find'
export const FIND_CURRENT = 'kothar-find-current'
/** How long after a jump to a message the bar keeps checking that its match is in view (rows load, glides land). */
const SETTLE_MS = 2500
const SETTLE_STEP_MS = 120

// Requests waiting for their answer, by id: the bar that asked takes it.
const waiting = new Map<number, (results: Results) => void>()
let nextId = 1

/** The core's answer to a find, routed to the bar that asked (main.tsx). */
export function findReplied(message: Extract<CoreMessage, { type: 'find.results' }>) {
  const { type: _, id, ...results } = message
  waiting.get(id)?.(results)
  waiting.delete(id)
}

/** The total of matches, and which message (and which match in it) the nth is. */
export function matchAt(hits: readonly FindHit[], n: number): { hit: FindHit; k: number } | undefined {
  let left = n
  for (const hit of hits) {
    if (left < hit.count) return { hit, k: left }
    left -= hit.count
  }
  return undefined
}
export const totalOf = (hits: readonly FindHit[]) => hits.reduce((sum, hit) => sum + hit.count, 0)

/** The index of the first match in the message at hitIndex. */
const firstOf = (hits: readonly FindHit[], hitIndex: number) => hits.slice(0, hitIndex).reduce((sum, hit) => sum + hit.count, 0)

/**
 * Where to start: the match the bar is on if its message still matches, else the newest match at or above the bottom
 * of the view (a chat is read from the bottom up), else the first.
 */
export function startAt(hits: readonly FindHit[], keep: number | undefined, lastInView: number | undefined): number {
  if (!hits.length) return -1
  if (keep !== undefined) {
    const at = hits.findIndex((hit) => hit.entry === keep)
    if (at >= 0) return firstOf(hits, at)
  }
  if (lastInView === undefined) return totalOf(hits) - 1
  const above = hits.findLastIndex((hit) => hit.entry <= lastInView)
  return above < 0 ? 0 : firstOf(hits, above) + hits[above]!.count - 1
}

// What's searched on screen: a message's own text, not its buttons or headings.
const FINDABLE = ':is([data-item-kind="user"],[data-item-kind="text"],[data-item-kind="report"],[data-item-kind="steps"]) :is(.markdown,[data-find-text])'

/** Each place `query` shows in the text under root, case-insensitively, as a Range (matches may cross elements). */
export function rangesIn(root: Element, query: string): Range[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  const doc = root.ownerDocument
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  const starts: number[] = []
  let text = ''
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = (node as Text).data
    if (!value) continue
    nodes.push(node as Text)
    starts.push(text.length)
    text += value
  }
  // Lowercased one character at a time where that keeps its length, so places in it are places in the text.
  const lower = text.toLowerCase().length === text.length ? text.toLowerCase() : [...text].map((c) => (c.toLowerCase().length === c.length ? c.toLowerCase() : c)).join('')
  const nodeAt = (offset: number, end: boolean) => {
    // The last node starting at or before offset (for an end, strictly before, so a range never ends at 0 of the next).
    let i = starts.length - 1
    while (i > 0 && (end ? starts[i]! >= offset : starts[i]! > offset)) i--
    return { node: nodes[i]!, offset: offset - starts[i]! }
  }
  const ranges: Range[] = []
  for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, at + needle.length)) {
    const start = nodeAt(at, false)
    const end = nodeAt(at + needle.length, true)
    const range = doc.createRange()
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)
    ranges.push(range)
  }
  return ranges
}

/** Every match drawn in the transcript, in order. */
export const matchesIn = (content: Element, query: string) => [...content.querySelectorAll(FINDABLE)].flatMap((el) => rangesIn(el, query))

/** The row that draws the message at entry: its own, or the folded steps it's in. Undefined while it isn't drawn. */
export function rowOf(content: Element, entry: number): HTMLElement | undefined {
  const own = content.querySelector<HTMLElement>(`[data-entry="${entry}"]`)
  if (own) return own
  return [...content.querySelectorAll<HTMLElement>('[data-entry-first]')].find(
    (row) => Number(row.dataset.entryFirst) <= entry && entry <= Number(row.dataset.entryLast),
  )
}

/** The newest message whose row starts above the bottom of the view, by its log entry. */
function lastInView(list: HTMLElement, content: HTMLElement): number | undefined {
  const bottom = list.getBoundingClientRect().bottom
  let last: number | undefined
  for (const row of content.querySelectorAll<HTMLElement>('[data-entry],[data-entry-last]')) {
    if (row.getBoundingClientRect().top >= bottom) break
    const entry = Number(row.dataset.entry ?? row.dataset.entryLast)
    if (Number.isFinite(entry)) last = entry
  }
  return last
}

type Highlights = { set: (name: string, highlight: unknown) => void; delete: (name: string) => void }
const highlights = (): Highlights | undefined =>
  typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight === 'function' ? (CSS.highlights as unknown as Highlights) : undefined

function clearMarks() {
  const marks = highlights()
  marks?.delete(FIND_HIGHLIGHT)
  marks?.delete(FIND_CURRENT)
}

/** Whether a range is laid out (a row skipped off screen, content-visibility, has no boxes to measure). */
const laidOut = (rect: DOMRect) => rect.width > 0 || rect.height > 0

type Painted = { query: string; found?: Found; active: number }

/** Marks every match drawn, the current one stronger, and returns the current one's range if it's drawn. */
export function paintMatches(content: HTMLElement | null, { query, found, active }: Painted): Range | undefined {
  if (!content || !found || found.query !== query.trim()) return void clearMarks()
  const all = matchesIn(content, query)
  const at = matchAt(found.hits, active)
  const row = at && rowOf(content, at.hit.entry)
  const inRow = row ? all.filter((range) => row.contains(range.startContainer)) : []
  const current = inRow.length ? inRow[Math.min(at!.k, inRow.length - 1)] : undefined
  const marks = highlights()
  if (marks) {
    const strong = new Highlight(...(current ? [current] : []))
    strong.priority = 1
    marks.set(FIND_HIGHLIGHT, new Highlight(...all.filter((range) => range !== current)))
    marks.set(FIND_CURRENT, strong)
  }
  return current
}

type Props = {
  chatId: string
  connected: boolean
  send: (message: ClientMessage) => void
  listRef: RefObject<HTMLElement | null>
  contentRef: RefObject<HTMLElement | null>
}

type Found = { query: string; hits: FindHit[]; total: number; capped?: boolean }

/** ⌘F's find bar for the open chat, and its key. Keyed by chat with the chat view, so it starts closed in each. */
// Memoized: its props stay the same while a reply streams, and the chat draws again on every chunk.
export const FindInChat = memo(function FindInChat({ chatId, connected, send, listRef, contentRef }: Props) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<Found>()
  const [active, setActive] = useState(-1)
  const reduceMotion = useReducedMotion()
  const input = useRef<HTMLInputElement>(null)
  // What the handlers, the painter and the answers read: the latest of the above, set where they're set.
  const now = useRef<Painted>({ query: '', active: -1 })
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const settle = useRef<ReturnType<typeof setTimeout>>(undefined)

  const paint = () => paintMatches(contentRef.current, now.current)

  /** Scrolls the list so the range shows, centred, unless all of it shows already. False if it can't be measured. */
  const showRange = (range: Range, smooth: boolean) => {
    const list = listRef.current
    if (!list) return false
    const box = range.getBoundingClientRect()
    if (!laidOut(box)) return false
    const view = list.getBoundingClientRect()
    if (box.top >= view.top + 8 && box.bottom <= view.bottom - 8) return true
    const top = list.scrollTop + box.top - view.top - list.clientHeight / 2 + box.height / 2
    viewTo(list, Math.max(0, top), smooth && !reduceMotion)
    return true
  }

  /** Goes to the nth match: marks it, and brings it into view, loading its message's page first if it isn't drawn. */
  const go = (n: number) => {
    now.current = { ...now.current, active: n }
    setActive(n)
    clearTimeout(settle.current)
    const at = now.current.found && matchAt(now.current.found.hits, n)
    const content = contentRef.current
    if (!at || !content) return void paint()
    const current = paint()
    if (current && showRange(current, true)) return
    // Not drawn (or skipped off screen): the chat view brings its message in, as it does a search match, and the bar
    // finds the match once it's drawn and the view has settled there.
    revealLater({ chatId, entry: at.hit.entry, quiet: true })
    const until = performance.now() + SETTLE_MS
    let lastTop = Number.NaN
    const check = () => {
      if (now.current.active !== n) return
      const range = paint()
      const top = listRef.current?.scrollTop
      // Once the view stops moving (a glide landed), the match itself is brought into view if it isn't.
      if (range && top === lastTop && showRange(range, false)) return
      lastTop = top ?? Number.NaN
      if (performance.now() < until) settle.current = setTimeout(check, SETTLE_STEP_MS)
    }
    settle.current = setTimeout(check, SETTLE_STEP_MS)
  }

  const answered = (results: Results) => {
    if (results.query !== now.current.query.trim()) return
    const total = totalOf(results.hits)
    const f: Found = { query: results.query, hits: results.hits, total, ...(results.capped && { capped: true }) }
    const before = now.current.found && matchAt(now.current.found.hits, now.current.active)
    const list = listRef.current
    const content = contentRef.current
    now.current = { ...now.current, found: f }
    setFound(f)
    go(startAt(results.hits, before?.hit.entry, list && content ? lastInView(list, content) : undefined))
  }

  const search = (q: string) => {
    clearTimeout(timer.current)
    const trimmed = q.trim()
    if (!trimmed) {
      now.current = { query: q, active: -1 }
      setFound(undefined)
      setActive(-1)
      return clearMarks()
    }
    timer.current = setTimeout(() => {
      if (!connected) return
      const id = nextId++
      waiting.set(id, answered)
      send({ type: 'find', id, chatId, query: trimmed })
    }, FIND_DEBOUNCE_MS)
  }

  const type = (q: string) => {
    setQuery(q)
    now.current = { ...now.current, query: q }
    search(q)
  }

  const step = (by: 1 | -1) => {
    const total = now.current.found?.total ?? 0
    if (!total) return
    go((now.current.active + by + total) % total)
  }

  const openBar = () => {
    if (open) {
      input.current?.focus()
      input.current?.select()
      return
    }
    setOpen(true)
    // Opened again: the last query is searched again, since the chat may have moved on.
    if (now.current.query.trim()) search(now.current.query)
  }

  const close = (toComposer: boolean) => {
    setOpen(false)
    clearTimeout(timer.current)
    clearTimeout(settle.current)
    clearMarks()
    if (!toComposer) return
    // The Esc that closed the bar is noted by the message box (composer.tsx's escStops), so a quick second Esc there
    // doesn't stop a running reply.
    document.querySelector<HTMLTextAreaElement>('[data-composer] textarea')?.focus()
  }

  useShortcuts({ findInChat: openBar })

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return
    const plain = !e.altKey && !e.metaKey && !e.ctrlKey
    if (e.key === 'Escape' && plain && !e.shiftKey) {
      e.preventDefault()
      e.stopPropagation()
      return close(true)
    }
    if (e.key === 'Enter' && plain) {
      e.preventDefault()
      return step(e.shiftKey ? -1 : 1)
    }
    // The Mac's own keys for the next and previous match.
    if (e.key.toLowerCase() === 'g' && (e.metaKey || e.ctrlKey) && !e.altKey) {
      e.preventDefault()
      step(e.shiftKey ? -1 : 1)
    }
  }

  /** While open, the marks follow the transcript as rows are drawn, loaded, unfolded or let go of. */
  const watch = useCallback(
    (node: HTMLDivElement | null) => {
      const content = contentRef.current
      if (!node || !content || typeof MutationObserver === 'undefined') return
      let frame = 0
      const observer = new MutationObserver(() => {
        frame ||= requestAnimationFrame(() => {
          frame = 0
          paintMatches(contentRef.current, now.current)
        })
      })
      observer.observe(content, { childList: true, subtree: true, characterData: true })
      paintMatches(content, now.current)
      return () => {
        observer.disconnect()
        cancelAnimationFrame(frame)
        clearMarks()
      }
    },
    [contentRef],
  )

  const total = found && found.query === query.trim() ? found.total : undefined
  const count =
    total === undefined ? '' : total === 0 ? 'No matches' : `${Math.max(0, active) + 1} of ${total}${found?.capped ? '+' : ''}`

  return (
    <div className="pointer-events-none relative z-10 h-0 shrink-0 px-24">
      {/* Opened many times a day, like ⌘O: an 80 ms fade in and gone at once (DESIGN.md, Motion). */}
      {open && (
        <m.div
          ref={watch}
          role="search"
          aria-label="Find in this chat"
          data-find-bar
          className="pointer-events-auto absolute top-8 right-24 flex h-36 w-[min(340px,calc(100%-48px))] items-center gap-4 rounded-xl border material pr-6 pl-12 text-muted shadow-floating"
          {...MOTION.menu}
        >
          <Icon icon="search" size={14} />
          <input
            ref={input}
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- opened by ⌘F to type in at once
            autoFocus
            type="text"
            spellCheck={false}
            autoComplete="off"
            value={query}
            placeholder="Find in chat"
            aria-label="Find in this chat"
            aria-describedby="find-count"
            // The bar is the field, as ⌘O's box is: no box of its own inside it.
            className="h-full min-w-[8ch] flex-1 border-0 bg-transparent px-4 text-ui text-text shadow-none outline-none placeholder:text-faint focus:shadow-none"
            onChange={(e) => type(e.target.value)}
            onKeyDown={onKeyDown}
            onFocus={(e) => e.target.select()}
          />
          <span
            id="find-count"
            aria-live="polite"
            className={`shrink-0 text-sm whitespace-nowrap tabular-nums ${total === 0 ? 'text-faint' : 'text-muted'}`}
            data-find-count
          >
            {count}
          </span>
          <span className="mx-4 h-16 w-px shrink-0 bg-border" aria-hidden="true" />
          <FindButton label="Previous match" icon="chevronUp" keys="Shift+Enter" disabled={!total} onClick={() => step(-1)} />
          <FindButton label="Next match" icon="chevronDown" keys="Enter" disabled={!total} onClick={() => step(1)} />
          <FindButton label="Close" icon="close" keys="Escape" onClick={() => close(true)} />
        </m.div>
      )}
    </div>
  )
})

/** An icon button on the bar: its name and keys in its tooltip. The focus stays in the field, so Enter goes on. */
function FindButton({ label, icon, keys, disabled, onClick }: { label: string; icon: string; keys: string; disabled?: boolean; onClick: () => void }) {
  return (
    <Hint
      text={
        <>
          {label}
          <kbd className="ml-6 font-sans text-sm tracking-[0.06em] text-muted">{formatBinding(keys)}</kbd>
        </>
      }
    >
      <Button variant="ghost" size="icon" aria-label={label} disabled={disabled} onMouseDown={(e) => e.preventDefault()} onClick={onClick}>
        <Icon icon={icon} size={14} />
      </Button>
    </Hint>
  )
}
