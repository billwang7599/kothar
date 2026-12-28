// Esc stops the running turn: from the message box (chat/composer.tsx), and in a subagent's own view, which has no box,
// from anywhere that doesn't use the key itself (esc-anywhere.ts). Both leave an Esc meant for something else alone,
// since a turn stopped by accident is worse than a key that does nothing.

/** What Esc leaves alone: an open menu, list, dialog, sheet or peeking sidebar closes on it instead. */
export const ESC_TAKERS = '[role="listbox"], [role="menu"], [role="dialog"], [role="alertdialog"], [data-sheet], [data-peek]'

/** How long after an Esc elsewhere (one that closed a popup) Esc still doesn't stop the turn. */
export const ESC_GUARD_MS = 500

/** Esc stops the turn unless another Esc, meant for something else, came less than ESC_GUARD_MS before it. */
export const escStops = (escElsewhereAt: number, now: number) => now - escElsewhereAt >= ESC_GUARD_MS

type Key = Pick<KeyboardEvent, 'key' | 'altKey' | 'metaKey' | 'ctrlKey' | 'shiftKey'>
export const plainEsc = (e: Key) => e.key === 'Escape' && !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey
