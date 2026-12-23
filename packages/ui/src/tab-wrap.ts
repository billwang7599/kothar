/**
 * In the desktop app, Tab past the last control (the message box's Mode chip) goes back to the first, and Shift+Tab
 * before the first to the last. A browser would move focus to its own address bar there; the app's window has none,
 * so without this one press lands on the page itself and shows nothing. Dialogs keep their own loop (Radix stops the
 * key first), and a tab in a browser keeps the browser's way out of the page.
 */
const FOCUSABLE = 'a[href],button,input,select,textarea,summary,iframe,[tabindex],[contenteditable="true"]'

/** What Tab can land on, in order: shown, enabled, not taken out with tabindex="-1" or inert. */
export function tabStops(doc: Document = document): HTMLElement[] {
  return [...doc.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) =>
      el.tabIndex >= 0 &&
      !(el as HTMLButtonElement).disabled &&
      !(el instanceof HTMLInputElement && el.type === 'hidden') &&
      !el.closest('[inert]') &&
      (typeof el.checkVisibility !== 'function' || el.checkVisibility({ visibilityProperty: true })),
  )
}

export function wrapTabAtEnds(doc: Document = document) {
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Tab' || e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey) return
    const stops = tabStops(doc)
    const at = e.shiftKey ? stops[0] : stops.at(-1)
    const to = e.shiftKey ? stops.at(-1) : stops[0]
    if (!at || !to || at === to || e.target !== at) return
    e.preventDefault()
    to.focus()
  }
  doc.addEventListener('keydown', onKey)
  return () => doc.removeEventListener('keydown', onKey)
}
