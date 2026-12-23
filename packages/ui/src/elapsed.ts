import { useMemo, useSyncExternalStore } from 'react'

/**
 * Live elapsed times for extension panels (`since` on a list row, the `elapsed` node). One clock ticks for all of them,
 * only while something shows one and the window is visible. Each subscriber re-renders only when its own text changes,
 * so past an hour a row redraws once a minute and the rest of the panel never does.
 */

const TICK_MS = 1000

// The same format as the Processes extension's duration(); a test pins the two together.
export function elapsed(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${s % 60}s`
  const h = Math.floor(m / 60)
  return h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`
}

let now = Date.now()
const listeners = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | undefined

const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'

function tick() {
  now = Date.now()
  for (const listener of listeners) listener()
}

function sync() {
  const run = listeners.size > 0 && !hidden()
  if (run && timer === undefined) {
    tick()
    timer = setInterval(tick, TICK_MS)
  } else if (!run && timer !== undefined) {
    clearInterval(timer)
    timer = undefined
  }
}

if (typeof document !== 'undefined') document.addEventListener('visibilitychange', sync)

function subscribe(listener: () => void) {
  listeners.add(listener)
  sync()
  return () => {
    listeners.delete(listener)
    sync()
  }
}

/** Tests: stops the clock and drops its listeners, so the next test starts it afresh (on fake timers, if it uses them). */
export function resetClockForTests() {
  listeners.clear()
  clearInterval(timer)
  timer = undefined
  now = Date.now()
}

export function useElapsed(since: number) {
  return useSyncExternalStore(subscribe, () => elapsed(now - since))
}

// While the clock is stopped (nothing subscribed yet, or the window hidden), the time to the second, so the first
// render isn't from a stale tick and two reads in one render agree.
const nowSnapshot = () => (timer === undefined ? Math.floor(Date.now() / TICK_MS) * TICK_MS : now)

/** The current time in ms, from the same clock: for words that age, such as "Updated 5 min ago" or "resets in 2 hr". */
export function useNow() {
  return useSyncExternalStore(subscribe, nowSnapshot, nowSnapshot)
}

/** Listens to the clock until `at` (ms) has passed, then lets it go, so a time already past costs nothing. */
const until = (at: number) => (listener: () => void) => {
  if (!(Date.now() < at)) return () => {}
  let off = subscribe(() => {
    if (now >= at) off()
    listener()
  })
  return () => off()
}

/** Whether the time `at` (ms) has passed, NaN counting as passed: redraws once, as it passes. */
export function usePassed(at: number) {
  // The last tick counts too: the one that saw `at` pass stops the clock, and the stopped clock's time is to the second,
  // which may still be before `at`.
  return useSyncExternalStore(useMemo(() => until(at), [at]), () => !(Math.max(now, nowSnapshot()) < at))
}

/**
 * A ref callback that writes a live time straight into its node on the same clock, so a ticking time never redraws
 * the row, list or chat around it: `words(ms since)` is written when it changes, once a second at most, and only
 * while the window is visible. The node's text is the helper's alone (render it with no children). React calls the
 * returned cleanup when the node goes or the callback changes, so make it once per `since` (LiveTime does).
 */
export function tickText(since: number, words: (ms: number) => string = elapsed) {
  return (node: HTMLElement | null) => {
    if (!node) return
    let shown = ''
    const write = (at: number) => {
      const text = words(at - since)
      if (text !== shown) node.textContent = shown = text
    }
    // Written now, for the first paint: the clock may be running already and not tick for up to a second.
    write(Date.now())
    const listener = () => write(now)
    return subscribe(listener)
  }
}
