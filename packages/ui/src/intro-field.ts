// The setup screen's particle field (setup-screen.tsx). Each time the app opens, dots drift in from the window's edges and
// settle into Kothar's mark, the stencil K of the app icon. The solid K takes over from them, a light passes over it
// once, and the canvas stops drawing. When the intro leaves, the dots loosen into the slow swirl that sits behind the
// rest of setup. This converging intro belongs to the app's startup only: the website and the rest of the app never use it.
//
// No effects: everything is wired from ref callbacks. `canvas` goes on the canvas and `mark` on an empty box in the
// intro where the K should land; the box going (its cleanup) releases the dots. A screen that opens past the intro has
// no box, so its canvas goes straight to the swirl. Reduced motion: the K fades in plainly, and the swirl is one still frame.

/** The K from packages/desktop/assets/icon.svg, in its 1024 grid. Copied here: the icon files are never edited for this. */
const K_PATH =
  'M251.8 712.4V299.6H400V482L599.8 299.6H783.4L601 468.2L788.2 712.4H607.6L491.8 557L400 631.4V712.4Z'
const K_BOX = { x: 251.8, y: 299.6, width: 536.4, height: 412.8 }
/** The icon's horizontal cut, the same as the website's KOTHAR wordmark. */
const K_CUT = { y: 489, height: 26 }

/** When the last dot lands and the solid K has come in, in ms from the intro's start. The copy appears then. */
export const FORM_MS = 1700
const SPREAD_MS = 460 // the stagger: dots set off over this long, left side first
const TRAVEL_MS = [900, 1180] as const
const SOLID_MS = [1250, 1700] as const // the solid K fades in over the last of the travel
const SHIMMER_MS = [1700, 2400] as const // one pass of light, then nothing moves
const RELEASE_MS = 1100
const KEEP_MS = 260 // how long the solid K takes to go once its dots let go
const SWIRL_DOTS = 240

type Dot = {
  /** Where it lands, 0–1 across and down the K's box. */
  u: number
  v: number
  /** Where it sets off, 0–1 across and down the window (just past an edge). */
  fromX: number
  fromY: number
  /** How far its path bows sideways, as a share of its length. */
  bow: number
  delay: number
  travel: number
  size: number
  /** Its last drawn place, where a release starts from. */
  x: number
  y: number
  // The swirl.
  angle: number
  ring: number
  speed: number
  swirlSize: number
  phase: number
}

const easeOut = (t: number) => 1 - (1 - t) ** 5 // close to --ease, cubic-bezier(0.16, 1, 0.3, 1)
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)
const clamp = (t: number) => Math.min(1, Math.max(0, t))
const now = () => performance.now()

export type Field = {
  canvas: (canvas: HTMLCanvasElement | null) => (() => void) | undefined
  mark: (box: HTMLElement | null) => (() => void) | undefined
  /** Jumps to the formed K: no travel, no shimmer. */
  skip: () => void
}

export function reducedMotion() {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function createField(): Field {
  let canvas: HTMLCanvasElement | null = null
  let ctx: CanvasRenderingContext2D | null = null
  let box: HTMLElement | null = null
  let dots: Dot[] = []
  let k: Path2D | null = null
  /** When the K started forming; undefined while there's no box yet. */
  let formStart: number | undefined
  /** When the dots were let go into the swirl. */
  let released: number | undefined
  let frame = 0
  let last = 0
  let still = false
  let lastRect: { x: number; y: number; scale: number } | undefined

  const sizeCanvas = () => {
    const c = canvas!
    const dpr = window.devicePixelRatio || 1
    const width = c.clientWidth
    const height = c.clientHeight
    if (c.width !== Math.round(width * dpr) || c.height !== Math.round(height * dpr)) {
      c.width = Math.round(width * dpr)
      c.height = Math.round(height * dpr)
    }
    ctx!.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx!.clearRect(0, 0, width, height)
    return { width, height }
  }

  /** The box the K lands in, in canvas pixels, kept to the K's own shape. */
  const markRect = () => {
    const at = box!.getBoundingClientRect()
    const origin = canvas!.getBoundingClientRect()
    const scale = Math.min(at.width / K_BOX.width, at.height / K_BOX.height)
    const width = K_BOX.width * scale
    const height = K_BOX.height * scale
    return { x: at.left - origin.left + (at.width - width) / 2, y: at.top - origin.top + (at.height - height) / 2, scale }
  }

  /** Dots on a staggered grid inside the K, skipping its cut. */
  const makeDots = () => {
    k ??= new Path2D(K_PATH)
    const grid = 13
    const found: Dot[] = []
    ctx!.save()
    ctx!.setTransform(1, 0, 0, 1, 0, 0)
    for (let row = 0, y = K_BOX.y + grid / 2; y < K_BOX.y + K_BOX.height; row++, y += grid * 0.87) {
      for (let x = K_BOX.x + (row % 2 ? grid : grid / 2); x < K_BOX.x + K_BOX.width; x += grid) {
        if (y > K_CUT.y - 3 && y < K_CUT.y + K_CUT.height + 3) continue
        if (!ctx!.isPointInPath(k, x, y)) continue
        found.push(dot((x - K_BOX.x) / K_BOX.width, (y - K_BOX.y) / K_BOX.height))
      }
    }
    ctx!.restore()
    // Shuffled, so the dots that stay for the swirl come from all over the K.
    for (let i = found.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[found[i], found[j]] = [found[j]!, found[i]!]
    }
    return found
  }

  const dot = (u: number, v: number): Dot => {
    // Set off from a random point just past one of the four edges.
    const side = Math.floor(Math.random() * 4)
    const along = Math.random()
    const past = 0.02 + Math.random() * 0.05
    const [fromX, fromY] =
      side === 0 ? [along, -past] : side === 1 ? [1 + past, along] : side === 2 ? [along, 1 + past] : [-past, along]
    return {
      u,
      v,
      fromX,
      fromY,
      bow: (Math.random() - 0.5) * 0.5,
      delay: (u * 0.6 + Math.random() * 0.4) * SPREAD_MS,
      travel: TRAVEL_MS[0] + Math.random() * (TRAVEL_MS[1] - TRAVEL_MS[0]),
      size: 0.85 + Math.random() * 0.35,
      x: NaN,
      y: NaN,
      angle: Math.random() * Math.PI * 2,
      ring: 0.55 + (Math.random() - 0.5) * (Math.random() < 0.7 ? 0.35 : 1.4),
      speed: (0.04 + Math.random() * 0.1) * (Math.random() < 0.5 ? 1 : -1),
      swirlSize: 0.6 + Math.random() * 1.6,
      phase: Math.random() * Math.PI * 2,
    }
  }

  /** Swirl dots for a screen that opens past the intro. */
  const swirlDots = () => Array.from({ length: SWIRL_DOTS }, () => dot(Math.random(), Math.random()))

  const swirlAt = (d: Dot, t: number, width: number, height: number) => {
    const angle = d.angle + t * d.speed
    const r = Math.min(width, height) * 0.5 * d.ring * (1 + Math.sin(t * 0.6 + d.phase) * 0.05)
    return {
      x: width / 2 + Math.cos(angle) * r,
      y: height / 2 + Math.sin(angle) * r * 0.62,
      alpha: Math.max(0.08, 0.85 - Math.abs(d.ring - 0.55) * 0.7) * (0.55 + 0.45 * Math.sin(t + d.phase)),
    }
  }

  const colours = () => ({
    accent: getComputedStyle(canvas!).color,
    ink: getComputedStyle(canvas!.parentElement ?? canvas!).color,
  })

  const fillK = (rect: ReturnType<typeof markRect>, alpha: number, ink: string) => {
    const c = ctx!
    c.save()
    c.translate(rect.x, rect.y)
    c.scale(rect.scale, rect.scale)
    c.translate(-K_BOX.x, -K_BOX.y)
    c.globalAlpha = alpha
    c.fillStyle = ink
    c.fill(k!)
    // The stencil cut, taken out of the K as in the icon.
    c.globalCompositeOperation = 'destination-out'
    c.globalAlpha = 1
    c.fillRect(K_BOX.x - 2, K_CUT.y, K_BOX.width + 4, K_CUT.height)
    c.restore()
  }

  /** The intro: dots travelling to the K, the solid K, its one shimmer. Says whether anything is still moving. */
  const drawForming = (elapsed: number) => {
    const { width, height } = sizeCanvas()
    const c = ctx!
    const rect = markRect()
    const { accent, ink } = colours()
    const solid = still ? clamp(elapsed / 400) : clamp((elapsed - SOLID_MS[0]) / (SOLID_MS[1] - SOLID_MS[0]))
    if (!still && solid < 1) {
      c.fillStyle = accent
      for (const d of dots) {
        const t = clamp((elapsed - d.delay) / d.travel)
        const e = easeOut(t)
        const toX = rect.x + d.u * K_BOX.width * rect.scale
        const toY = rect.y + d.v * K_BOX.height * rect.scale
        const fromX = d.fromX * width
        const fromY = d.fromY * height
        // A gentle bow: a quadratic curve through a point pushed sideways off the straight line.
        const midX = (fromX + toX) / 2 - (toY - fromY) * d.bow
        const midY = (fromY + toY) / 2 + (toX - fromX) * d.bow
        d.x = (1 - e) ** 2 * fromX + 2 * (1 - e) * e * midX + e * e * toX
        d.y = (1 - e) ** 2 * fromY + 2 * (1 - e) * e * midY + e * e * toY
        // Faint while far, full once landed, then giving way to the solid K.
        c.globalAlpha = (0.25 + 0.75 * clamp(t * 1.6)) * (1 - solid) * clamp(t * 8)
        c.beginPath()
        c.arc(d.x, d.y, d.size * (1 + (1 - e) * 0.6), 0, Math.PI * 2)
        c.fill()
      }
    }
    if (solid > 0) fillK(rect, solid, ink)
    const shimmer = still ? 1 : clamp((elapsed - SHIMMER_MS[0]) / (SHIMMER_MS[1] - SHIMMER_MS[0]))
    if (shimmer > 0 && shimmer < 1) {
      // A soft band of the accent crossing the K once, left to right, drawn only over the K.
      const kWidth = K_BOX.width * rect.scale
      const centre = rect.x - kWidth * 0.3 + easeInOut(shimmer) * kWidth * 1.6
      const band = c.createLinearGradient(centre - kWidth * 0.22, rect.y, centre + kWidth * 0.22, rect.y + kWidth * 0.12)
      band.addColorStop(0, 'transparent')
      band.addColorStop(0.5, accent)
      band.addColorStop(1, 'transparent')
      c.save()
      c.globalCompositeOperation = 'source-atop'
      c.globalAlpha = 0.6
      c.fillStyle = band
      c.fillRect(0, 0, width, height)
      c.restore()
    }
    c.globalAlpha = 1
    lastRect = rect
    if (still || solid >= 1) {
      // The dots wait in their landed places, where a release starts from.
      for (const d of dots) {
        d.x = rect.x + d.u * K_BOX.width * rect.scale
        d.y = rect.y + d.v * K_BOX.height * rect.scale
      }
    }
    return still ? solid < 1 : shimmer < 1
  }

  /** After the intro: the K's dots loosening into the swirl, then the swirl. Says whether it's still loosening. */
  const drawSwirl = (time: number, sinceRelease: number) => {
    const { width, height } = sizeCanvas()
    const c = ctx!
    const t = time / 1000
    const p = still ? 1 : easeInOut(clamp(sinceRelease / RELEASE_MS))
    c.fillStyle = colours().accent
    dots.forEach((d, i) => {
      const at = swirlAt(d, t, width, height)
      const placed = !Number.isNaN(d.x)
      if (i >= SWIRL_DOTS) {
        // The dots the swirl doesn't need drift out a little and fade.
        if (!placed || p >= 1) return
        c.globalAlpha = (1 - p) * 0.8
        c.beginPath()
        c.arc(d.x + (at.x - d.x) * p * 0.25, d.y + (at.y - d.y) * p * 0.25, d.size, 0, Math.PI * 2)
        c.fill()
        return
      }
      const x = placed ? d.x + (at.x - d.x) * p : at.x
      const y = placed ? d.y + (at.y - d.y) * p : at.y
      c.globalAlpha = placed ? 0.8 + (at.alpha - 0.8) * p : at.alpha
      c.beginPath()
      c.arc(x, y, placed ? d.size + (d.swirlSize - d.size) * p : d.swirlSize, 0, Math.PI * 2)
      c.fill()
    })
    // The solid K goes quickly as its dots let go, where it was last drawn (its box has gone).
    if (lastRect && !still && sinceRelease < KEEP_MS) fillK(lastRect, 1 - sinceRelease / KEEP_MS, colours().ink)
    c.globalAlpha = 1
    if (p >= 1 && dots.length > SWIRL_DOTS) dots = dots.slice(0, SWIRL_DOTS)
    return p < 1
  }

  const resting = () => document.hidden || document.documentElement.hasAttribute('data-unfocused')

  // Its own clock, not the frame's timestamp, so the K's start (taken from the same clock) lines up with every frame.
  const tick = () => {
    const time = now()
    frame = 0
    if (!canvas || !ctx) return
    if (released !== undefined) {
      const loosening = time - released < RELEASE_MS
      // The swirl runs at 30 frames a second at most and holds while the window is unfocused or hidden.
      if (!loosening && !still && (resting() || time - last < 1000 / 30)) {
        if (!still) frame = requestAnimationFrame(tick)
        return
      }
      last = time
      drawSwirl(time, time - released)
      if (!still) frame = requestAnimationFrame(tick)
      return
    }
    if (box && formStart !== undefined) {
      if (drawForming(time - formStart)) frame = requestAnimationFrame(tick)
      // Formed: nothing moves until the intro goes, or the window resizes.
      return
    }
    // No intro on this screen: straight to the swirl.
    if (!dots.length) dots = swirlDots()
    released = time - RELEASE_MS
    tick()
  }

  const kick = () => {
    if (!frame && canvas && ctx) frame = requestAnimationFrame(tick)
  }

  const redraw = () => {
    if (box && formStart !== undefined && released === undefined) kick()
    else if (still && released !== undefined) kick()
  }

  return {
    canvas(node) {
      if (!node) return
      let context: CanvasRenderingContext2D | null = null
      try {
        context = node.getContext('2d')
      } catch {
        return
      }
      if (!context) return
      canvas = node
      ctx = context
      still = reducedMotion()
      if (box && formStart !== undefined && !dots.length) dots = makeDots()
      // The first frame decides: a box means the intro, none means the swirl.
      kick()
      window.addEventListener('resize', redraw)
      return () => {
        cancelAnimationFrame(frame)
        frame = 0
        window.removeEventListener('resize', redraw)
        canvas = null
        ctx = null
      }
    },
    mark(node) {
      if (!node) return
      box = node
      // A box back again (React's development double mount, say) forms the K afresh.
      if (released !== undefined || formStart === undefined) formStart = now()
      released = undefined
      if (ctx && !dots.length) dots = makeDots()
      kick()
      return () => {
        box = null
        // Let go: the dots loosen into the swirl from where they were.
        released = now()
        kick()
      }
    },
    skip() {
      if (formStart === undefined || released !== undefined) return
      formStart = now() - SHIMMER_MS[1]
      kick()
    },
  }
}
