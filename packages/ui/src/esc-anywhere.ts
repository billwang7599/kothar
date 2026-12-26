// Esc in a view with no message box, a subagent's own (chat/above-composer.tsx WorkerBar). Loaded with the first such view,
// so opening the window doesn't pay for it.
import { ESC_TAKERS, escStops, plainEsc } from './esc-stops.ts'

/** Also open and closed by Esc, though not from the message box: the find bar, the Quote button, a panel filling the chat. */
const ALSO_TAKES = `${ESC_TAKERS}, [data-find-bar], [data-quote-selection], [data-dock][data-wide]:not([data-hidden])`

/** Where Esc is the place's own: a field being typed in, an extension's panel or card, a list of changes. */
const OWN_ESC =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), iframe, webview, [role="tabpanel"], [data-dock], [data-note-view], [data-changes-list]'

/**
 * Hears Esc anywhere in the window, for a view with no message box, and stops the turn when nothing else could want the
 * key. What's open is looked at before anything hears it (capture), as it may close on this very press; whether something
 * took it, once everything has (bubble). Any Esc in the last ESC_GUARD_MS keeps the next from stopping, and so does the
 * key held down. stop: false when nothing runs. Returns the way to stop listening.
 */
export function onEscAnywhere(stop: () => boolean): () => void {
  let pressedAt = -Infinity
  let free = false
  const before = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return
    const now = performance.now()
    free =
      plainEsc(e) &&
      !e.repeat &&
      !e.isComposing &&
      escStops(pressedAt, now) &&
      !document.querySelector(ALSO_TAKES) &&
      !(e.target instanceof Element && e.target.closest(OWN_ESC))
    pressedAt = now
  }
  const after = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && free && !e.defaultPrevented && stop()) e.preventDefault()
  }
  window.addEventListener('keydown', before, true)
  window.addEventListener('keydown', after)
  return () => {
    window.removeEventListener('keydown', before, true)
    window.removeEventListener('keydown', after)
  }
}
