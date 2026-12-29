import { useId, type ReactNode } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { Chevron, MOTION } from './controls.tsx'
import { ROW_HOVER } from './row-states.ts'
import { Text } from './text-row.tsx'

type InboxRowFrameProps = {
  id: string
  /** Who or what, and one line of what it's about. */
  head: string
  line?: string
  /** At the row's end: how long it has waited, or how far a download is. */
  end?: ReactNode
  open: boolean
  toggle: () => void
  /** The card itself, under the row while it's open. */
  children: ReactNode
}

/**
 * One card as one short row (PATTERNS.md → Inbox rows): who or what, one line cut at a word, and its end. Enter or a
 * click opens it to the card itself; ↑↓ move between the rows (inbox-popup.tsx).
 */
export function InboxRowFrame({ id, head, line, end, open, toggle, children }: InboxRowFrameProps) {
  const panel = useId()
  return (
    <li className="flex min-w-0 flex-col" data-inbox-entry={id}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panel}
        onClick={toggle}
        className={`group flex min-h-32 w-full min-w-0 cursor-default items-center gap-8 rounded px-8 py-6 text-left text-sm transition-colors duration-(--fast) ${ROW_HOVER} ${open ? 'text-text' : ''}`}
        data-inbox-row
        data-open={open || undefined}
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
      <AnimatePresence initial={false}>
        {open && (
          <m.div id={panel} role="region" aria-label={`${head}: ${line ?? ''}`} {...MOTION.collapse} data-inbox-panel={id}>
            <div className="flex flex-col gap-8 pt-4 pb-12 pl-26">{children}</div>
          </m.div>
        )}
      </AnimatePresence>
    </li>
  )
}
