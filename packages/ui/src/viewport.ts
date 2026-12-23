// The on-screen keyboard on a phone or tablet. Browsers there leave the page its full height when the keyboard opens and
// draw the keyboard over it (iOS always; Android unless the page asks otherwise), so the message box at the bottom
// would sit under it. The visual viewport is what's left showing: this keeps two CSS variables on <html> that styles.css
// takes off #root under (pointer: coarse), so the app shrinks to the part above the keyboard (DESIGN.md → Touch).
//   --keyboard:     the height the keyboard covers at the bottom
//   --viewport-top: how far the browser panned the page up to show the focused field
// Started once at load, only where the main pointer is a finger; with a mouse nothing listens and nothing is set.

type View = Pick<VisualViewport, 'height' | 'offsetTop' | 'addEventListener'>

/** The keyboard's cover and the page's pan, in whole px, from the window's height and its visual viewport. */
export function keyboardInsets(windowHeight: number, view: Pick<VisualViewport, 'height' | 'offsetTop'>) {
  const top = Math.max(0, Math.round(view.offsetTop))
  return { keyboard: Math.max(0, Math.round(windowHeight - view.height - view.offsetTop)), top }
}

/** Follows the visual viewport onto `root`'s style. Returns whether it started. */
export function followKeyboard(win: { innerHeight: number; visualViewport?: View | null; matchMedia?: (q: string) => { matches: boolean } }, root: { style: Pick<CSSStyleDeclaration, 'setProperty'> }) {
  const view = win.visualViewport
  if (!view || !win.matchMedia?.('(pointer: coarse)').matches) return false
  let was = ''
  const update = () => {
    const { keyboard, top } = keyboardInsets(win.innerHeight, view)
    const now = `${keyboard},${top}`
    if (now === was) return
    was = now
    root.style.setProperty('--keyboard', `${keyboard}px`)
    root.style.setProperty('--viewport-top', `${top}px`)
  }
  view.addEventListener('resize', update)
  view.addEventListener('scroll', update)
  update()
  return true
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') followKeyboard(window, document.documentElement)
