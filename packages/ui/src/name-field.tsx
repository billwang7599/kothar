// Kothar's one way to rename something in place (PATTERNS.md → Renaming), as Finder does: the row's name turns into
// this field where it stood. Spaces in the sidebar, every extension list row with `rename` and every
// extension heading with `rename` (a popup's open note or artifact) use it.
//
// - It starts from the ⋯'s or right-click's Rename, F2 on the row, or a double-click on a space (renameKeys).
// - It opens focused with its text selected, so typing replaces the name.
// - Enter or clicking away saves; Esc puts the name back. Saving an unchanged name, or an empty one where a name is
//   needed, saves nothing.
// - Enter while an input method is composing (Japanese, Chinese) finishes the composition, not the rename.
// - Its keys stay in it: they never move the row, jump to it or close the popup around it.
import type { KeyboardEvent, MouseEvent } from 'react'
import { createContext, useRef } from 'react'

/**
 * A panel's renamable headings (ExtensionView 'heading' with rename): which one's field is open, by its rename action,
 * and how a menu or Actions entry with that rename (ExtensionMenuItem) opens it. Given around each extension view.
 */
export type HeadingRename = { open?: string; start: (action: string) => void; stop: () => void }
export const HeadingRenameContext = createContext<HeadingRename | undefined>(undefined)

/** The longest name any renamable thing takes. */
export const NAME_MAX = 200

type NameFieldProps = {
  /** What screen readers hear: "Rename website". */
  label: string
  /** The name as it is now; the field opens with it, selected. */
  initial: string
  /** Shown greyed while the field is empty (an extension row's own words). */
  placeholder?: string
  /**
   * Called with the name trimmed when it's saved and differs from initial. false: it can't be saved now, so the field
   * stays with what's typed, to save later.
   */
  done: (name: string) => void | false
  /** Called once when it closes without saving: Esc, or nothing changed. */
  cancel: () => void
  /** Whether an empty name saves (an extension row goes back to its own words) rather than cancelling. */
  emptySaves?: boolean
  className?: string
  data?: Record<`data-${string}`, string | undefined>
}

// Only as the field opens (one function, so React calls it once): one left open while the user types elsewhere never takes
// the cursor back when its row is drawn again.
const takeCursor = (el: HTMLInputElement | null) => {
  if (!el || el === document.activeElement) return
  el.focus({ preventScroll: true })
  el.select()
}

/** The field itself: a quiet input, as tall as a row's name, that sits where the name was. */
export function NameField({ label, initial, placeholder, done, cancel, emptySaves, className = '', data }: NameFieldProps) {
  // Closed once: Enter or Esc unmounts the field, and the blur that follows mustn't act again.
  const finished = useRef(false)
  const finish = (value: string | null) => {
    if (finished.current) return
    finished.current = true
    const name = value?.trim()
    if (name === undefined || name === initial.trim() || (!name && !emptySaves)) cancel()
    else if (done(name) === false) finished.current = false
  }
  return (
    <input
      type="text"
      aria-label={label}
      defaultValue={initial}
      placeholder={placeholder}
      spellCheck={false}
      autoComplete="off"
      maxLength={NAME_MAX}
      className={`field-in h-24 min-w-0 flex-1 rounded px-4 text-sm focus:border-accent ${className}`}
      data-name-field
      {...data}
      ref={takeCursor}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault()
          finish(e.currentTarget.value)
        } else if (e.key === 'Escape') {
          e.preventDefault()
          finish(null)
        }
      }}
      // Clicks stay in the field too, so the row under it doesn't open or start a drag.
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onBlur={(e) => finish(e.currentTarget.value)}
    />
  )
}

/**
 * What starts a rename from the row itself: F2 while the row has focus, and a double-click where a row's click only
 * selects it (a space). Rows whose click acts (a bookmark's jumps) leave doubleClick off, so a
 * double-click never renames after the first click did something. onKeyDown passes any other key on to the row's own
 * handler (its ⌥↑ / ⌥↓ moves). The row should say F2 in its aria-keyshortcuts.
 */
export function renameKeys<T extends HTMLElement>(start: () => void, onKeyDown?: (e: KeyboardEvent<T>) => void, doubleClick = false) {
  return {
    ...(doubleClick && {
      onDoubleClick: (e: MouseEvent<T>) => {
        e.preventDefault()
        start()
      },
    }),
    onKeyDown: (e: KeyboardEvent<T>) => {
      if (e.key === 'F2' && !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
        e.preventDefault()
        start()
        return
      }
      onKeyDown?.(e)
    },
  }
}
