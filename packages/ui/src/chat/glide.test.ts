import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ease, glide, GLIDE_FRAME_MS, GLIDE_LATE, GLIDE_MAX_MS, GLIDE_MIN_MS, GLIDE_WAIT_MS, glideFrom, glideMs, glideStep, type GlideView } from './glide.ts'

describe('the curve', () => {
  test('starts slow, is fastest in the middle, and rests on the end without overshooting', () => {
    expect(ease(0)).toBe(0)
    expect(ease(1)).toBe(1)
    expect(ease(0.5)).toBeCloseTo(0.5)
    const speed = (t: number) => (ease(t + 0.01) - ease(t)) / 0.01
    expect(speed(0)).toBeLessThan(0.05)
    expect(speed(0.49)).toBeGreaterThan(speed(0.2))
    expect(speed(0.98)).toBeLessThan(0.05)
    for (let t = 0; t < 1; t += 0.01) {
      expect(ease(t + 0.01)).toBeGreaterThanOrEqual(ease(t))
      expect(ease(t)).toBeLessThanOrEqual(1)
    }
    expect(ease(-1)).toBe(0)
    expect(ease(2)).toBe(1)
  })

  test('takes longer for farther, within its bounds', () => {
    expect(glideMs(0, 800)).toBe(GLIDE_MIN_MS)
    expect(glideMs(400, 800)).toBeGreaterThan(GLIDE_MIN_MS)
    expect(glideMs(400, 800)).toBeLessThan(GLIDE_MAX_MS)
    expect(glideMs(1_000_000, 800)).toBe(GLIDE_MAX_MS)
  })

  test('far from the bottom, starts a screen and a half above it rather than going through everything between', () => {
    expect(glideFrom(0, 900, 800)).toBe(0)
    expect(glideFrom(0, 1200, 800)).toBe(0)
    // Just past the most it glides: from that far above, so the two never differ by more than a pixel.
    expect(glideFrom(0, 1201, 800)).toBe(1)
    expect(glideFrom(0, 100_000, 800)).toBe(98_800)
  })
})

describe('one step', () => {
  test('covers the share of what is left that the curve gives the time, and lands on the bottom at the end', () => {
    expect(glideStep(0, 1000, 0, 0.5)).toBeCloseTo(500)
    // Half way, then the rest: the second half of the curve covers all that's left.
    expect(glideStep(500, 1000, 0.5, 1)).toBe(1000)
    expect(glideStep(500, 1000, 0.5, 0.75)).toBeCloseTo(500 + 500 * ((ease(0.75) - 0.5) / 0.5))
  })

  test('re-aims at a bottom that grew, and at a view moved by rows loading above', () => {
    // The reply grew by 400 px since the last frame: the view is aimed at the new bottom.
    expect(glideStep(500, 1400, 0.5, 1)).toBe(1400)
    const mid = glideStep(500, 1400, 0.5, 0.75)
    expect(mid).toBeGreaterThan(glideStep(500, 1000, 0.5, 0.75))
    // A page let go of above moved the view up 300 px: it carries on from there, still landing on the bottom.
    expect(glideStep(200, 700, 0.5, 1)).toBe(700)
  })

  test('never goes back up or past the bottom', () => {
    let top = 0
    let at = 0
    for (let t = 0.1; t <= 1.0001; t += 0.1) {
      const next = glideStep(top, 1000, at, Math.min(1, t))
      expect(next).toBeGreaterThanOrEqual(top)
      expect(next).toBeLessThanOrEqual(1000)
      ;[top, at] = [next, Math.min(1, t)]
    }
    expect(top).toBe(1000)
  })
})

describe('a glide run frame by frame', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  const frame = (step: () => void) => setTimeout(step, 16) as unknown as number
  const cancel = (id: number) => clearTimeout(id)
  const now = () => Date.now()
  const list = (top: number, bottom: number, height = 800) => {
    const seen: number[] = []
    const view: GlideView & { at: number; end: number; seen: number[] } = {
      at: top,
      end: bottom,
      seen,
      top: () => view.at,
      setTop: (px) => {
        view.at = Math.min(px, view.end)
        seen.push(view.at)
      },
      bottom: () => view.end,
      height: () => height,
    }
    return view
  }

  test('lands on the bottom within the longest glide, speeding up then slowing down', () => {
    const view = list(0, 1000)
    const done = vi.fn()
    glide(view, done, frame, cancel, now)
    vi.advanceTimersByTime(GLIDE_MAX_MS + 50)
    expect(done).toHaveBeenCalledOnce()
    expect(view.at).toBe(1000)
    const steps = view.seen.slice(1).map((top, i) => top - view.seen[i]!)
    const top = Math.max(...steps)
    const fastest = steps.indexOf(top)
    expect(steps[0]!).toBeLessThan(top)
    expect(steps.at(-1)!).toBeLessThan(top)
    expect(fastest).toBeGreaterThan(0)
    expect(fastest).toBeLessThan(steps.length - 1)
  })

  test('a far bottom: jumps to a screen and a half above it first, then glides the rest', () => {
    const view = list(0, 100_000)
    const done = vi.fn()
    glide(view, done, frame, cancel, now)
    vi.advanceTimersByTime(20)
    expect(view.seen[0]).toBe(98_800)
    vi.advanceTimersByTime(GLIDE_MAX_MS + 50)
    expect(view.at).toBe(100_000)
    expect(done).toHaveBeenCalledOnce()
  })

  test('a reply streaming in as it goes: lands on the live bottom', () => {
    const view = list(0, 1200)
    let landed: { at: number; end: number } | undefined
    const done = vi.fn(() => (landed = { at: view.at, end: view.end }))
    glide(view, done, frame, cancel, now)
    for (let ms = 0; ms < GLIDE_MAX_MS + 50; ms += 16) {
      view.end += 30
      vi.advanceTimersByTime(16)
    }
    expect(done).toHaveBeenCalledOnce()
    // On the bottom as it was in the frame it landed, which had grown by hundreds of px since the start.
    expect(landed!.at).toBe(landed!.end)
    expect(landed!.end).toBeGreaterThan(1400)
  })

  test('a long frame (the latest part drawing) pauses it rather than skipping to the end', () => {
    const view = list(0, 1000)
    const done = vi.fn()
    let stall = true
    const slow = (step: () => void) => {
      const ms = stall && view.seen.length === 4 ? 400 : 16
      if (ms === 400) stall = false
      return setTimeout(step, ms) as unknown as number
    }
    glide(view, done, slow, cancel, now)
    vi.advanceTimersByTime(16 * 4 + 400 + 1)
    expect(done).not.toHaveBeenCalled()
    expect(view.at).toBeLessThan(1000)
    vi.advanceTimersByTime(GLIDE_MAX_MS)
    expect(done).toHaveBeenCalledOnce()
    expect(view.at).toBe(1000)
    expect(GLIDE_FRAME_MS).toBeLessThan(GLIDE_MAX_MS / 4)
  })

  test('a page janky throughout still lands by twice its length', () => {
    const view = list(0, 1000)
    const done = vi.fn()
    glide(view, done, (step) => setTimeout(step, 200) as unknown as number, cancel, now)
    vi.advanceTimersByTime(200 + GLIDE_MAX_MS * GLIDE_LATE + 200)
    expect(done).toHaveBeenCalledOnce()
    expect(view.at).toBe(1000)
  })

  test('rows going in above on the way: a screen and a half above the bottom again, not one leap down', () => {
    const view = list(0, 1000)
    const done = vi.fn()
    glide(view, done, frame, cancel, now)
    vi.advanceTimersByTime(16 * 5)
    view.end += 300_000
    vi.advanceTimersByTime(16)
    expect(view.at).toBeGreaterThanOrEqual(view.end - 1200)
    expect(view.at).toBeLessThan(view.end - 600)
    vi.advanceTimersByTime(GLIDE_MAX_MS)
    expect(view.at).toBe(view.end)
    expect(done).toHaveBeenCalledOnce()
  })

  test('cancelling stops it at once, where it is', () => {
    const view = list(0, 1000)
    const done = vi.fn()
    const stop = glide(view, done, frame, cancel, now)
    vi.advanceTimersByTime(100)
    stop()
    const at = view.at
    vi.advanceTimersByTime(1000)
    expect(view.at).toBe(at)
    expect(at).toBeLessThan(1000)
    expect(done).not.toHaveBeenCalled()
  })

  test('waits for what it goes to to show, and starts its clock then', () => {
    const view = list(0, 600)
    let ready = false
    view.ready = () => ready
    const done = vi.fn()
    glide(view, done, frame, cancel, now)
    vi.advanceTimersByTime(300)
    expect(view.seen).toEqual([])
    ready = true
    view.end = 50_000
    vi.advanceTimersByTime(40)
    expect(view.seen[0]).toBe(48_800)
    expect(done).not.toHaveBeenCalled()
    vi.advanceTimersByTime(GLIDE_MAX_MS + 50)
    expect(view.at).toBe(50_000)
    expect(done).toHaveBeenCalledOnce()
  })

  test('never ready: jumps to the bottom after a while rather than leaving the button doing nothing', () => {
    const view = list(0, 600)
    view.ready = () => false
    const done = vi.fn()
    glide(view, done, frame, cancel, now)
    vi.advanceTimersByTime(GLIDE_WAIT_MS + 50)
    expect(view.at).toBe(600)
    expect(done).toHaveBeenCalledOnce()
  })
})
