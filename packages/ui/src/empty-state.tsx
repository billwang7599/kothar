// One empty state for the app (PATTERNS.md → Empty states, DESIGN.md → Empty states): a small glyph on a lifted tile,
// one line saying what's missing, at most one quiet line saying what will show up, then whatever fills it (one button,
// a few starters, the keys worth knowing). Centred in the space it fills, and it rises in once as it first shows. An
// empty chat leaves the glyph out (and a space's, the title too): the message box under it is what fills it.
import type { ReactNode } from 'react'
import { Icon } from './panel-icons.tsx'
import { KEY_CAP } from './key-hints.tsx'
import { formatBinding, useBindings } from './shortcuts.ts'
import { BY_FINGER } from './layout.ts'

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
      {title && <strong className="text-body font-semibold text-pretty wrap-break-word text-text">{title}</strong>}
      {line && <p className="text-pretty">{line}</p>}
      {children}
    </div>
  )
}

/**
 * A shortcut's live keys (remapped ones as remapped) as a quiet key cap and what it does, for an empty state: "⇧⌘I
 * opens this from anywhere". Nothing when the action has no keys.
 */
export function EmptyKey({ id, does, className = '' }: { id: string; does: string; className?: string }) {
  const binding = useBindings()[id]
  // A touch screen has no keys to press.
  if (!binding || BY_FINGER) return null
  return (
    <span className={`flex items-baseline gap-6 text-sm text-faint ${className}`} data-empty-key={id}>
      <kbd className={KEY_CAP}>{formatBinding(binding)}</kbd>
      <span>{does}</span>
    </span>
  )
}
