// The on-screen keyboard and the safe area on a phone or tablet. Browsers there leave the page its full height when the
// keyboard opens and draw the keyboard over it (iOS always; Android unless the page asks otherwise), so the message box
// at the bottom would sit under it. The visual viewport is what's left showing: this insets #root to it, and to the
// safe area (the notch, the home indicator, the rounded corners; the page asks for viewport-fit=cover), so the app sits
// above the keyboard and inside the screen (DESIGN.md → Touch). Written here, not in styles.css, to keep the stylesheet
// the window reads at launch small. Started once at load, only where the main pointer is a finger; with a mouse nothing
// listens and nothing is set.

type View = Pick<VisualViewport, 'height' | 'offsetTop' | 'addEventListener'> & { scale?: number }

type Win = { innerHeight: number; visualViewport?: View | null; matchMedia?: (q: string) => { matches: boolean }; document?: Document }
type Insets = ReturnType<typeof keyboardInsets>

/** The page's full height. Not innerHeight: on an iPhone that shrinks with the keyboard, as if there were none. */
export const pageHeight = (win: Pick<Win, 'innerHeight' | 'document'>) => win.document?.documentElement.clientHeight || win.innerHeight

/**
 * In whole px, from the page's height and its visual viewport: how much of the screen's end is `hidden` (0 with no
 * keyboard; a page pinched larger hides nothing), how far the page is panned (`top`), and the `keyboard`'s cover of the
 * page's end, which is what's hidden less the pan. An iPhone pans by all of it, so there the keyboard covers 0.
 */
export function keyboardInsets(page: number, view: Pick<VisualViewport, 'height' | 'offsetTop'> & { scale?: number }) {
  const hidden = Math.max(0, Math.round(page - view.height * (view.scale ?? 1)))
  const top = Math.max(0, Math.round(view.offsetTop))
  return { keyboard: Math.max(0, hidden - Math.round(view.offsetTop)), top, hidden }
}

// The home bar's room is at the screen's end, so a keyboard over it leaves none to keep: 34 px of nothing sat between
// the message box and the keyboard in a Home Screen app.
const bottom = ({ keyboard, hidden }: Insets) => `max(env(safe-area-inset-bottom) - ${hidden}px, ${keyboard}px)`

/** #root's inset: the safe area, the page's pan at the top and the keyboard's cover at the bottom. */
export function rootInset(insets: Insets) {
  return `calc(env(safe-area-inset-top) + ${insets.top}px) env(safe-area-inset-right) ${bottom(insets)} env(safe-area-inset-left)`
}

/** What a layer outside #root keeps to (keyboard.css): how much is covered at each end, and the height still showing. */
export function shownArea(insets: Insets, height: number) {
  return {
    '--shown-top': `calc(env(safe-area-inset-top) + ${insets.top}px)`,
    '--shown-bottom': bottom(insets),
    '--shown-height': `${Math.round(height)}px`,
  }
}

type Styled = { style: Pick<CSSStyleDeclaration, 'setProperty'> }

/**
 * Follows the visual viewport onto `root`'s inset, and onto `page`'s --root-inset (layerRule), which a popup on a phone
 * takes too (PopupFrame): popups sit outside #root, over the whole window; so do dialogs and search, which take shownArea.
 * `shrank` runs after what shows got shorter (the keyboard came up). Returns whether it started.
 */
export function followKeyboard(win: Win, root: Styled, page?: Styled, shrank?: () => void) {
  const view = win.visualViewport
  if (!view || !win.matchMedia?.('(pointer: coarse)').matches) return false
  let was = ''
  let height = view.height
  const update = () => {
    const insets = keyboardInsets(pageHeight(win), view)
    const now = rootInset(insets)
    const shorter = view.height < height
    height = view.height
    if (now === was) return
    was = now
    root.style.setProperty('inset', now)
    page?.style.setProperty('--root-inset', now)
    for (const [name, value] of Object.entries(shownArea(insets, height))) page?.style.setProperty(name, value)
    if (shorter) shrank?.()
  }
  view.addEventListener('resize', update)
  view.addEventListener('scroll', update)
  update()
  return true
}

// Room kept between a field brought into view and its pane's edge: clear of the fade at a pane's end.
const FIELD_GAP = 24
// The least of a field taller than its pane that counts as showing: a line of it and its edge.
const LINES_SHOWN = 44

/**
 * Scrolls the focused field into what shows of each pane it's in, by the least that shows it: low in a page, the pane's
 * new, shorter end would cut it off. In a long text being edited (a note) it's the line with the cursor. A field taller
 * than its pane is left where it is unless less than a line of it shows.
 */
export function showFocusedField(doc: Document = document) {
  const el = doc.activeElement
  if (!(el instanceof HTMLElement) || !(el.isContentEditable || el.matches('input, textarea, select'))) return
  const cursor = el.isContentEditable && doc.getSelection()?.rangeCount ? doc.getSelection()!.getRangeAt(0).getBoundingClientRect() : undefined
  // A cursor on an empty line has no box: the field's own then.
  const box = () => (cursor?.height ? doc.getSelection()!.getRangeAt(0).getBoundingClientRect() : el.getBoundingClientRect())
  for (let pane = el.parentElement; pane && pane !== doc.body; pane = pane.parentElement) {
    const style = getComputedStyle(pane)
    if (/auto|scroll/.test(style.overflowY) && pane.scrollHeight > pane.clientHeight) {
      const [field, shown] = [box(), pane.getBoundingClientRect()]
      // In a pane barely taller than the field (a phone on its side), what room there is.
      const gap = Math.min(FIELD_GAP, (shown.height - field.height) / 2)
      const [above, below] = [field.top - shown.top - gap, field.bottom - shown.bottom + gap]
      if (gap < 0) {
        const least = Math.min(LINES_SHOWN, shown.height)
        if (shown.bottom - field.top < least) pane.scrollTop += field.top - shown.top
        else if (field.bottom - shown.top < least) pane.scrollTop += field.bottom - shown.bottom
      } else if (below > 0) pane.scrollTop += below
      else if (above < 0) pane.scrollTop += above
    }
    if (style.position === 'fixed') return
  }
}

/**
 * What a layer outside #root, setup or the / tray reads the covered area from: a style rule of their own. Set on the
 * page's root element, these reach every element there is, and each step of the keyboard styled the whole chat again.
 */
const LAYERS = 'body > :not(#root), [data-setup-screen], .slash-tray'
function layerRule(): Styled {
  const sheet = new CSSStyleSheet()
  sheet.insertRule(`:is(${LAYERS}) {}`)
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
  return sheet.cssRules[0] as CSSStyleRule
}

const app = typeof window !== 'undefined' && typeof document !== 'undefined' ? document.getElementById('root') : null
// Now, and again two frames on: the chat keeps its own place as its pane shrinks, after this frame's layout.
const showField = () => {
  showFocusedField()
  requestAnimationFrame(() => requestAnimationFrame(() => showFocusedField()))
}
/** Marks the transcript when a field in it takes the cursor; keyboard.css asks for :focus-within too, for one taken away. */
export const markField = (e: FocusEvent) => {
  if (!(e.target instanceof HTMLElement)) return
  const field = e.type === 'focusin' && e.target.matches('input, textarea')
  e.target.closest('[data-transcript-scroller]')?.toggleAttribute('data-field-focused', field)
}
const coarse = !!app && matchMedia('(pointer: coarse)').matches
if (app && followKeyboard(window, app, coarse ? layerRule() : undefined, showField)) {
  document.addEventListener('focusin', markField)
  document.addEventListener('focusout', markField)
  // From one field to the next with the keyboard already up.
  document.addEventListener('focusin', () => {
    const { visualViewport: view } = window
    if (view && keyboardInsets(pageHeight(window), view).hidden > 0) showFocusedField()
  })
}
