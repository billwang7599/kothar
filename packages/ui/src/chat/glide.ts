// The ↓ button's glide to the bottom, and sending's to the message just sent: it starts slow, speeds up, and settles on
// its end (the "bottom" below) without overshooting. Pure, so it can be tested without a browser; chat.tsx runs it once
// a frame (requestAnimationFrame) from the click or the send.

/** Shortest and longest glide, whatever the distance: short hops still read as motion, long ones never drag. */
export const GLIDE_MIN_MS = 260
export const GLIDE_MAX_MS = 420
/** The most a glide moves, in screens: farther than this, it first jumps to this far above the bottom. */
export const GLIDE_VIEWS = 1.5

/** Ease in and out (cubic): slow for a moment, fastest in the middle, slowing to rest on the end. */
export const ease = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)

/** A glide's shortest and longest time and its reach in screens: farther than that, it jumps to that far off first. */
export type GlideTiming = { minMs: number; maxMs: number; views: number }

/** The ↓ button's glide to the bottom. */
export const GLIDE: GlideTiming = { minMs: GLIDE_MIN_MS, maxMs: GLIDE_MAX_MS, views: GLIDE_VIEWS }

/**
 * Sending's glide to the message just sent: it shows within a fifth of a second however far up the view was. The
 * browser's own smooth scroll took longer the farther it went (1.4 s from 7,000 px up) and started slowly, aimed where
 * the message was when it began while rows on the way changed size; from half a screen off, this is a short settle.
 */
export const SEND_GLIDE: GlideTiming = { minMs: 100, maxMs: 160, views: 0.5 }

/** How long a glide over `px` takes, in a view `view` tall: longer for farther, within its minMs..maxMs. */
export const glideMs = (px: number, view: number, timing: GlideTiming = GLIDE) =>
  Math.round(timing.minMs + (timing.maxMs - timing.minMs) * Math.min(1, Math.max(0, px) / Math.max(1, view * timing.views)))

/** Where a glide starts from: where the view is, or `views` screens above the bottom when it's farther. */
export const glideFrom = (top: number, bottom: number, view: number, views = GLIDE_VIEWS) => Math.max(top, bottom - view * views)

/**
 * One frame of a glide: where the view goes next, given where it is now (`top`), where the bottom is now (`bottom`,
 * read again each frame as a streamed reply grows it), and how far along the glide was at the last frame and is now
 * (0..1, by time). Each frame covers the share of what's left that the curve gives this stretch of time, so a bottom
 * that moves, or a view moved by rows loading above it, is re-aimed at, and at 1 the view is exactly on the bottom.
 */
export const glideStep = (top: number, bottom: number, before: number, now: number) => {
  const done = ease(before)
  if (now >= 1 || done >= 1) return bottom
  const share = (ease(now) - done) / (1 - done)
  return top + (bottom - top) * Math.max(0, share)
}

/** The most of its clock one frame moves a glide on: a long frame (the latest part drawing) pauses it, not skips it. */
export const GLIDE_FRAME_MS = 50

/** However many long frames, a glide lands by this many times its length. */
export const GLIDE_LATE = 2

/** How long a glide waits for what it scrolls (the latest part, after a window far back is let go of) to show. */
export const GLIDE_WAIT_MS = 1000

/** What a glide moves: a scrolling list, read and moved through these so tests need no layout. */
export type GlideView = {
  top: () => number
  setTop: (px: number) => void
  /** The bottom to land on, read each frame. */
  bottom: () => number
  /** The view's height. */
  height: () => number
  /** False while what the glide is going to isn't drawn yet (it waits, up to GLIDE_WAIT_MS, then jumps). */
  ready?: () => boolean
  /** How long it takes and how far it reaches: the ↓ button's (GLIDE) unless said. */
  timing?: GlideTiming
}

/**
 * Glides `view` to its bottom, one step a frame, and calls `done` once it lands. Returns a cancel, which stops it at
 * once where it is (`done` isn't called). The clock starts on the first frame the view is ready, and moves on at
 * most GLIDE_FRAME_MS a frame (and at least by GLIDE_LATE times the wall clock).
 */
export const glide = (
  view: GlideView,
  done: () => void,
  frame: (step: () => void) => number = requestAnimationFrame,
  cancelFrame: (id: number) => void = cancelAnimationFrame,
  now: () => number = () => performance.now(),
) => {
  const timing = view.timing ?? GLIDE
  const asked = now()
  let last: number | undefined
  let started = 0
  let spent = 0
  let ms = 0
  let at = 0
  let id = 0
  const step = () => {
    const t = now()
    if (last === undefined) {
      if (view.ready && !view.ready()) {
        if (t - asked <= GLIDE_WAIT_MS) return void (id = frame(step))
        view.setTop(view.bottom())
        return done()
      }
      ms = glideMs(view.bottom() - glideFrom(view.top(), view.bottom(), view.height(), timing.views), view.height(), timing)
      last = started = t
    }
    spent += Math.min(t - last, GLIDE_FRAME_MS)
    last = t
    // Far from the bottom, at the start or because rows went in above on the way: its reach above it first.
    const from = glideFrom(view.top(), view.bottom(), view.height(), timing.views)
    if (from !== view.top()) view.setTop(from)
    // However janky the page, it lands by twice its length.
    const p = Math.min(1, Math.max(spent / ms, (t - started) / (ms * GLIDE_LATE)))
    view.setTop(glideStep(view.top(), view.bottom(), at, p))
    at = p
    if (p >= 1) return done()
    id = frame(step)
  }
  id = frame(step)
  return () => cancelFrame(id)
}
