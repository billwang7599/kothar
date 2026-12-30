// One empty state for the app (PATTERNS.md → Empty states, DESIGN.md → Empty states): a small glyph on a lifted tile,
// one line saying what's missing, at most one quiet line saying what will show up, then whatever fills it (one button or
// a few starters). Centred in the space it fills, and it rises in once as it first shows. An
// empty chat leaves the glyph out: the message box under it is what fills it.
import type { ReactNode } from 'react'
import { Icon } from './panel-icons.tsx'

type EmptyStateProps = {
  /** One of Kothar's icons (panel-icons.tsx), drawn at 20 px on its tile. None: no tile (an empty chat). */
  icon?: string
  title?: ReactNode
  /** What will show up here, or how it fills. */
  line?: ReactNode
  /** The one action, starters or key hints, under the words. */
  children?: ReactNode
  className?: string
  /** The view's own marker (data-empty-chat…), for tests and screenshots. */
  data?: string
}

export function EmptyState({ icon, title, line, children, className = '', data }: EmptyStateProps) {
  return (
    <div
      className={`empty-rise m-auto flex max-w-480 min-w-0 flex-col items-center gap-4 p-24 text-center text-muted ${className}`}
      data-empty-state
      {...(data && { [`data-${data}`]: '' })}
    >
      {/* The glyph: a lifted tile, the same height as a card (DESIGN.md → Surfaces), so the view isn't a line in a void. */}
      {icon && (
        <span aria-hidden="true" className="mb-12 grid size-44 shrink-0 place-items-center rounded-xl border bg-elevated text-muted shadow-raised">
          <Icon icon={icon} size={20} />
        </span>
      )}
      {title && <strong className="max-w-full text-body font-semibold text-pretty wrap-break-word text-text">{title}</strong>}
      {line && <p className="text-pretty">{line}</p>}
      {children}
    </div>
  )
}
