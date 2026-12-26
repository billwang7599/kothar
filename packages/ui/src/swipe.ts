// Swiping between the chat and the sidebars on a phone or tablet (DESIGN.md → Touch). Loaded only on a touch screen
// (touch.ts). In a chat, a swipe right opens the spaces list and a swipe left the right sidebar; swiping either back the
// way it came closes it. The panel follows the finger 1:1, and lands by how far or how fast it was let go.
//
// Whether a sidebar is open stays where it always was (main.tsx): a swipe presses the header's own button to open one,
// and the scrim behind it to close it, and only moves the sheet (`translate`) while the finger is down and as it lands.
// Nothing here draws React per move. A sidebar docked beside the chat isn't a sheet, so it stays put.
import { flushSync } from 'react-dom'
import './swipe.css'
import { returnFocus } from './controls.tsx'
import { dockedPanels, PHONE_QUERY } from './layout.ts'
import { reducedMotion } from './reduced-motion.ts'

type Side = 'left' | 'right'

/** The screen's own edge, left to the browser's back swipe. */
export const EDGE_PX = 24
/** How far a finger goes before its direction is read, once. */
export const SLOP_PX = 6
/** Held this long before moving, it's a press (to select text), not a swipe. */
const PRESS_MS = 400
/** px per ms: let go faster than this, it goes the way it was flicked, however far it got. */
export const FLICK = 0.35
/** The last part of the drag, for its speed: older moves say nothing about how it was let go. */
const SPEED_MS = 80

/** Sideways, up and down, or too soon to say. Up and down wins a tie, so reading never turns into a swipe. */
export function direction(dx: number, dy: number): 'sideways' | 'updown' | undefined {
  if (Math.hypot(dx, dy) < SLOP_PX) return undefined
  return Math.abs(dx) > Math.abs(dy) * 1.3 ? 'sideways' : 'updown'
}

/** Whether a panel `open` (0 to 1) of the way, let go moving at `speed` (px/ms, + towards open), ends open. */
export const endsOpen = (open: number, speed: number) => (Math.abs(speed) > FLICK ? speed > 0 : open > 0.5)

/**
 * How a sheet let go of at `speed` (px/ms, either way) covers the last `px`: its curve sets off as fast as the finger
 * was moving and slows to a stop, sooner the faster it was. A cubic-bezier(), never linear(): Safari runs a linear() on
 * the main thread, at 60 frames a second at most, and this off it, at the screen's full rate.
 */
export function landingOf(px: number, speed: number) {
  const ms = Math.round(Math.min(320, Math.max(160, speed ? (px * 2) / speed : 320)))
  // The curve's slope at its start is y / 0.25, in distances a duration.
  const y = Math.min(1, 0.25 * Math.max(1, (speed * ms) / (px || 1)))
  return { ms, easing: `cubic-bezier(0.25, ${y.toFixed(3)}, 0.3, 1)` }
}

type Sample = { x: number; t: number }
/** px per ms over the end of the drag; 0 when the finger had stopped before it lifted. */
export function speedOf(samples: readonly Sample[], now: number) {
  const recent = samples.filter((s) => now - s.t <= SPEED_MS)
  const [first, last] = [recent[0], recent.at(-1)]
  return first && last && last.t > first.t ? (last.x - first.x) / (last.t - first.t) : 0
}

// What a touch belongs to instead: typing, a slider or handle, a layer over the app, a page of its own.
const OWNED = 'input, textarea, select, [contenteditable="true"], [role="slider"], [role="separator"], iframe, video, audio, .touch-none'
const LAYER = '[role="dialog"]:not([data-sheet]), [role="alertdialog"], [role="menu"], [role="listbox"], [data-setup-screen]'

/** Whether something between the touch and the app scrolls sideways (wide code, a table, a diff): the swipe is its. */
function scrollsSideways(from: Element, root: Element) {
  for (let el: Element | null = from; el && el !== root; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true
  }
  return false
}

const openSheet = () => document.querySelector<HTMLElement>('[data-sheet][data-state="open"]')
const sideOf = (sheet: HTMLElement): Side => (sheet.getAttribute('aria-label') === 'Right sidebar' ? 'right' : 'left')
const SCRIM = '.bg-backdrop[data-sheet-keep]'
const scrim = () => document.querySelector<HTMLElement>(SCRIM)
/** What a tap there presses. A field isn't one: it's focused by the browser, not by a click. */
const pressable = (at: EventTarget | null) => (at instanceof Element ? at.closest<HTMLElement>(`button, a[href], [role="button"], ${SCRIM}`) : null)

/** The button that opens a sidebar over the chat, or none while it would dock (or has no room of its own). */
function opener(side: Side) {
  const docks = matchMedia(PHONE_QUERY).matches ? 'none' : dockedPanels(innerWidth)
  if (docks === 'both' || (docks === 'sidebar' && side === 'left')) return null
  return document.querySelector<HTMLElement>(
    side === 'left' ? '#root header :is([data-back], [aria-label="Left sidebar"], [aria-label="Sidebar"])' : '[data-chat-header] [aria-label="Right sidebar"]',
  )
}

/** Runs `then` once `ready`, checked each frame; at most a second, so a state that never comes can't leave marks. */
function once(ready: () => boolean, then: () => void) {
  const until = performance.now() + 1000
  const look = () => (ready() || performance.now() > until ? then() : void requestAnimationFrame(look))
  look()
}

// How many times a sheet was moved: one still settling leaves its marks to a newer move.
let moves = 0

/** An open sheet that's being moved, or is landing. x: how far it is from its open place, towards its own side. */
class Moved {
  readonly sheet: HTMLElement
  readonly side: Side
  readonly width: number
  private away = 0
  private landing: Animation | undefined
  private landed: (() => void) | undefined
  /** Which way it was last let go. */
  goesOpen = false
  private readonly nth = ++moves
  constructor(sheet: HTMLElement) {
    this.sheet = sheet
    this.side = sideOf(sheet)
    sheet.dataset.swiped = ''
    this.width = sheet.getBoundingClientRect().width
    this.put(0)
  }
  private get sign() {
    return this.side === 'left' ? -1 : 1
  }
  /** Places it `away` px off its open place (0 open, its width closed), the scrim fading with it. */
  put(away: number) {
    this.away = Math.min(this.width, Math.max(0, away))
    this.sheet.style.translate = `${this.sign * this.away}px`
    const back = scrim()
    if (!back) return
    back.dataset.swiped = ''
    back.style.removeProperty('transition')
    back.style.setProperty('--swiped', String(1 - this.away / (this.width || 1)))
  }
  get open() {
    return 1 - this.away / (this.width || 1)
  }
  get at() {
    return this.away
  }
  /**
   * A finger down while it lands: caught, it stops where it shows now. All but there (a spring's last px take a while),
   * it's there at once instead, and the finger is free to tap: false.
   */
  grab() {
    const shown = Math.abs(parseFloat(getComputedStyle(this.sheet).translate) || 0)
    if (this.landing) this.landing.onfinish = null
    this.landing?.cancel()
    this.landing = undefined
    if (Math.abs(shown - this.away) < 12) {
      this.landed?.()
      return false
    }
    this.put(shown)
    return true
  }
  /** What a tap at x, y is meant for once it's open, leaving it open there; if nothing, it stays where it is. */
  under(x: number, y: number) {
    const at = this.away
    this.put(0)
    const control = pressable(document.elementFromPoint(x, y))
    if (control && this.sheet.contains(control)) return control
    this.put(at)
    return null
  }
  /** Slides on to open or closed from the finger's own speed (landingOf). */
  land(open: boolean, speed: number, done: () => void) {
    this.goesOpen = open
    const from = this.away
    const to = open ? 0 : this.width
    const px = Math.abs(to - from)
    if (px < 1 || typeof this.sheet.animate !== 'function') {
      this.put(to)
      return done()
    }
    // Let go moving the other way (too slowly to turn it), it starts from rest.
    const { ms, easing } = landingOf(px, Math.max(0, open ? speed : -speed))
    this.put(to)
    // A transition: the scrim's opacity is held over Motion's (swipe.css), which an animation can't override.
    scrim()?.style.setProperty('transition', `opacity ${ms}ms ${easing}`)
    this.landing = this.sheet.animate([{ translate: `${this.sign * from}px` }, { translate: `${this.sign * to}px` }], { duration: ms, easing })
    this.landed = done
    this.landing.onfinish = () => {
      this.landing = undefined
      done()
    }
  }
  /** Open and at rest: back to its own styles, once its own way in has run its course under ours. */
  settleOpen() {
    this.sheet.style.removeProperty('translate')
    // Closed meanwhile (a tap opened a space), it slides away as ever, without the marks that would hide it.
    const settled = () => !this.sheet.isConnected || this.sheet.dataset.state !== 'open' || ['', 'none'].includes(this.sheet.style.transform)
    once(() => moves !== this.nth || settled(), () => void (moves === this.nth && clear(this.sheet, scrim())))
  }
  /** Off the screen: closes it as a tap on the scrim does. Its marks hide it until it's gone or put away, or opened again. */
  close() {
    const back = scrim()
    if (back) back.dataset.swiped = 'gone'
    flushSync(() => back?.click())
    this.sheet.style.removeProperty('translate')
    once(() => !this.sheet.isConnected || this.sheet.dataset.state !== 'closed', () => clear(this.sheet, back))
  }
}

function clear(sheet: HTMLElement, back: HTMLElement | null) {
  delete sheet.dataset.swiped
  if (!back) return
  delete back.dataset.swiped
  back.style.removeProperty('--swiped')
  back.style.removeProperty('transition')
}

type Begun = { moved?: Moved; side: Side; opens: boolean; from: number; x: number }
type Touching = { target: EventTarget | null; id: number; x: number; y: number; t: number; samples: Sample[]; begun?: Begun; stop: AbortController; moved?: true; first: boolean }

let touching: Touching | undefined
// Still landing: a finger put down meanwhile catches it.
let landing: Moved | undefined
// The next touch is the first since a swipe. A browser may take it for one that stops its own fling, and send no click for
// a tap (Chromium, for a second or so), so that tap is pressed here instead.
let swiped = false

/** Whether a touch that started here may become a swipe: asked once it goes sideways, so a scroll never waits on it. */
export function maySwipe(target: EventTarget | null, x: number) {
  const root = document.getElementById('root')
  if (!(target instanceof Element) || !root?.contains(target)) return false
  if (x < EDGE_PX || x > innerWidth - EDGE_PX) return false
  if ((window.visualViewport?.scale ?? 1) > 1.05) return false
  if (document.getSelection()?.isCollapsed === false) return false
  if (target.closest(OWNED) || target.closest(LAYER)) return false
  // A popup, dialog or menu over the app takes every touch, wherever it lands.
  if ([...document.querySelectorAll(LAYER)].some((el) => !root.contains(el) && el.getAttribute('data-state') !== 'closed')) return false
  return !scrollsSideways(target, root)
}

/** The sheet a swipe that way moves: the open one, back towards its side, or one it opens. */
function begin(dx: number): Begun | undefined {
  const sheet = openSheet()
  const way: Side = dx > 0 ? 'right' : 'left'
  if (sheet) {
    const side = sideOf(sheet)
    if (side !== way) return undefined
    return { side, opens: false, from: 0, x: 0, ...(!reducedMotion() && { moved: new Moved(sheet) }) }
  }
  const side: Side = way === 'right' ? 'left' : 'right'
  const button = opener(side)
  if (!button) return undefined
  if (reducedMotion()) return { side, opens: true, from: 0, x: 0 }
  const opened = press(button, side)
  if (!opened) return undefined
  const moved = new Moved(opened)
  moved.put(moved.width)
  return { side, opens: true, from: moved.width, x: 0, moved }
}

/** Opens a sidebar by its button; a right sidebar with nothing in it closes again, unseen. */
function press(button: HTMLElement, side: Side): HTMLElement | undefined {
  flushSync(() => button.click())
  const sheet = openSheet()
  if (!sheet || sideOf(sheet) !== side) return undefined
  if (side === 'left' || sheet.querySelector('[role="tabpanel"]')) {
    // The sheet put focus on its first control (sheet.ts): by a finger, that shows no ring.
    const first = document.activeElement
    if (first instanceof HTMLElement && sheet.contains(first)) returnFocus(first)
    return sheet
  }
  const moved = new Moved(sheet)
  moved.close()
  return undefined
}

/** The on-screen keyboard goes as the swipe starts: what was typed stays, and no field is left behind a sidebar. */
function dropKeyboard() {
  const el = document.activeElement
  if (el instanceof HTMLElement && el.matches('input, textarea, [contenteditable="true"]')) el.blur()
}

function start(e: TouchEvent) {
  if (e.touches.length > 1) return cancel()
  const touch = e.changedTouches[0]!
  const { clientX: x, clientY: y } = touch
  const caught = landing?.grab() ? landing : undefined
  landing = undefined
  const stop = new AbortController()
  touching = { target: e.target, id: touch.identifier, x, y, t: e.timeStamp, samples: [{ x, t: e.timeStamp }], stop, first: swiped, ...(caught && { begun: { moved: caught, side: caught.side, opens: false, from: caught.at, x } }) }
  swiped = false
  // The listeners go on the touch's own target: a row redrawn away mid-swipe would no longer reach the document.
  const listen = (type: string, fn: (e: TouchEvent) => void) => e.target!.addEventListener(type, fn as EventListener, { signal: stop.signal, passive: type === 'touchmove' })
  listen('touchmove', move)
  listen('touchend', end)
  listen('touchcancel', cancel)
}

function move(e: TouchEvent) {
  const t = touching
  if (!t) return
  if (e.touches.length > 1) return cancel()
  const touch = [...e.changedTouches].find((c) => c.identifier === t.id)
  if (!touch) return
  const dx = touch.clientX - t.x
  if (Math.hypot(dx, touch.clientY - t.y) >= SLOP_PX) t.moved = true
  if (!t.begun) {
    const way = direction(dx, touch.clientY - t.y)
    if (!way) return
    if (way === 'updown' || e.timeStamp - t.t > PRESS_MS || !maySwipe(t.target, t.x)) return forget()
    dropKeyboard()
    const begun = begin(dx)
    if (!begun) return forget()
    t.begun = { ...begun, x: touch.clientX }
    // The rows under the finger never lift to be reordered now.
    addEventListener('pointermove', (e) => e.stopImmediatePropagation(), { capture: true, signal: t.stop.signal })
  }
  t.samples.push({ x: touch.clientX, t: e.timeStamp })
  if (t.samples.length > 12) t.samples.shift()
  const { moved, side, from, x } = t.begun
  moved?.put(from + (touch.clientX - x) * (side === 'left' ? -1 : 1))
}

function forget() {
  touching?.stop.abort()
  touching = undefined
}

function finish(t: Touching, now: number, letGo: boolean) {
  const { moved, side, opens, x } = t.begun!
  const towardsOpen = side === 'left' ? 1 : -1
  const speed = letGo ? speedOf(t.samples, now) * towardsOpen : 0
  if (letGo) swiped = true
  if (!moved) {
    // Reduce Motion: nothing followed the finger; far or fast enough, it switches.
    const gone = ((t.samples.at(-1)!.x - x) * towardsOpen) / innerWidth
    const far = opens ? gone : -gone
    if (!letGo || !(far > 0.25 || (opens ? speed : -speed) > FLICK)) return
    if (opens) {
      const button = opener(side)
      if (button) flushSync(() => button.click())
    } else scrim()?.click()
    return
  }
  if (!moved.sheet.isConnected || moved.sheet.dataset.state !== 'open') return clear(moved.sheet, scrim())
  // Caught by a finger that then stayed put: a tap on what was sliding in, or it goes on where it was going.
  const still = letGo && !t.moved
  const tapped = still && moved.goesOpen && now - t.t < PRESS_MS ? moved.under(t.x, t.y) : null
  // A touch the browser took back (a call, a second finger) puts it where it was.
  const open = still ? moved.goesOpen : letGo ? endsOpen(moved.open, speed) : !opens
  landing = moved
  moved.land(open, speed, () => {
    if (landing === moved) landing = undefined
    if (!moved.sheet.isConnected || moved.sheet.dataset.state !== 'open') return clear(moved.sheet, scrim())
    if (open) moved.settleOpen()
    else moved.close()
  })
  tapped?.click()
}

function end(e: TouchEvent) {
  const t = touching
  if (!t || ![...e.changedTouches].some((c) => c.identifier === t.id)) return
  forget()
  if (!t.begun) {
    // It never moved: a tap, or a press.
    const control = t.first && e.timeStamp - t.t < PRESS_MS ? pressable(t.target) : null
    if (!control || !e.cancelable) return
    // Not the browser's click too, where it does send one.
    e.preventDefault()
    return control.click()
  }
  // The sheet caught or dragged takes no tap from this finger.
  if (e.cancelable) e.preventDefault()
  finish(t, e.timeStamp, true)
}

function cancel() {
  const t = touching
  forget()
  if (t?.begun) finish(t, 0, false)
}

if (typeof document !== 'undefined') document.addEventListener('touchstart', start, { passive: true, capture: true })
