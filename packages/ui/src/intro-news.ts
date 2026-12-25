// The workspace under the startup intro (setup-screen.tsx, intro-field.ts). Drawing it, and drawing it again for each
// message after the first, held the dots up for half a second at a time, worst when subagents the last quit cut off
// start again as Kothar opens. Nobody can see it yet, so while the dots fly it's only made ready, out of the page's
// layout (main.tsx's Activity: React does that in slices, between frames), and what the core says next waits. Once the
// K stands formed, for half a second, the workspace is laid out and catches up; the rest waits for the hand-off's end.
import { startTransition, useSyncExternalStore } from 'react'
import { idleHeld, whenIdleFree } from './idle-gate.ts'
import { reducedMotion } from './reduced-motion.ts'

/** The longest anything waits, should the intro never go still. */
export const INTRO_NEWS_MS = 5000

let under = false
let played = false
const readers = new Set<() => void>()
let rests: (() => void) | undefined
const setUnder = (next: boolean) => {
  if (under === next) return
  under = next
  readers.forEach((reader) => reader())
}
const subscribe = (reader: () => void) => (readers.add(reader), () => void readers.delete(reader))

/** Whether the workspace is being made ready under the flying dots, and mustn't be laid out yet. */
export const useUnderIntro = () => useSyncExternalStore(subscribe, () => under)

/** The intro stands still, or is about to go on: the workspace is laid out now, with all the core has said. */
export const introRests = () => rests?.()

/** Forgets the intro was here: for tests. */
export function resetIntroNews() {
  under = played = false
  rests = undefined
}

/**
 * Hands the core's messages on in order: at once, or from the first snapshot under a playing intro (idle-gate.ts), when
 * it rests, and from its end at once again. Once a window. A hidden window draws no frames and Reduce Motion has no
 * dots, so there nothing waits.
 */
export function introNews<T extends { type: string }>(deliver: (message: T) => void) {
  let waiting: T[] | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  // Once: a draw as the dots set off for the workspace's lines would hold them up.
  const rest = () => {
    rests = undefined
    setUnder(false)
    waiting?.splice(0).forEach(deliver)
  }
  const end = () => {
    if (!waiting) return
    clearTimeout(timer)
    // The intro leaves the screen in this moment too: the news is drawn just after it, in slices.
    startTransition(rest)
    waiting = undefined
  }
  const push = (message: T) => {
    if (waiting) return void waiting.push(message)
    if (message.type !== 'snapshot' || played || !idleHeld() || document.hidden || reducedMotion()) return deliver(message)
    played = true
    waiting = []
    rests = rest
    timer = setTimeout(end, INTRO_NEWS_MS)
    setUnder(true)
    startTransition(() => deliver(message))
    whenIdleFree(end)
  }
  return { push, end }
}
