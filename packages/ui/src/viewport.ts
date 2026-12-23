// The on-screen keyboard and the safe area on a phone or tablet. Browsers there leave the page its full height when the
// keyboard opens and draw the keyboard over it (iOS always; Android unless the page asks otherwise), so the message box
// at the bottom would sit under it. The visual viewport is what's left showing: this insets #root to it, and to the
// safe area (the notch, the home indicator, the rounded corners; the page asks for viewport-fit=cover), so the app sits
// above the keyboard and inside the screen (DESIGN.md → Touch). Written here, not in styles.css, to keep the stylesheet
// the window reads at launch small. Started once at load, only where the main pointer is a finger; with a mouse nothing
// listens and nothing is set.

type View = Pick<VisualViewport, 'height' | 'offsetTop' | 'addEventListener'>

/** The keyboard's cover and the page's pan, in whole px, from the window's height and its visual viewport. */
export function keyboardInsets(windowHeight: number, view: Pick<VisualViewport, 'height' | 'offsetTop'>) {
  const top = Math.max(0, Math.round(view.offsetTop))
  return { keyboard: Math.max(0, Math.round(windowHeight - view.height - view.offsetTop)), top }
}

/** #root's inset: the safe area, the page's pan at the top and the keyboard's cover at the bottom. */
export function rootInset({ keyboard, top }: { keyboard: number; top: number }) {
  return `calc(env(safe-area-inset-top) + ${top}px) env(safe-area-inset-right) max(env(safe-area-inset-bottom), ${keyboard}px) env(safe-area-inset-left)`
}

type Styled = { style: Pick<CSSStyleDeclaration, 'setProperty'> }

/**
 * Follows the visual viewport onto `root`'s inset, and onto `page`'s --root-inset, which a popup on a phone takes too
 * (PopupFrame): popups sit outside #root, over the whole window. Returns whether it started.
 */
export function followKeyboard(win: { innerHeight: number; visualViewport?: View | null; matchMedia?: (q: string) => { matches: boolean } }, root: Styled, page?: Styled) {
  const view = win.visualViewport
  if (!view || !win.matchMedia?.('(pointer: coarse)').matches) return false
  let was = ''
  const update = () => {
    const now = rootInset(keyboardInsets(win.innerHeight, view))
    if (now === was) return
    was = now
    root.style.setProperty('inset', now)
    page?.style.setProperty('--root-inset', now)
  }
  view.addEventListener('resize', update)
  view.addEventListener('scroll', update)
  update()
  return true
}

const app = typeof window !== 'undefined' && typeof document !== 'undefined' ? document.getElementById('root') : null
if (app) followKeyboard(window, app, document.documentElement)

/** A phone's popup padding: #root's inset (the safe area and the keyboard), or the safe area alone before that's known. */
export const POPUP_INSET = `var(--root-inset, ${rootInset({ keyboard: 0, top: 0 })})`
