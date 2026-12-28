// The closed left sidebar, looked at without opening it (DESIGN.md → Narrow widths): the mouse resting at the
// window's left edge, or on the header's sidebar button, slides the sidebar out over the chat; leaving it slides it away.
//
// - Whether it shows lives here, not in App: a peek draws this file's LeftPanel and never the chat. The saved open or
//   closed choice isn't touched.
// - The edge isn't an element: moves are read on their way through the document, so nothing lies over the chat to take
//   its clicks, selection or scrolling. They're listened for only while the sidebar could peek.
// - Mouse only. A finger's edge swipe is swipe.ts.
import { AnimatePresence } from 'motion/react'
import { useSyncExternalStore, type ReactNode } from 'react'
import { SidePanel } from './controls.tsx'
import { usePanelWidth } from './panel-width.tsx'
import { LAYERS } from './sheet.ts'

/** How close to the window's left edge counts as at it: inside the chat's own padding. */
export const EDGE_PX = 8
/** How long the mouse rests there first, so passing by opens nothing. */
export const EDGE_REST_MS = 120
/** Longer on the header's button, whose click is the usual reason to go there; sooner than its tooltip. */
export const BUTTON_REST_MS = 300
/** How long the mouse may be off the sidebar before it goes, so a small overshoot keeps it. */
export const GRACE_MS = 300
/** The same, once the mouse left the window past the left edge: often an overshoot too, and it comes back that way. */
export const PAST_EDGE_MS = 800

const PEEK = '[data-peek]'
/** The header's sidebar button (PanelToggle). The peek opens under the header, so the button stays in reach. */
const TOGGLE = '[data-peek-toggle]'
const FIELD = 'input, textarea, [contenteditable="true"]'

/** While it shows: how far down its top is (px). */
let shownAt: number | undefined
let shut = (_refocus: boolean) => {}

/** Puts a peek away: a space was picked in it. */
export const closePeek = () => shut(false)

/** Follows the mouse while the sidebar is closed. Returns how to stop, which also forgets an open peek. */
function watch(draw: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined
  // What the timer will do, so a move that asks for the same thing doesn't start it over.
  let due: 'open' | 'shut' | undefined
  // Off until the mouse has been elsewhere: a sidebar just closed under it doesn't come straight back.
  let armed = false
  let onSpot = false // the mouse is at the edge, or on the button
  let over = false // the mouse is on the peek, or on what opened it
  let byKeys = false // Tab or an arrow moved focus since the last press of the mouse
  let focusBefore: Element | null = null

  const wait = (what: typeof due, ms = 0, then = () => {}) => {
    if (due === what) return
    clearTimeout(timer)
    due = what
    if (what)
      timer = setTimeout(() => {
        due = undefined
        then()
      }, ms)
  }
  const open = () => {
    // Under a dialog or an open menu there's nothing to reach for.
    if (document.querySelector(LAYERS)) return
    shownAt = document.querySelector(TOGGLE)?.closest('header')?.getBoundingClientRect().bottom ?? 0
    focusBefore = document.activeElement
    over = true
    byKeys = false
    draw()
  }
  shut = (refocus) => {
    if (shownAt === undefined) return
    wait(undefined)
    const focused = document.activeElement
    if (refocus && focused instanceof HTMLElement && focused.closest(PEEK)) {
      // Blurred first, so what's typed in the sidebar saves before it goes.
      focused.blur()
      if (focusBefore instanceof HTMLElement && focusBefore.isConnected) focusBefore.focus({ preventScroll: true })
    }
    shownAt = undefined
    armed = !onSpot
    draw()
  }
  /**
   * Something in it is in use: a menu or popup it opened, a field (a rename), or the keyboard moving through it. Not
   * just focus: a click, or a menu closing, leaves that on a button after the mouse has gone.
   */
  const inUse = () => {
    if (document.querySelector(LAYERS)) return true
    const focused = document.activeElement
    return !!focused?.closest(PEEK) && (byKeys || focused.matches(FIELD))
  }
  const leaving = (ms = GRACE_MS) => wait('shut', ms, () => inUse() || shut(true))

  // By place too: under an open menu the page isn't hit, so the mouse is on no element of the peek's.
  const within = ({ clientX: x, clientY: y }: PointerEvent) => {
    const at = document.querySelector(PEEK)?.getBoundingClientRect()
    return !!at && x < at.right && y >= at.top
  }

  const move = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return
    const at = e.target instanceof Element ? e.target : document.body
    const spot = e.clientX < EDGE_PX ? EDGE_REST_MS : at.closest(TOGGLE) ? BUTTON_REST_MS : 0
    onSpot = !!spot
    if (shownAt !== undefined) {
      // A button held down is a drag (a row, the resize handle): it stays, wherever the mouse goes.
      over = !!spot || e.buttons !== 0 || !!at.closest(PEEK) || within(e)
      if (over) wait(undefined)
      else leaving()
    } else if (!spot || e.buttons || !armed) {
      // Pressed there, as when selecting text or dragging: not until the mouse has been away.
      armed = !spot
      wait(undefined)
    } else wait('open', spot, open)
  }
  const leave = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return
    onSpot = false
    over = false
    if (shownAt === undefined) {
      armed = true
      wait(undefined)
    } else if (!e.buttons) {
      wait(undefined)
      leaving(e.clientX < EDGE_PX ? PAST_EDGE_MS : GRACE_MS)
    }
  }
  const press = () => {
    byKeys = false
    if (shownAt !== undefined) return
    armed = false
    wait(undefined)
  }
  // What kept it open may have ended with no move of the mouse: a menu closed, a rename saved, focus moved on.
  const settle = () => {
    if (shownAt !== undefined && !over) leaving()
  }
  // Esc closes it, unless a menu, dialog or field takes the key first; looked at before any of them hears it.
  let taken = false
  const beforeKey = (e: KeyboardEvent) => {
    if (shownAt === undefined) return
    const layered = !!document.querySelector(LAYERS)
    if (e.key === 'Escape') taken = e.isComposing || layered
    // In a field the arrows move the cursor, not focus.
    else if (!layered && (e.key === 'Tab' || (e.key.startsWith('Arrow') && !document.activeElement?.matches(FIELD)))) byKeys = true
  }
  const key = (e: KeyboardEvent) => {
    // Radix marks an Esc that closed a tooltip as handled, which mustn't keep the peek open (sheet.ts).
    if (e.key === 'Escape' && !taken && (!e.defaultPrevented || !!document.querySelector('[role="tooltip"]'))) shut(true)
  }

  const stop = new AbortController()
  const on = { signal: stop.signal, passive: true }
  document.addEventListener('pointermove', move, on)
  document.documentElement.addEventListener('pointerleave', leave, on)
  document.addEventListener('pointerdown', press, { ...on, capture: true })
  for (const type of ['pointerup', 'keyup', 'focusin']) document.addEventListener(type, settle, on)
  addEventListener('keydown', beforeKey, { ...on, capture: true })
  addEventListener('keydown', key, on)
  return () => {
    stop.abort()
    clearTimeout(timer)
    shownAt = undefined
    shut = () => {}
  }
}

const still = () => () => {}
const peekTop = () => shownAt

type LeftPanelProps = {
  /** Shown because the user opened it: beside the chat, or over it as a sheet (`overlay`) in a narrow window. */
  shown: boolean
  overlay: boolean
  /** Closed, with nothing over the window and a mouse to point with. */
  canPeek: boolean
  children: ReactNode
}

/**
 * The left sidebar: open, or closed and peeking. Opened while it peeks (its button, its shortcut), the same panel stays
 * where it is and the chat makes room.
 */
export function LeftPanel({ shown, overlay, canPeek, children }: LeftPanelProps) {
  const top = useSyncExternalStore(canPeek ? watch : still, peekTop)
  const width = usePanelWidth('sidebar')
  return (
    // presenceAffectsLayout off: on, every draw of App handed the sidebar a new presence value, redrawing every row;
    // nothing beside it uses Motion's layout animations.
    <AnimatePresence initial={false} presenceAffectsLayout={false}>
      {(shown || (canPeek && top !== undefined)) && (
        <SidePanel key="sidebar" side="left" overlay={shown && overlay} peek={shown || top === undefined ? undefined : { top, width }} inPlace={top !== undefined}>
          {children}
        </SidePanel>
      )}
    </AnimatePresence>
  )
}
