/**
 * Scrollbars stay out of sight until the user scrolls (DESIGN.md → Shape and depth), in the window and in extensions'
 * themed pages (frame/kit.ts). One rule (REST) draws every bar clear but the marked box's (`data-scrolling`), and this
 * marks the one box the user is scrolling: once as its first scroll is reported, and unmarks it a second after the last.
 * Only the colour changes, so a bar coming or going moves nothing. The rule comes with the script that marks, not in the
 * stylesheet, so bars are never hidden with nothing to show them.
 *
 * A scroll counts as the user's only just after a wheel, a touch or a scrolling key in that box, or while a press in it
 * is held (its thumb, or a selection dragged past the edge). What Kothar scrolls itself, such as a chat following its
 * reply, never shows a bar. A bar the pointer rests on, or has hold of, stays.
 */
const SHOWN = 'data-scrolling'
/**
 * Not on a phone, whose own bars already come and go, nor for someone who asked for more contrast. In a layer after the
 * app's base one, so scroll-inset keeps its own bars (styles.css) and a page's own CSS wins (frame/kit-css.ts).
 */
export const REST = `@layer kothar {
@media not ((pointer: coarse) or (prefers-contrast: more) or (forced-colors: active)) {
  :where(:not([${SHOWN}])) { scrollbar-color: transparent transparent }
  .scroll-inset:not([${SHOWN}])::-webkit-scrollbar-thumb { background-color: transparent !important }
}}`
/** How long a bar stays after the last scroll. */
export const LINGER_MS = 1000
/** How long after a wheel or key the browser may still be easing its scroll in. */
const EASE_MS = 500
/** And after a finger's last move: a flick coasts on. */
const COAST_MS = 2500
/** A press held this long is a drag, not a click whose answer happens to scroll. */
const HELD_MS = 300
/** The widest bar (scroll-inset's 14 px), which is also how near the edge counts as on one that floats. */
const BAR_PX = 14
const KEYS = /^(Arrow.+|Page.+|Home|End| )$/
/** Where Space types or presses. */
const TAKES_SPACE = 'input, textarea, select, button, summary, a, [contenteditable]'

type Point = { x: number; y: number }

/** Whether a point is over a box's own scrollbar, or where it would float. */
function onBar(box: Element, { x, y }: Point) {
  const { left, right, top, bottom } = box.getBoundingClientRect()
  if (x < left || x > right || y < top || y > bottom) return false
  return (box.scrollHeight > box.clientHeight && x > right - BAR_PX) || (box.scrollWidth > box.clientWidth && y > bottom - BAR_PX)
}

/** Starts watching the page. Returns what stops it. */
export function showScrollbarsOnScroll() {
  let shown: Element | undefined
  let last = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  // The user's last wheel, touch or key, and until when a scroll can be its doing.
  let input: { target: Node; until: number } | undefined
  let press: { target: Node; at: number; bar: boolean } | undefined
  let pointer: Point | undefined

  const byUser = (box: Element, now: number) => {
    const within = ({ target }: { target: Node }) => box.contains(target)
    if (press && (press.bar || now - press.at > HELD_MS) && within(press)) return true
    // With nothing focused a key goes to the body, and the browser scrolls the box last clicked in.
    return !!input && now < input.until && (within(input) || input.target === document.body)
  }
  const wait = (ms = LINGER_MS) => {
    clearTimeout(timer)
    timer = setTimeout(settle, ms)
  }
  const show = (box: Element) => {
    hide()
    shown = box
    box.setAttribute(SHOWN, '')
    document.addEventListener('pointermove', moved, quietly)
    document.addEventListener('pointerout', moved, quietly)
    wait()
  }
  const hide = () => {
    shown?.removeAttribute(SHOWN)
    shown = undefined
    clearTimeout(timer)
    timer = undefined
    document.removeEventListener('pointermove', moved, quietly)
    document.removeEventListener('pointerout', moved, quietly)
  }
  /** A second on: gone, unless it scrolled again since. Held or pointed at, it waits for the pointer to leave (moved). */
  const settle = () => {
    timer = undefined
    if (!shown) return
    const left = last + LINGER_MS - performance.now()
    if (left > 0) wait(left)
    else if (!press?.bar && !(pointer && onBar(shown, pointer))) hide()
  }
  // Only while a bar shows.
  const moved = (e: PointerEvent) => {
    const gone = e.type === 'pointerout' && !shown?.contains(e.relatedTarget as Node | null)
    pointer = gone ? undefined : { x: e.clientX, y: e.clientY }
    // Let go of outside the window, where nothing says so.
    if (press && e.type === 'pointermove' && !e.buttons) press = undefined
    if (timer === undefined && !press?.bar && !(pointer && onBar(shown!, pointer))) wait()
  }
  const scrolled = (e: Event) => {
    const box = e.target === document ? document.documentElement : (e.target as Element)
    const now = performance.now()
    if (!byUser(box, now)) return
    last = now
    if (box !== shown) show(box)
  }
  const wheeled = (e: Event) => {
    const touch = e.type === 'touchmove'
    input = { target: e.target as Node, until: performance.now() + (touch ? COAST_MS : EASE_MS) }
    pointer = touch ? undefined : { x: (e as WheelEvent).clientX, y: (e as WheelEvent).clientY }
  }
  const keyed = (e: KeyboardEvent) => {
    if (!KEYS.test(e.key) || (e.key === ' ' && e.target instanceof Element && e.target.closest(TAKES_SPACE))) return
    // The mouse may have moved since it was last looked at.
    if (!shown) pointer = undefined
    input = { target: e.target as Node, until: performance.now() + EASE_MS }
  }
  const pressed = (e: PointerEvent) => {
    // A finger scrolls by touch moves.
    if (e.pointerType === 'touch') return
    const target = e.target as Element
    pointer = { x: e.clientX, y: e.clientY }
    press = { target, at: performance.now(), bar: onBar(target, pointer) || (!!shown?.contains(target) && onBar(shown, pointer)) }
  }
  const released = (e: PointerEvent) => {
    // Browsers report no moves while a thumb is dragged, so this is the first word of where the pointer went.
    pointer = { x: e.clientX, y: e.clientY }
    // A press on the track pages there smoothly, on past the release.
    if (press?.bar) {
      input = { target: press.target, until: performance.now() + EASE_MS }
      if (shown && timer === undefined) wait()
    }
    press = undefined
  }

  const rest = document.createElement('style')
  rest.textContent = REST
  document.head.append(rest)
  const stop = new AbortController()
  const quietly = { capture: true, passive: true, signal: stop.signal }
  document.addEventListener('scroll', scrolled, quietly)
  document.addEventListener('wheel', wheeled, quietly)
  document.addEventListener('touchmove', wheeled, quietly)
  document.addEventListener('keydown', keyed, quietly)
  document.addEventListener('pointerdown', pressed, quietly)
  document.addEventListener('pointerup', released, quietly)
  document.addEventListener('pointercancel', released, quietly)
  return () => {
    hide()
    rest.remove()
    stop.abort()
  }
}
