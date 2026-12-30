// Key hints: the palette's key in an empty chat, a key cap, and the line under a keyboard list saying how it's worked.
import { Hint } from './controls.tsx'
import { formatBinding, runShortcut, useBindings } from './shortcuts.ts'

/**
 * The one key a new user should know, under a space's empty chat: the palette, which reaches everything else. From the
 * live keymap, so a remapped key shows as remapped, and nothing without one (or on a touch screen: touch.css). A click
 * does what the key does.
 */
export function PaletteHint() {
  const keys = useBindings().commandPalette
  if (!keys) return null
  return (
    <div className="mt-4 text-sm text-faint" data-key-hint="commandPalette">
      <Hint text="Opens any panel, setting or action">
        <button
          type="button"
          className="flex items-baseline gap-4 rounded-sm hover:text-muted focus-visible:text-muted"
          onClick={() => runShortcut('commandPalette')}
        >
          <kbd className="font-sans tracking-[0.06em] text-muted">{formatBinding(keys)}</kbd>
          <span>Commands</span>
        </button>
      </Hint>
    </div>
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
