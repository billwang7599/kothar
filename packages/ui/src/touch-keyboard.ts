// The on-screen keyboard while chatting on a phone or tablet (DESIGN.md → Touch): it stays up when a tap lands on the
// message box's own row (Send, Stop, +) or a button in the chat, and goes away when a finger pulls the transcript down
// to read back, as in Messages. Listened for on the page, so nothing in the chat carries it; loaded only on a touch
// screen (touch.ts).

/** How far a finger pulls the transcript down before the keyboard goes: past a tap's wobble, before a line has moved. */
export const PULL_PX = 16

// A tapped button takes focus from the box and the keyboard drops with it: the box shrinks to its one line, and the
// button (an Approve above it) moves from under the finger before the tap lands. The browser moves focus on mousedown.
document.addEventListener('mousedown', (e) => {
  if (
    document.querySelector('[data-composer] textarea:focus') &&
    (e.target as Element).closest('[data-composer-toolbar], :is([data-transcript-scroller], [data-toasts-above]) :is(button, summary, a)')
  )
    e.preventDefault()
})

let from: Touch | undefined
// Never cancelled, so passive (a page's touchstart and touchmove are by default): the scroll starts at once.
document.addEventListener('touchstart', (e) => {
  from = e.touches.length === 1 && (e.target as Element).closest('[data-transcript-scroller]') ? e.touches[0] : undefined
})
document.addEventListener('touchmove', ({ touches: [finger] }) => {
  const down = from && finger ? finger.clientY - from.clientY : 0
  if (down < PULL_PX || down < Math.abs(finger!.clientX - from!.clientX)) return
  from = undefined
  document.querySelector<HTMLElement>('[data-composer] textarea:focus')?.blur()
})

// Whether it's up, for touch.css. The cursor alone doesn't say: Android puts the keyboard away and leaves it in the box.
const view = window.visualViewport
view?.addEventListener('resize', () => document.documentElement.toggleAttribute('data-keyboard', innerHeight - view.height > 100))
