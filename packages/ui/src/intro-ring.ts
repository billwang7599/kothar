/// <reference lib="dom" />
// The ring the startup intro's dots gather into while Kothar opens, turning slowly where the K will land. Three pages draw
// it, one after the other: the desktop's start page (packages/desktop/src/start-page.ts), the window's own page before its
// code runs (index.html, by intro-page.ts) and the intro (intro-field.ts), which breaks it up into the K. A page can't
// hand its canvas on, so the ring is worked out from the clock, the window's size and dots that are the same every time:
// each page draws the dots where the last one had them.
//
// The first two write `drawRing` into their HTML as text, so it may use nothing from outside itself: no import, no
// constant of this file, only its arguments.

/** The ring's numbers: ms, CSS pixels, and `dots`, as many as the K has (intro-field.ts), so none is left over. */
export const RING = {
  dots: 870,
  /** The dots set off over `spread` and have all arrived by `form`. */
  form: 600,
  spread: 140,
  /** The least the ring is there before it breaks up, from its first dot: formed, and seen to turn. */
  least: 800,
  /** One turn. */
  turn: 4000,
  radius: 46,
  /** How far off the ring's line a dot sits at most, at its bright end. */
  band: 7,
  /** How far the K's middle is above the window's: the welcome's words are under it (setup-screen.tsx). */
  lift: 45,
}

type RingOptions = {
  /** When its first dot set off, by the computer's clock (ms since 1970). */
  start: number
  colour: string
  /** Reduce Motion: the ring fades in where it is, and stays still. */
  still: boolean
}
/** A dot as it's drawn: where, its radius and how faint. */
export type RingDot = { x: number; y: number; size: number; alpha: number }
export type Ring = {
  /** Every dot at a moment of the computer's clock. */
  at: (time: number) => RingDot[]
  /** Draws dots on the canvas, `alpha` of the way in; the K's go on being drawn with it once the ring has stopped. */
  paint: (dots: RingDot[], colour: string, alpha: number) => void
  /** Takes it off the canvas and stops it. */
  stop: () => void
}

/** Draws the ring on a canvas that covers the window, until it's stopped. Formed, it's turned by the browser's own
 * animations: no frame is drawn, and code that holds the page up doesn't hold the ring up. */
export function drawRing(canvas: HTMLCanvasElement, R: typeof RING, { start, colour, still }: RingOptions): Ring | undefined {
  const c = canvas.getContext('2d')
  if (!c) return
  // Not Math.random: the same dots on every page (mulberry32).
  let seed = 7
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0
    let n = Math.imul(seed ^ (seed >>> 15), seed | 1)
    n = (n + Math.imul(n ^ (n >>> 7), n | 61)) ^ n
    return ((n ^ (n >>> 14)) >>> 0) / 2 ** 32
  }
  const clamp = (n: number) => Math.min(1, Math.max(0, n))
  const dots = Array.from({ length: R.dots }, () => {
    // How far behind the ring's bright end it is: fainter, smaller and closer to the line all the way round.
    const behind = random()
    const side = Math.floor(random() * 4)
    const along = random()
    const past = side % 3 ? 1.05 : -0.05
    return {
      angle: -behind * 2 * Math.PI,
      radius: R.radius + (random() + random() - 1) * R.band * (1 - behind * 0.6),
      alpha: 1 - behind * 0.8,
      size: 1.25 - behind * 0.45,
      // It sets off just past one of the window's four edges, 0–1 across and down.
      fromX: side % 2 ? past : along,
      fromY: side % 2 ? along : past,
      delay: random() * R.spread,
    }
  })
  let width = 0
  let height = 0
  let frame = 0
  let moving: Animation | undefined

  const at = (time: number) => {
    const turned = still ? -Math.PI / 2 : ((time % R.turn) / R.turn) * 2 * Math.PI
    return dots.map((d) => {
      const angle = turned + d.angle
      const x = width / 2 + Math.cos(angle) * d.radius
      const y = height / 2 - R.lift + Math.sin(angle) * d.radius
      const t = still ? 1 : clamp((time - start - d.delay) / (R.form - R.spread))
      const left = (1 - t) ** 4
      return {
        x: x + (d.fromX * width - x) * left,
        y: y + (d.fromY * height - y) * left,
        size: d.size * (1 + left * 0.6),
        alpha: d.alpha * clamp(t * 6),
      }
    })
  }

  const paint: Ring['paint'] = (dots, colour, alpha) => {
    c.fillStyle = colour
    // One path for each of a dozen steps of faintness, not one per dot: finer than the eye tells apart on dots this small.
    const steps: RingDot[][] = []
    for (const d of dots) (steps[Math.ceil(d.alpha * 12)] ??= []).push(d)
    steps.forEach((same, step) => {
      if (!step) return
      c.globalAlpha = (step / 12) * alpha
      c.beginPath()
      for (const { x, y, size } of same) {
        c.moveTo(x + size, y)
        c.arc(x, y, size, 0, Math.PI * 2)
      }
      c.fill()
    })
    c.globalAlpha = 1
  }
  const draw = () => {
    const time = performance.timeOrigin + performance.now()
    c.clearRect(0, 0, width, height)
    paint(at(time), colour, 1)
    if (still || time - start >= R.form) {
      if (canvas.animate) {
        moving = canvas.animate(still ? { opacity: [0, 1] } : { transform: ['rotate(0)', 'rotate(360deg)'] }, still ? 200 : { duration: R.turn, iterations: Infinity })
        // On the clock from the moment drawn, or the fade from the ring's start: not from when the browser gets to it.
        moving.startTime = (still ? start : time) - performance.timeOrigin
        return
      }
      if (still) return
    }
    frame = requestAnimationFrame(draw)
  }
  // The window's size is read here only, never in a frame.
  const begin = () => {
    cancelAnimationFrame(frame)
    moving?.cancel()
    const dpr = devicePixelRatio || 1
    width = canvas.clientWidth
    height = canvas.clientHeight
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    c.setTransform(dpr, 0, 0, dpr, 0, 0)
    canvas.style.transformOrigin = `50% ${height / 2 - R.lift}px`
    draw()
  }
  addEventListener('resize', begin)
  begin()
  return {
    at,
    paint,
    stop() {
      removeEventListener('resize', begin)
      cancelAnimationFrame(frame)
      moving?.cancel()
      c.clearRect(0, 0, width, height)
    },
  }
}
