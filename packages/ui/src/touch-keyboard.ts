// The on-screen keyboard while chatting on a phone or tablet (DESIGN.md → Touch). It stays up when a tap lands on the
// message box's own row (Send, Stop, +) or on something in the chat that answers a tap. It goes away when a finger taps
// the chat's words or the space around them, pulls the transcript down to read back, or swipes down from the box, as in
// Messages. Listened for on the page, so nothing in the chat carries it; loaded only on a touch screen (touch.ts).

import { keyboardInsets, pageHeight } from './viewport.ts'

/** How far a finger pulls down before the keyboard goes: past a tap's wobble, before a line has moved. */
export const PULL_PX = 16
/** A finger that strays no further than this is a tap. */
export const TAP_PX = 10
/** A finger still this long is a press: on words it selects them, in the box it picks the cursor up. */
export const PRESS_MS = 300
/** After a flick the chat coasts at most about this long, with never this long between two of its steps. */
export const COAST_MS = 2500
const STEP_MS = 100

const typing = () => document.querySelector<HTMLTextAreaElement>('[data-composer] textarea:focus')

// A tapped button takes focus from the box and the keyboard drops with it: the box shrinks to its one line, and the
// button (an Approve above it) moves from under the finger before the tap lands. The browser moves focus on mousedown.
document.addEventListener('mousedown', (e) => {
  const on = e.target as Element
  if (typing()) {
    if (on.closest('[data-composer-toolbar], :is([data-transcript-scroller], [data-toasts-above]) :is(button, summary, a)')) e.preventDefault()
  } else if (on instanceof HTMLTextAreaElement && on.closest('[data-composer]') && folded(on)) {
    // The tap opens the draft with the cursor where it was left: the tap's own place is only in its first line.
    e.preventDefault()
    on.focus()
  }
})

/** A draft folded to one line (touch.css), on a phone. */
const folded = (box: HTMLTextAreaElement) => getComputedStyle(box).whiteSpace === 'pre'

// Folding, a long draft was left scrolled to its cursor: the line that shows is its first with words in it.
document.addEventListener('focusout', ({ target }) => {
  if (!(target instanceof HTMLTextAreaElement) || !target.closest('[data-composer]') || !folded(target)) return
  const blank = target.value.match(/^(\s*\n)?/)![0].split('\n').length - 1
  target.scrollTop = blank * parseFloat(getComputedStyle(target).lineHeight)
})

/** What a tap is for, so it isn't a tap on the chat's words: controls, and whatever shows a pointer to a mouse. */
const answersTap = (el: Element) =>
  !!el.closest('a, button, summary, label, input, textarea, select') || getComputedStyle(el).cursor === 'pointer'

/** Whether words in the chat are selected: a finger there is moving the selection's ends, or a tap is letting it go. */
const chatSelected = () => {
  const selection = getSelection()
  return !!selection && !selection.isCollapsed && !!selection.anchorNode?.parentElement?.closest('[data-transcript-scroller]')
}

/** Whether a finger pulling down from `el` in the box would scroll something there: a long draft, the / list, files. */
const scrollsBack = (el: Element | null): boolean => !!el && !el.matches('[data-composer]') && (el.scrollTop > 0 || scrollsBack(el.parentElement))

const cursorIn = (box: HTMLTextAreaElement | null) => box && `${box.selectionStart}-${box.selectionEnd}`

/** The finger down now, while it could still put the keyboard away. */
let finger: { x: number; y: number; at: number; moved: boolean; tap: boolean; cursor?: string | null } | undefined
let flickedAt = -Infinity
let scrolledAt = -Infinity

// Passive, as a page's touchstart and touchmove are by default: the scroll starts at once.
document.addEventListener('touchstart', (e) => {
  finger = undefined
  const [touch] = e.touches
  const on = e.target as Element
  const box = typing()
  if (!box || !touch || e.touches.length > 1) return
  const start = { x: touch.clientX, y: touch.clientY, at: e.timeStamp, moved: false }
  if (on.closest('[data-transcript-scroller]')) {
    // A finger that lands while the chat coasts from a flick is stopping it.
    const coasting = e.timeStamp - flickedAt < COAST_MS && e.timeStamp - scrolledAt < STEP_MS
    finger = { ...start, tap: !coasting && !chatSelected() && !answersTap(on) }
  } else if (on.closest('[data-composer]') && box.selectionStart === box.selectionEnd && !scrollsBack(on)) {
    finger = { ...start, tap: false, cursor: cursorIn(box) }
  }
})

document.addEventListener('touchmove', (e) => {
  const [touch] = e.touches
  if (!finger || !touch) return
  const across = Math.abs(touch.clientX - finger.x)
  const down = touch.clientY - finger.y
  if (!finger.moved && Math.max(across, Math.abs(down)) > TAP_PX) {
    finger.moved = true
    // Held first, then moved, in the box: the cursor is being dragged.
    if (finger.cursor && e.timeStamp - finger.at > PRESS_MS) finger = undefined
  }
  if (!finger || down < PULL_PX || down < across) return
  const { cursor } = finger
  finger = undefined
  if (cursor ? cursor === cursorIn(typing()) : !chatSelected()) typing()?.blur()
})

const lifted = (e: TouchEvent) => {
  const ended = finger
  finger = undefined
  if (ended?.moved) flickedAt = e.timeStamp
  else if (e.type === 'touchend' && ended?.tap && e.timeStamp - ended.at < PRESS_MS && !chatSelected()) {
    // No click after it: an iPhone sends that where the tap was on the page, which by then has slid back down with the
    // keyboard, so it pressed whatever was a keyboard's height below the finger.
    e.preventDefault()
    typing()?.blur()
  }
}
document.addEventListener('touchend', lifted)
document.addEventListener('touchcancel', lifted)
document.addEventListener('scroll', (e) => (scrolledAt = e.timeStamp), { capture: true, passive: true })

// Whether it's up, for touch.css. The cursor alone doesn't say: Android puts the keyboard away and leaves it in the box.
const view = window.visualViewport
view?.addEventListener('resize', () => document.documentElement.toggleAttribute('data-keyboard', keyboardInsets(pageHeight(window), view).hidden > 100))
