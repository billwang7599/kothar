import { useCallback, useId, useRef, type ReactNode } from 'react'
import { AnimatePresence, frame, m, useIsPresent } from 'motion/react'
import { Chevron, MOTION } from './controls.tsx'
import { useRowLit } from './inbox-face.tsx'
import { keepPlace } from './inbox-place.ts'
import { ROW_HOVER } from './row-states.ts'
import { Text } from './text-row.tsx'

type InboxRowFrameProps = {
  id: string
  /** The space it's about, by id: data-inbox-of on the row, to find a space's rows by. */
  space?: string
  /** Who or what, and one line of what it's about. */
  head: string
  line?: ReactNode
  /** At the row's end: how long it has waited, or how far a download is. */
  end?: ReactNode
  open: boolean
  toggle: () => void
  /** It opened by itself, not by the user: the view stays where it is. */
  still?: boolean
  /** It's dealt with: one line that says how ("Approved"), for `linger` ms and then `gone`. Its card folds away under it. */
  folded?: Folded
  /** The card itself, under the row while it's open. */
  children: ReactNode
}

// Opens and closes as every fold does, but clipped rather than `hidden`, which would make the panel a scroller of its own:
// what sticks to the Inbox's bottom inside it (ReplyBox) would then jump there only once the row had opened.
const { initial, animate, exit } = MOTION.collapse
const PANEL = { initial: { ...initial, overflow: 'clip' }, animate: { ...animate, overflow: 'clip' }, exit: { ...exit, overflow: 'clip' } }

/** On its way out, everything under it follows as it folds. At rest nothing is clipped: what sticks inside must stick. */
export const LEAVES = { initial: false, animate: { height: 'auto', opacity: 1, overflow: 'visible' }, exit: PANEL.exit, onUpdate: keepPlace } as const

/** n: which time it folded, as a card can come back and go again before its last line left. */
export type Folded = { words: string; n: number; linger: number; gone: () => void }

function FoldedLine({ id, head, folded: { words, linger, gone } }: { id?: string; head: string; folded: Folded }) {
  const timed = useRef(gone)
  const wait = useCallback((line: HTMLElement | null) => {
    if (!line) return
    const timer = setTimeout(() => timed.current(), linger)
    return () => clearTimeout(timer)
  }, [linger])
  return (
    <div ref={wait} className="flex min-h-32 min-w-0 items-center gap-8 px-8 py-6 text-sm text-muted" role={id && 'status'} data-inbox-folded={id}>
      <strong className="shrink-0 font-semibold text-text">{words}</strong>
      <Text kind="preview">{head}</Text>
    </div>
  )
}

/**
 * One card as one short row (PATTERNS.md → Inbox rows): who or what, one line cut at a word, and its end. Enter or a
 * click opens it to the card itself; ↑↓ move between the rows (inbox-list.tsx).
 */
export function InboxRowFrame({ id, space, head, line, end, open, toggle, still, folded, children }: InboxRowFrameProps) {
  // Leaving, or answered: nothing in it can be pressed or found any more.
  const present = useIsPresent()
  const here = present && !folded
  const panel = useId()
  const lit = useRowLit(space)
  const row = useRef<HTMLLIElement>(null)
  // A row opening near the bottom comes into view as it grows: all of it, or from its name when it's taller than that.
  // The one closing for it moves it too, so that one keeps it in view as well; one that only closes moves nothing.
  const follow = () => {
    const list = row.current?.closest('[data-inbox]')
    const opened = list?.querySelector('[data-inbox-row][aria-expanded="true"]')?.closest('li')
    // `nearest` leaves a row that sticks out at both ends where it is, its name out of view.
    // The message box pinned over the rows (inbox.css) takes some of the view.
    const room = list && opened ? list.clientHeight - (parseFloat(getComputedStyle(opened).scrollMarginTop) || 0) : 0
    if (opened) opened.scrollIntoView?.({ block: opened.offsetHeight > room ? 'start' : 'nearest' })
  }
  // Motion says so before it draws the step.
  const drawn = still ? undefined : () => frame.postRender(follow)
  return (
    <m.li {...LEAVES} ref={row} className="min-w-0" inert={!present} data-inbox-entry={here ? id : undefined} data-inbox-of={here ? space : undefined}>
      {folded ? (
        <FoldedLine key={folded.n} id={present ? id : undefined} head={head} folded={folded} />
      ) : (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panel}
          onClick={toggle}
          className={`group flex min-h-32 w-full min-w-0 cursor-default items-center gap-8 rounded px-8 py-6 text-left text-sm transition-colors duration-(--fast) ${ROW_HOVER} ${lit ? 'bg-raised/50' : ''} ${open ? 'text-text' : ''}`}
          data-inbox-row={here ? '' : undefined}
          data-open={(here && open) || undefined}
          data-lit={lit || undefined}
        >
          <Chevron />
          <span className="max-w-3/5 min-w-[min(12ch,40%)] shrink-0 font-semibold wrap-break-word" data-inbox-head>
            {head}
          </span>
          {line && <span className="sr-only">,</span>}
          {/* One line that fills the row before it's cut: cut between words, a command ended at its first long path ("Run
              cd…"), leaving out the very thing being approved. */}
          <span className="min-w-0 flex-1 basis-0" data-inbox-line>
            <Text kind="preview" className="text-muted">
              {line}
            </Text>
          </span>
          {end}
        </button>
      )}
      <AnimatePresence initial={false}>
        {open && !folded && (
          <m.div id={panel} role="region" aria-label={typeof line === 'string' ? `${head}: ${line}` : head} {...PANEL} onUpdate={drawn} onAnimationComplete={drawn} data-inbox-panel={id}>
            <PanelBody>{children}</PanelBody>
          </m.div>
        )}
      </AnimatePresence>
      <div className="h-2" />
    </m.li>
  )
}

// Folding shut, its buttons and box are out of reach at once.
const PanelBody = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-col gap-8 pt-4 pb-12 pl-26" inert={!useIsPresent()}>
    {children}
  </div>
)
