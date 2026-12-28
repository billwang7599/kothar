// Key hints: a quiet row of the shortcuts a new user should know, shown where they start (an empty chat).
// Every label comes from the live keymap (shortcuts.ts), so a remapped key shows as remapped and an action without keys
// is left out. Each hint is a button that does what its keys do.
import { Hint } from './controls.tsx'
import { formatBinding, runShortcut, useBindings } from './shortcuts.ts'

type KeyHint = { id: string; label: string; hint?: string }

/** The app's own actions, most useful first. */
const CORE_HINTS: KeyHint[] = [
  {
    id: 'commandPalette',
    label: 'Commands',
    hint: 'Opens any panel, setting or action, including panels whose icon is hidden, such as Activity',
  },
  { id: 'search', label: 'Search chats' },
  { id: 'newSpace', label: 'New space' },
]
const SHORTCUTS_HINT: KeyHint = { id: 'shortcuts', label: 'All shortcuts', hint: 'Every shortcut, remappable' }

/**
 * The hints to show for these bindings: the core actions, then the full list, four at most (two rows of two at most).
 * Extension panels' keys are left to the full list and the palette. Actions without keys are dropped.
 */
function keyHints(keys: Record<string, string | null>): (KeyHint & { keys: string })[] {
  return [...CORE_HINTS, SHORTCUTS_HINT].flatMap((h) => {
    const binding = keys[h.id]
    return binding ? [{ ...h, keys: formatBinding(binding) }] : []
  })
}

/** max: at most this many, most useful first (an empty chat shows only the palette, which reaches the rest). */
export function KeyHints({ className = '', align = 'center', max = 4 }: { className?: string; align?: 'center' | 'start'; max?: number }) {
  const hints = keyHints(useBindings()).slice(0, max)
  if (!hints.length) return null
  // Four don't fit on one line in an empty state's column, and wrapping left the last alone on a second line: two
  // even rows of two instead, each column starting in line. Fewer stay one row.
  const layout = hints.length === 4 ? 'grid grid-cols-[repeat(2,auto)] justify-items-start' : 'flex flex-wrap'
  return (
    <ul
      aria-label="Keyboard shortcuts"
      className={`${layout} ${align === 'center' ? 'justify-center' : 'justify-start'} gap-x-12 gap-y-4 text-sm text-faint ${className}`}
      data-key-hints
      data-key-grid={hints.length === 4 || undefined}
    >
      {hints.map((h) => {
        const button = (
          <button
            type="button"
            className="flex items-baseline gap-4 rounded-sm hover:text-muted focus-visible:text-muted"
            onClick={() => runShortcut(h.id)}
          >
            <kbd className="font-sans tracking-[0.06em] text-muted">{h.keys}</kbd>
            <span>{h.label}</span>
          </button>
        )
        return (
          <li key={h.id} data-key-hint={h.id}>
            {h.hint ? <Hint text={h.hint}>{button}</Hint> : button}
          </li>
        )
      })}
    </ul>
  )
}

/** A key cap: a quiet lifted cap on the surface it sits on (DESIGN.md → Key caps). Text size comes from the caller. */
export const KEY_CAP = 'rounded-sm border bg-elevated px-4 font-sans tracking-[0.06em] text-muted shadow-raised'

/** One key a list takes and what it does there, for the line under it. label: what a screen reader says for the cap. */
export type ListKey = { keys: string; does: string; label?: string }

/** The keys every list that's moved through by keys takes: ⌘O's search, ⌘P's commands and an Actions list. */
export const LIST_KEYS: readonly ListKey[] = [
  { keys: '↑↓', does: 'Navigate', label: 'Up and down arrows' },
  { keys: 'Enter', does: 'Select' },
  { keys: 'Esc', does: 'Close' },
]

/**
 * The quiet line under a keyboard list saying how it's worked: "↑↓ Navigate · Enter Select · Esc Close", in key caps.
 * One component, so the palettes and the Actions list say it alike; pass only the keys the list really takes, and
 * never one the list shows elsewhere already. It's plain text, not buttons: the keys are the way in.
 */
export function ListKeyHints({ keys = LIST_KEYS, className = '' }: { keys?: readonly ListKey[]; className?: string }) {
  return (
    <p className={`text-xs text-faint select-none ${className}`} data-list-keys>
      {/* Each key brings the dot before it, and the row starts one dot's room further left, clipped there: so whichever
          key starts a line, the first or one that wrapped, shows none. */}
      <span className="block overflow-x-clip">
        <span className="-ml-20 flex flex-wrap items-center gap-y-4">
          {keys.map((k, i) => (
            <span key={k.keys} className="flex items-center gap-4 whitespace-nowrap" data-list-key={k.does}>
              <span aria-hidden="true" className="-mr-4 w-20 text-center">
                {i > 0 && '·'}
              </span>
              <kbd className={`${KEY_CAP} text-2xs`} aria-label={k.label}>
                {k.keys}
              </kbd>
              <span>{k.does}</span>
            </span>
          ))}
        </span>
      </span>
    </p>
  )
}
