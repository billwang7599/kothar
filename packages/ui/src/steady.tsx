import type { ReactNode } from 'react'

type SteadyProps = {
  /**
   * What else can stand here, as text: its room is kept whatever shows now. Two at most, the longest. Without it, one
   * line of the text around it is kept.
   */
  room?: string | readonly [string, string]
  /** It says how something is going, so a screen reader hears each change. */
  status?: boolean
  /** The room is a small button's, for one that's there only sometimes (Reset to default). */
  button?: boolean
  className?: string
  children?: ReactNode
}

const BUTTON_ROOM = 'before:h-24 before:px-9 before:text-sm'

/**
 * Something that comes and goes (Saving…, Saved, Checking…, a button's other label) in a place that never changes size:
 * the page around it stays still (PATTERNS.md → Passing status). The room is CSS only (steady-room, styles.css): each text in
 * `room` is drawn unseen in the same cell, so nothing is measured and nobody reads it twice.
 */
export function Steady({ room, status, button, className = '', children }: SteadyProps) {
  const [first, second] = typeof room === 'string' ? [room] : (room ?? [])
  return (
    <span
      className={`grid min-h-[1lh] min-w-0 items-center ${first ? 'steady-room' : ''} ${button ? BUTTON_ROOM : ''} ${className}`}
      data-room={first}
      data-room-too={second ?? (first ? '' : undefined)}
      {...(status && { role: 'status', 'aria-live': 'polite' as const })}
    >
      {children !== undefined && children !== null && children !== false && children !== '' && <span className="min-w-0 [grid-area:1/1]">{children}</span>}
    </span>
  )
}
