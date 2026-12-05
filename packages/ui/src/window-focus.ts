/**
 * Marks <html data-unfocused> while the window isn't focused or is hidden, so endless animations (a running chat's
 * dot, "Working…") hold still while the user works in another app. styles.css pauses them under that attribute.
 *
 * Focus moving into an iframe (an extension's panel) blurs the window but keeps document.hasFocus() true, so the check
 * waits a tick after a blur.
 */
export function unfocused(doc: Document = document) {
  return doc.visibilityState === 'hidden' || !doc.hasFocus()
}

export function followWindowFocus(win: Window = window) {
  const doc = win.document
  const update = () => doc.documentElement.toggleAttribute('data-unfocused', unfocused(doc))
  const later = () => win.setTimeout(update, 0)
  win.addEventListener('focus', update)
  win.addEventListener('blur', later)
  doc.addEventListener('visibilitychange', update)
  update()
  return () => {
    win.removeEventListener('focus', update)
    win.removeEventListener('blur', later)
    doc.removeEventListener('visibilitychange', update)
  }
}
