// Quote: selecting text in the transcript shows a small Quote button above it; clicking adds the text to the message
// box as a quote card above what's typed, to reply to that part. It's sent as a Markdown blockquote before the text.
import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, m, useIsPresent } from 'motion/react'
import { EASE_OUT, Hint, MOTION } from '../controls.tsx'
import { messageRow, revealLater } from '../reveal.ts'
import { Keys } from '../shortcuts-page.tsx'
import { isMac, useBindings, useShortcuts } from '../shortcuts.ts'

// Gap between the selection and the button, and the least the button keeps from the window's edges.
const GAP_PX = 6
const EDGE_PX = 8
// Until the button is measured: roughly its size.
const GUESS = { width: 76, height: 28 }

/**
 * The selected text as a blockquote block: `> ` before every line (a bare `>` on an empty one), then a blank line.
 * Trailing whitespace and blank lines at either end go. No cap on length: the user picked exactly this much, and the
 * message box scrolls, so cutting it would only quote something they didn't mean.
 */
export function quoteBlock(selected: string) {
  const lines = selected
    .replace(/\r\n?/g, '\n')
    .replace(/ /g, ' ')
    .split('\n')
    .map((line) => line.trimEnd())
  while (lines.length && !lines[0]!.trim()) lines.shift()
  while (lines.length && !lines.at(-1)!.trim()) lines.pop()
  if (!lines.length) return ''
  return `${lines.map((line) => (line ? `> ${line}` : '>')).join('\n')}\n\n`
}

/** A quote waiting in the message box: the text picked, and the log entry of the message it came from. */
export type Quote = { text: string; entry?: number }

/** The quote's text as it is sent and compared: what quoteBlock keeps, without the `> ` marks. */
const quoteText = (selected: string) =>
  quoteBlock(selected)
    .replace(/\n\n$/, '')
    .split('\n')
    .map((line) => line.replace(/^> ?/, ''))
    .join('\n')

/**
 * What the agent gets: each quote as its own Markdown blockquote block, then what the user typed. The same format the
 * box used when quotes went into its text, so prompts and the log are unchanged.
 */
export function withQuotes(quotes: readonly Quote[], typed: string) {
  const blocks = quotes.map((q) => quoteBlock(q.text)).join('')
  if (!blocks) return typed
  return typed.trim() ? blocks + typed : blocks.replace(/\n+$/, '')
}

/**
 * A message's leading blockquote blocks, each its own quote, and the text after them. What withQuotes made comes
 * apart again: a sent message shows its quotes as cards, and a message coming back to the box puts them back as cards.
 */
export function splitQuotes(text: string): { quotes: string[]; rest: string } {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const quotes: string[] = []
  let at = 0
  while (at < lines.length) {
    if (!lines[at]!.trim() && quotes.length) {
      at++
      continue
    }
    if (!lines[at]!.startsWith('>')) break
    const block: string[] = []
    while (at < lines.length && lines[at]!.startsWith('>')) block.push(lines[at++]!.replace(/^> ?/, ''))
    const quote = quoteText(block.join('\n'))
    if (quote) quotes.push(quote)
  }
  if (!quotes.length) return { quotes, rest: text }
  return { quotes, rest: lines.slice(at).join('\n') }
}

/** Whether the quote is already among these: the same text once tidied, wherever it came from. */
export const quoted = (quotes: readonly Quote[], text: string) => quotes.some((q) => quoteText(q.text) === quoteText(text))

// Text compared without any whitespace: a selection's line breaks between blocks aren't in the rows' textContent.
const bare = (text: string) => text.replace(/\s+/g, '').toLowerCase()
// Enough of a quote's first line to find the message it came from.
const SNIPPET_CHARS = 60
const snippetOf = (text: string) => bare(quoteText(text).split('\n').find((line) => line.trim()) ?? '').slice(0, SNIPPET_CHARS)

const ROWS = '[data-entry],[data-entry-first]'
const firstEntry = (row: HTMLElement) => Number(row.dataset.entry ?? row.dataset.entryFirst)

/**
 * Scrolls the chat to the message a quote came from and flashes it, if that message is still in the chat with the
 * quote in it. `entry` is where it was when quoted (a card in the box); without one (a sent message's card), it's the
 * nearest message before `before` that holds the quote. A message older than what's loaded is trusted to be there:
 * the chat loads its page first, as for a search hit.
 */
export function showQuoted(chatId: string, quote: string, from: HTMLElement, { entry, before }: { entry?: number; before?: number } = {}) {
  const feed = from.closest('main')?.querySelector<HTMLElement>('[role="feed"]')
  if (!feed) return false
  const snippet = snippetOf(quote)
  if (!snippet) return false
  const holds = (row: HTMLElement | undefined) => !!row && bare(row.textContent ?? '').includes(snippet)
  const rows = [...feed.querySelectorAll<HTMLElement>(ROWS)]
  if (entry !== undefined) {
    const row = messageRow(feed, entry)
    const drawn = row && (row.dataset.entry === String(entry) || (firstEntry(row) <= entry && entry <= Number(row.dataset.entryLast)))
    const older = !rows.length || entry < Math.min(...rows.map(firstEntry))
    if ((drawn && holds(row)) || (!drawn && older)) {
      revealLater({ chatId, entry })
      return true
    }
  }
  const found = rows.filter((row) => (before === undefined || firstEntry(row) < before) && holds(row)).at(-1)
  if (!found) return false
  revealLater({ chatId, entry: firstEntry(found) })
  return true
}

// A quote card's text on one flowing line: the card cuts it to two lines anyway.
const flowing = (text: string) => quoteText(text).replace(/\s*\n\s*/g, ' ')

type CardsProps = {
  quotes: readonly string[]
  /** Shows the message the quote at `index` came from. */
  open: (index: number, from: HTMLElement) => void
  /** Removes the quote at `index`: the message box's cards. A sent message's can't be removed. */
  remove?: (index: number) => void
  /** Where the focus goes once the last card is removed from the keyboard: the message box. */
  leave?: () => void
  className?: string
  /** Each card's room around it: kept inside what folds, so the list closes smoothly as the last card goes. */
  cardClassName?: string
}

/**
 * Quotes as calm cards: a thin accent bar, the quote in muted type cut to two lines. Clicking one shows the message it
 * came from. In the message box each also has an × on hover or focus, and Delete or Backspace removes a focused one;
 * cards come and go with a short fold.
 */
export function QuoteCards({ quotes, open, remove, leave, className = '', cardClassName = '' }: CardsProps) {
  const list = useRef<HTMLUListElement>(null)
  // Cards still folding away stay in the list for a moment, marked as leaving, so they're skipped here.
  const removeAt = (index: number, focusNext: boolean) => {
    const cards = list.current?.querySelectorAll<HTMLElement>('[data-quote-card]:not([data-leaving]) [data-quote-open]')
    const next = cards?.[index + 1] ?? cards?.[index - 1]
    remove?.(index)
    if (focusNext && next) next.focus()
    else leave?.()
  }
  return (
    <ul ref={list} aria-label={quotes.length ? 'Quotes' : undefined} className={`flex min-w-0 flex-col ${className}`} data-quote-cards>
      <AnimatePresence initial={false}>
        {quotes.map((quote, index) => (
          <QuoteCard
            key={remove ? quote : index}
            quote={quote}
            className={cardClassName}
            open={(from) => open(index, from)}
            remove={remove && ((focusNext) => removeAt(index, focusNext))}
          />
        ))}
      </AnimatePresence>
    </ul>
  )
}

type CardProps = {
  quote: string
  className: string
  open: (from: HTMLElement) => void
  remove?: (focusNext: boolean) => void
}

/** One quote card. While it folds away it's inert and marked as leaving. */
function QuoteCard({ quote, className, open, remove }: CardProps) {
  const present = useIsPresent()
  return (
    <m.li
      className="min-w-0"
      {...(remove && MOTION.collapse)}
      transition={{ duration: 0.18, ease: EASE_OUT }}
      data-quote-card
      data-leaving={present ? undefined : ''}
      inert={!present}
    >
      <div className={`group/quote relative min-w-0 ${className}`}>
        <button
          type="button"
          data-quote-open
          className={`flex w-full min-w-0 items-stretch gap-8 rounded-md py-3 pl-4 text-left transition-colors duration-(--fast) ease-(--ease) hover:bg-hover ${remove ? 'pr-26' : 'pr-6'}`}
          aria-keyshortcuts={remove ? 'Delete Backspace' : undefined}
          onClick={(e) => open(e.currentTarget)}
          onKeyDown={(e) => {
            if (!remove || (e.key !== 'Backspace' && e.key !== 'Delete') || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return
            e.preventDefault()
            remove(true)
          }}
        >
          <span aria-hidden="true" className="w-2 shrink-0 rounded-full bg-accent/70" />
          <span className="line-clamp-2 min-w-0 flex-1 text-sm leading-[1.45] text-muted wrap-break-word" data-quote-text>
            <span className="sr-only">Quote: </span>
            {flowing(quote)}
          </span>
        </button>
        {remove && (
          <Hint text="Remove quote">
            <button
              type="button"
              tabIndex={-1}
              aria-label="Remove quote"
              data-quote-remove
              className="absolute top-1/2 right-4 grid size-18 -translate-y-1/2 place-items-center rounded-full text-[13px] leading-none text-muted opacity-0 transition-[opacity,color,background-color] duration-(--fast) ease-(--ease) group-focus-within/quote:opacity-100 group-hover/quote:opacity-100 hover:bg-raised hover:text-text touch-hit [@media(hover:none)]:opacity-100"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => remove(false)}
            >
              ×
            </button>
          </Hint>
        )}
      </div>
    </m.li>
  )
}

type Place = { x: number; y: number; below: boolean }

/** The text selected inside `within` (outside an edit box or a text field), with where it sits; undefined otherwise. */
function selectedIn(within: HTMLElement | null) {
  const selection = typeof window === 'undefined' ? null : window.getSelection()
  if (!within || !selection || selection.isCollapsed || !selection.rangeCount) return undefined
  const { anchorNode, focusNode } = selection
  if (!anchorNode || !focusNode || !within.contains(anchorNode) || !within.contains(focusNode)) return undefined
  const elementOf = (node: Node) => (node instanceof Element ? node : node.parentElement)
  const editing = (node: Node) => !!elementOf(node)?.closest('[data-edit-box],textarea,input,[contenteditable="true"]')
  if (editing(anchorNode) || editing(focusNode)) return undefined
  const text = selection.toString()
  if (!text.trim()) return undefined
  const range = selection.getRangeAt(0)
  const endsOnLink = !!elementOf(range.endContainer)?.closest('[data-file-link]')
  const row = elementOf(anchorNode)?.closest<HTMLElement>('[data-entry],[data-entry-first]')
  const entryText = row?.dataset.entry ?? row?.dataset.entryFirst
  const entry = entryText === undefined || entryText === '' ? undefined : Number(entryText)
  const rects = typeof range.getClientRects === 'function' ? [...range.getClientRects()].filter((r) => r.width || r.height) : []
  const box = typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : undefined
  return { text, entry, first: rects[0] ?? box, last: rects.at(-1) ?? box, box, endsOnLink }
}

const DIALOG = '[role="dialog"], [role="alertdialog"]'
const dialogShown = () => typeof document !== 'undefined' && !!document.querySelector(DIALOG)

const watchDialogs = (changed: () => void) => {
  const observer = new MutationObserver(changed)
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['role'] })
  return () => observer.disconnect()
}
const watchNothing = () => () => {}

/** Whether a dialog or popup is open over the window, watched as they mount into the page while watch is on. */
function useDialogShown(watch: boolean) {
  return useSyncExternalStore(watch ? watchDialogs : watchNothing, () => watch && dialogShown(), () => false)
}

/**
 * Above the selection's first line, centred on it; below its last line when there's no room above, or when asked
 * (a selection ending on a file link, whose hint shows above it). Kept in the window.
 */
export function placeQuote(
  first: { top: number; left: number; width: number },
  last: { bottom: number; left: number; width: number },
  size: { width: number; height: number },
  view: { top: number; width: number; height: number },
  preferBelow = false,
): Place {
  const roomBelow = last.bottom + GAP_PX + size.height <= view.height - EDGE_PX
  const below = (preferBelow && roomBelow) || first.top - GAP_PX - size.height < view.top + EDGE_PX
  const line = below ? last : first
  const half = size.width / 2
  const x = Math.min(Math.max(line.left + line.width / 2, EDGE_PX + half), view.width - EDGE_PX - half)
  const y = below ? Math.min(last.bottom + GAP_PX, view.height - EDGE_PX - size.height) : first.top - GAP_PX - size.height
  return { x, y, below }
}

function QuoteIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M3 9.2C3 6.6 4.4 4.6 6.6 3.8l.5 1c-1.3.6-2 1.6-2.2 2.9H6.7V12H3zm6.3 0c0-2.6 1.4-4.6 3.6-5.4l.5 1c-1.3.6-2 1.6-2.2 2.9H13V12H9.3z" />
    </svg>
  )
}

type Props = {
  /** The transcript's scrolling list: only text selected inside it is quoted, and the button hides when the
   * selection scrolls out of it. */
  within: RefObject<HTMLElement | null>
  /** False while the message box can't take text (disconnected, archived): no button. */
  enabled: boolean
  /** Adds the quote to the message box. */
  quote: (quote: Quote) => void
}

/**
 * The floating Quote button, and the Quote shortcut while it shows. Lives in a portal, fixed to the window, so the
 * transcript's transforms can't move it. Hidden while a dialog or popup is open.
 */
export const QuoteSelection = memo(function QuoteSelection({ within, enabled, quote }: Props) {
  const [found, setFound] = useState<ReturnType<typeof selectedIn>>()
  const [size, setSize] = useState(GUESS)
  const pressing = useRef(false)
  // Escape hides the button for the selection it was shown for; selecting anything else brings it back.
  const dismissed = useRef<string | undefined>(undefined)
  const button = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!enabled) return
    // Whether the button was last shown, so scrolling with nothing selected costs nothing: reading the selection makes
    // the browser lay the page out there and then, and a streaming reply has changed it since the last frame.
    let showing = false
    const show = (now: ReturnType<typeof selectedIn>) => {
      showing = !!now
      setFound(now)
    }
    const look = () => {
      if (pressing.current) return show(undefined)
      const now = selectedIn(within.current)
      if (!now) dismissed.current = undefined
      show(now && dismissed.current !== now.text ? now : undefined)
    }
    // Scrolling the transcript moves the selection: the button follows it, once a frame, and only while it shows.
    let frame = 0
    const scrolled = () => {
      if (!showing || frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        look()
      })
    }
    // While the mouse drags a selection out, the button waits for the mouse to come up.
    const down = (e: MouseEvent) => {
      if (button.current?.contains(e.target as Node)) return
      pressing.current = true
      dismissed.current = undefined
      show(undefined)
    }
    const up = () => {
      pressing.current = false
      // After the browser settles the selection a click makes (a click inside it collapses it only after mouseup).
      setTimeout(look)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const now = selectedIn(within.current)
      if (!now) return
      dismissed.current = now.text
      show(undefined)
    }
    document.addEventListener('selectionchange', look)
    document.addEventListener('mousedown', down, true)
    document.addEventListener('mouseup', up, true)
    document.addEventListener('keydown', key)
    document.addEventListener('scroll', scrolled, true)
    // Resizing the window moves the selection too.
    window.addEventListener('resize', look)
    return () => {
      document.removeEventListener('selectionchange', look)
      document.removeEventListener('mousedown', down, true)
      document.removeEventListener('mouseup', up, true)
      document.removeEventListener('keydown', key)
      document.removeEventListener('scroll', scrolled, true)
      window.removeEventListener('resize', look)
      cancelAnimationFrame(frame)
    }
  }, [within, enabled])

  useLayoutEffect(() => {
    const node = button.current
    if (!found || !node || !node.offsetWidth) return
    if (node.offsetWidth !== size.width || node.offsetHeight !== size.height) {
      setSize({ width: node.offsetWidth, height: node.offsetHeight })
    }
  }, [found, size])

  // Measured only with a selection to place the button by: the chat draws again on every streamed chunk, and reading
  // the list's box there made the browser lay out the whole page mid-script, once a chunk, for a button not shown.
  const list = found ? within.current?.getBoundingClientRect() : undefined
  const view = { top: list?.top ?? 0, bottom: list?.bottom ?? window.innerHeight }
  // The selection scrolled out of the transcript: no button until it's back.
  const outOfView = !!(found?.box && list && list.height && (found.box.bottom < view.top || found.box.top > view.bottom))
  const covered = useDialogShown(!!(enabled && found))
  const shown = enabled && found && !outOfView && !covered
  const place =
    shown && found.first && found.last
      ? placeQuote(found.first, found.last, size, { top: view.top, width: window.innerWidth, height: window.innerHeight }, found.endsOnLink)
      : { x: EDGE_PX + size.width / 2, y: EDGE_PX, below: false }
  const keys = useBindings().quote ?? null
  const quoteNow = () => {
    const now = selectedIn(within.current) ?? found
    setFound(undefined)
    window.getSelection()?.removeAllRanges()
    if (now?.text) quote({ text: now.text, ...(now.entry !== undefined && Number.isFinite(now.entry) && { entry: now.entry }) })
  }
  useShortcuts({ quote: shown ? quoteNow : undefined })

  // It fades in but goes at once: it never lingers over text the user has moved on to.
  return createPortal(
    shown && (
      <m.button
        ref={button}
        type="button"
        className="fixed z-40 flex h-28 -translate-x-1/2 items-center gap-6 rounded border bg-elevated px-8 text-sm text-text shadow-floating hover:bg-hover"
        style={{ left: place.x, top: place.y }}
        data-quote-selection
        data-below={place.below || undefined}
        // Keeps the selection (and the focus) where they are, so the click still has the text.
        onMouseDown={(e) => e.preventDefault()}
        aria-keyshortcuts={keys ? keys.replace('Mod', isMac() ? 'Meta' : 'Control') : undefined}
        onClick={quoteNow}
        initial={MOTION.pop.initial}
        animate={MOTION.pop.animate}
      >
        <QuoteIcon />
        Quote
        {keys && <Keys binding={keys} />}
      </m.button>
    ),
    document.body,
  )
})
