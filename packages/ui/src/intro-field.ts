// The setup screen's particle field (setup-screen.tsx). Each time the app opens, dots gather from the window's edges into a
// slowly turning ring, which is there until the app is ready (intro-ring.ts; the pages before this one draw it too). Then
// the ring breaks up and its dots form Kothar's mark, the stencil K of the app icon. The solid K takes over from them, a
// light passes over it once, and the canvas stops drawing. All of it is in the theme's accent. Going on, the intro plays
// in reverse: the K and the words break back into dots (`exit`), which either drift out and fade (dissolve) or stream to the next screen's hairlines and draw them (lines).
// Then the canvas goes. Leaving setup for the app plays the same hand-off from the last step (`handoff`): its heading,
// its words and its cards' outlines break into dots, which draw the app's hairlines. Nothing of it stays behind the steps
// or the app: no swirl, no idle frames. This converging intro
// belongs to the app's startup only: the website and the rest of the app never use it.
//
// No effects: everything is wired from ref callbacks. `canvas` goes on the canvas and `mark` on an empty box in the
// intro where the K should land. Reduced motion: the ring stands still and fades to the K, and there's no
// particle exit (`exit` says so, and the screen crossfades instead).

import { introUsed } from './early-keys.ts'
import { holdIdle } from './idle-gate.ts'
import { introRests } from './intro-news.ts'
import { drawRing, RING, type Ring, type RingDot } from './intro-ring.ts'
import { reducedMotion } from './reduced-motion.ts'

/** The K from packages/desktop/assets/icon.svg, in its 1024 grid. Copied here: the icon files are never edited for this. */
const K_PATH =
  'M251.8 712.4V299.6H400V482L599.8 299.6H783.4L601 468.2L788.2 712.4H607.6L491.8 557L400 631.4V712.4Z'
const K_BOX = { x: 251.8, y: 299.6, width: 536.4, height: 412.8 }
/** The icon's horizontal cut, the same as the website's KOTHAR wordmark. */
const K_CUT = { y: 489, height: 26 }

/** When the last dot lands and the solid K has come in, in ms from the ring's breaking up. The copy appears then. */
export const FORM_MS = 950
const SPREAD_MS = 130 // the stagger: dots leave the ring over this long
const TRAVEL_MS = [620, 800] as const
const SOLID_MS = [620, 950] as const // the solid K fades in over the last of the travel
const SHIMMER_MS = [950, 1650] as const // one pass of light, then nothing moves

/**
 * The exit's timing, in ms from the key that went on. Both variants end well inside ~1.2 s:
 * - break: the solid K and the words give way to their dots (the K here, the words' own fade in setup-screen.tsx).
 * - dissolve: the dots drift out and fade over `drift`; the next screen starts fading in at `reveal`.
 * - lines: the dots set off over `spread` and fly for `travel` to points on the next screen's hairlines, which draw in
 *   as they land. The next screen fades in once nearly all have landed (or at `latest`), and the canvas goes `hold` ms
 *   later, when the real lines are fully in over the drawn ones. With no hairlines by `wait`, it dissolves instead.
 */
export const EXIT_MS = {
  break: 180,
  dissolve: { drift: 700, reveal: 420, spread: 120 },
  lines: { spread: 150, travel: [420, 520] as const, latest: 760, hold: 450, wait: 260 },
}
/** How the next screen fades in after the particles (motion's units): as long as the drawn lines hold. */
export const REVEAL_FADE = { duration: EXIT_MS.lines.hold / 1000, ease: [0.16, 1, 0.3, 1] as [number, number, number, number] }

export type ExitVariant = 'dissolve' | 'lines'

type Dot = {
  /** Where it lands, 0–1 across and down the K's box. */
  u: number
  v: number
  /** Where the ring had it, how big and how faint. */
  from: RingDot
  /** The point its path bends towards: out from the ring, on the way it was turning. */
  viaX: number
  viaY: number
  delay: number
  travel: number
  size: number
}

/** A dot of the exit: from the K or a word, on its way out. */
type Mote = {
  x: number
  y: number
  colour: string
  size: number
  /** How faint it is as it sets off: 0 for a dot that comes in as the K or a word gives way to it. */
  alpha: number
  /** Which way it drifts as it loosens, and how far. */
  dx: number
  dy: number
  delay: number
  /** Lines: where it lands, on which shape, and how. */
  tx: number
  ty: number
  shape: number
  travel: number
  bow: number
}

/** Something on the next screen the dots draw: a hairline, a box's outline, or a heading's letters. */
export type Shape =
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number; colour: string }
  | { kind: 'outline'; x: number; y: number; width: number; height: number; radius: number; colour: string }
  | { kind: 'text'; points: { x: number; y: number }[]; colour: string }

type ExitHandlers = {
  /** The dots are loose: the next screen can mount, held, to be measured (`target`). Lines into setup only. */
  gather?: () => void
  /** The next screen fades in now. */
  reveal: () => void
  /** Nothing moves any more: the canvas can go. */
  end: () => void
}

export type ExitOptions = ExitHandlers & {
  variant: ExitVariant
  /** The words under the K, which break into dots with it. */
  words: (HTMLElement | null)[]
  /** Where the lines go, when they're on screen already (the app, under the setup screen). */
  targets?: () => Shape[]
}

export type HandoffOptions = Omit<ExitHandlers, 'gather'> & {
  /** The step that's leaving: its `data-hairline` heading and outlines break into dots. */
  from: HTMLElement
  /** Its other words, which break into dots with them. */
  words: (HTMLElement | null)[]
  /** Where the lines go: the app, already laid out under the setup screen. */
  targets: () => Shape[]
}

const easeOut = (t: number) => 1 - (1 - t) ** 5 // close to --ease, cubic-bezier(0.16, 1, 0.3, 1)
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)
const clamp = (t: number) => Math.min(1, Math.max(0, t))
const now = () => performance.now()
/** Where a dot is, `t` of the way from `a` to `b` on a path that bends towards `via`. */
const bend = (t: number, a: number, via: number, b: number) => (1 - t) ** 2 * a + 2 * (1 - t) * t * via + t * t * b

export type Field = {
  canvas: (canvas: HTMLCanvasElement | null) => (() => void) | undefined
  mark: (box: HTMLElement | null) => (() => void) | undefined
  /** The app is ready: the ring breaks up and forms the K. */
  form: () => void
  /** Jumps to the formed K: no travel, no shimmer. */
  skip: () => void
  /**
   * Plays the intro backwards and on into the next screen. False when there's nothing to play it on (no canvas, no K,
   * reduced motion): the caller goes on at once, with a plain crossfade.
   */
  exit: (options: ExitOptions) => boolean
  /**
   * The same hand-off with no K: from a setup step into the app (always lines). False when there's nothing to play it
   * on (no canvas, reduced motion, an exit still going, nothing on the step to break up): the caller goes on at once.
   */
  handoff: (options: HandoffOptions) => boolean
  /** Where the lines go, once the next screen is there to measure (setup's first step). */
  target: (shapes: Shape[]) => void
  /** Whether a frame is asked for: for tests, and to check nothing idles. */
  running: () => boolean
}

export { reducedMotion }

/** Keys and clicks that count as "go on" (or, during the exit, "jump to the end"): not Tab, shortcuts or buttons. */
export function isGoOn(event: Event) {
  if (event instanceof KeyboardEvent && (event.key === 'Tab' || event.metaKey || event.ctrlKey || event.altKey)) return false
  if (event.target instanceof Element && event.target.closest('button')) return false
  return true
}

/** Calls `go` on every key or click that counts as "go on", until the function it returns is called. */
export function onGoOn(go: (event: Event) => void) {
  const press = (event: Event) => isGoOn(event) && go(event)
  const kinds = ['keydown', 'pointerdown']
  for (const kind of kinds) window.addEventListener(kind, press)
  return () => {
    for (const kind of kinds) window.removeEventListener(kind, press)
  }
}

// --- Measuring the next screen -----------------------------------------------------------------------------------

/** One canvas to read glyphs off, made once. */
let scratch: CanvasRenderingContext2D | null | undefined

/**
 * The points of an element's text, in window pixels, `step` apart: where a word's dots start, or a heading's land. One
 * line of text, drawn as the element draws it (its font, spacing, case and alignment). None without a 2D context.
 */
function textPoints(element: HTMLElement, step: number): { x: number; y: number }[] {
  const rect = element.getBoundingClientRect()
  const text = element.textContent?.trim()
  if (!text || rect.width < 1 || rect.height < 1) return []
  if (scratch === undefined) {
    try {
      scratch = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    } catch {
      scratch = null
    }
  }
  const c = scratch
  if (!c) return []
  const style = getComputedStyle(element)
  const pad = 4
  const width = Math.ceil(rect.width) + pad * 2
  const height = Math.ceil(rect.height) + pad * 2
  c.canvas.width = width
  c.canvas.height = height
  c.font = style.font || `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
  if ('letterSpacing' in c && style.letterSpacing && style.letterSpacing !== 'normal') c.letterSpacing = style.letterSpacing
  // The shorthand can't carry a stretch like 112%, so the nearest keyword the canvas takes (display type is a little wide).
  if ('fontStretch' in c) c.fontStretch = stretchKeyword(style.fontStretch)
  const shown =
    style.textTransform === 'uppercase' ? text.toUpperCase() : style.textTransform === 'lowercase' ? text.toLowerCase() : text
  const align = style.textAlign
  const centred = align === 'center'
  const right = align === 'right' || align === 'end'
  c.textAlign = centred ? 'center' : right ? 'right' : 'left'
  c.textBaseline = 'middle'
  c.fillStyle = '#000'
  c.fillText(shown, centred ? width / 2 : right ? width - pad : pad, height / 2)
  const data = c.getImageData(0, 0, width, height)?.data
  if (!data) return []
  const points: { x: number; y: number }[] = []
  for (let y = step / 2; y < height; y += step) {
    for (let x = step / 2; x < width; x += step) {
      if (data[(Math.floor(y) * width + Math.floor(x)) * 4 + 3]! > 120) points.push({ x: rect.left - pad + x, y: rect.top - pad + y })
    }
  }
  return points
}

const STRETCHES: [number, CanvasFontStretch][] = [
  [50, 'ultra-condensed'],
  [62.5, 'extra-condensed'],
  [75, 'condensed'],
  [87.5, 'semi-condensed'],
  [100, 'normal'],
  [112.5, 'semi-expanded'],
  [125, 'expanded'],
  [150, 'extra-expanded'],
  [200, 'ultra-expanded'],
]
function stretchKeyword(value: string): CanvasFontStretch {
  const percent = parseFloat(value)
  if (Number.isNaN(percent)) return (STRETCHES.find(([, k]) => k === value)?.[1] ?? 'normal') as CanvasFontStretch
  return STRETCHES.reduce((best, s) => (Math.abs(s[0] - percent) < Math.abs(best[0] - percent) ? s : best))[1]
}

/**
 * The hairlines to draw, from the elements marked `data-hairline` under `root`: `right` or `bottom` (an edge), `outline`
 * (a box's border, its radius kept) or `text` (a heading's letters). Only what's on screen, in each one's own colour,
 * and never anything inside `skip` (the setup screen, over the app).
 */
export function hairlines(root: ParentNode, skip?: string): Shape[] {
  const shapes: Shape[] = []
  const view = { width: window.innerWidth, height: window.innerHeight }
  const line = (x1: number, y1: number, x2: number, y2: number, colour: string) => shapes.push({ kind: 'line', x1, y1, x2, y2, colour })
  const clear = (colour: string) => colour === 'transparent' || /^rgba\(.*,\s*0\)$/.test(colour)
  for (const element of root.querySelectorAll<HTMLElement>('[data-hairline]')) {
    if (skip && element.closest(skip)) continue
    const r = element.getBoundingClientRect()
    if (r.width < 1 || r.height < 1 || r.right <= 0 || r.bottom <= 0 || r.left >= view.width || r.top >= view.height) continue
    const style = getComputedStyle(element)
    const kind = element.dataset.hairline
    // Each line sits on its border's own pixel: half a pixel in from the box's edge.
    if (kind === 'right') line(r.right - 0.5, Math.max(0, r.top), r.right - 0.5, Math.min(view.height, r.bottom), style.borderRightColor)
    // A line drawn clear isn't there to draw (the chat header's rule, before its transcript is scrolled: styles.css).
    else if (kind === 'bottom' && clear(style.borderBottomColor)) continue
    else if (kind === 'bottom') line(Math.max(0, r.left), r.bottom - 0.5, Math.min(view.width, r.right), r.bottom - 0.5, style.borderBottomColor)
    else if (kind === 'outline')
      shapes.push({
        kind: 'outline',
        x: r.left + 0.5,
        y: r.top + 0.5,
        width: r.width - 1,
        height: r.height - 1,
        radius: Math.max(0, (parseFloat(style.borderTopLeftRadius) || 0) - 0.5),
        colour: style.borderTopColor,
      })
    else if (kind === 'text') {
      const points = textPoints(element, 2.5)
      if (points.length) shapes.push({ kind: 'text', points, colour: style.color })
    }
  }
  return shapes
}

/** A point `along` (0–1) a shape's length. */
function pointOn(shape: Shape, along: number) {
  if (shape.kind === 'line') return { x: shape.x1 + (shape.x2 - shape.x1) * along, y: shape.y1 + (shape.y2 - shape.y1) * along }
  if (shape.kind === 'text') return shape.points[Math.min(shape.points.length - 1, Math.floor(along * shape.points.length))]!
  // Round the box, ignoring the corners' curve (a dot lands a hair off a corner, and the stroke covers it).
  const { x, y, width: w, height: h } = shape
  let d = along * 2 * (w + h)
  if (d < w) return { x: x + d, y }
  d -= w
  if (d < h) return { x: x + w, y: y + d }
  d -= h
  if (d < w) return { x: x + w - d, y: y + h }
  return { x, y: y + h - (d - w) }
}

const lengthOf = (shape: Shape) =>
  shape.kind === 'line'
    ? Math.hypot(shape.x2 - shape.x1, shape.y2 - shape.y1)
    : shape.kind === 'outline'
      ? 2 * (shape.width + shape.height)
      : // A heading's letters take a fair share of the dots: about as many as a line through all of them would.
        shape.points.length * 2.5

type Rect = { x: number; y: number; scale: number }

/** A moment of the page's clock by the computer's, which the ring goes by. */
const epoch = (time: number) => performance.timeOrigin + time
declare global {
  interface Window {
    /** When the ring's first dot set off, if a page before this one drew it (index.html, intro-page.ts). */
    kotharRing?: number
  }
}
let opened: number | undefined
/** When the ring began, by the computer's clock: on the page before, or now. */
export const ringStart = () => (opened ??= window.kotharRing ?? epoch(now()))
/** Forgets it: for tests. */
export const resetRing = () => void (opened = undefined)

/** The light that passes over the K: white, or a shade on an accent too light for white to show on. */
function lightOver(accent: string) {
  const [r = 0, g = 0, b = 0] = (accent.match(/[\d.]+/g) ?? []).map((n) => (Number(n) / 255) ** 2.2)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.6 ? '#000' : '#fff'
}

export function createField(): Field {
  let canvas: HTMLCanvasElement | null = null
  let ctx: CanvasRenderingContext2D | null = null
  let box: HTMLElement | null = null
  let dots: Dot[] = []
  let k: Path2D | null = null
  /** Drawn on the canvas until the K starts forming. */
  let ring: Ring | undefined
  let paint: Ring['paint'] | undefined
  /** When the K started forming; undefined while the ring is there. */
  let formStart: number | undefined
  let frame = 0
  let still = false
  let lastRect: Rect | undefined
  /**
   * What a frame needs from the page, read once (and again on a resize, or when the canvas or the box comes back), not
   * every frame: reading sizes, boxes and styles each frame made the browser lay out and restyle the page each frame
   * while the app was still mounting under the intro.
   */
  let measured: { width: number; height: number; rect: Rect; accent: string } | undefined
  /** The part of the canvas the last frame drew on, in CSS pixels: the next frame clears only that. */
  let dirty: { x: number; y: number; width: number; height: number } | undefined

  /** The exit, once a key has gone on. */
  let exit:
    | {
        variant: ExitVariant
        start: number
        motes: Mote[]
        /** The K as it was last drawn, fading as its dots let go. None before it's in, or in a hand-off from a setup step. */
        k: Rect | undefined
        kAlpha: number
        accent: string
        shapes: Shape[] | undefined
        /** When the dots set off for the shapes. */
        aimed: number
        /** Dissolving after all: lines with nothing to draw. */
        dissolving: boolean
        revealed: number | undefined
        ended: boolean
        handlers: ExitHandlers
        stopListening: () => void
      }
    | undefined

  /** Reads the canvas's size, the K's box and the colours, and sizes the canvas to match. */
  const measure = () => {
    const c = canvas!
    const dpr = window.devicePixelRatio || 1
    const width = c.clientWidth
    const height = c.clientHeight
    if (c.width !== Math.round(width * dpr) || c.height !== Math.round(height * dpr)) {
      // Resizing a canvas clears it: nothing is left to clear.
      c.width = Math.round(width * dpr)
      c.height = Math.round(height * dpr)
      dirty = undefined
    }
    measured = { width, height, rect: box ? markRect() : { x: 0, y: 0, scale: 1 }, accent: accentNow() }
    return measured
  }

  /** Starts a frame: the canvas measured (once), and what the last frame drew cleared. */
  const beginFrame = () => {
    const m = measured && measured.width > 0 ? measured : measure()
    const dpr = window.devicePixelRatio || 1
    ctx!.setTransform(dpr, 0, 0, dpr, 0, 0)
    if (dirty) ctx!.clearRect(dirty.x, dirty.y, dirty.width, dirty.height)
    // Until the frame says what it drew, all of it counts.
    dirty = { x: 0, y: 0, width: m.width, height: m.height }
    return m
  }

  /** The K's box with a little room for the cut's overdraw and antialiasing: all a formed K's frame touches. */
  const kBounds = (rect: Rect) => ({
    x: rect.x - 4,
    y: rect.y - 4,
    width: K_BOX.width * rect.scale + 8,
    height: K_BOX.height * rect.scale + 8,
  })

  /** The box the K lands in, in canvas pixels, kept to the K's own shape. */
  const markRect = (): Rect => {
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
    return found
  }

  const dot = (u: number, v: number): Dot => ({
    u,
    v,
    from: { x: 0, y: 0, size: 1, alpha: 0 },
    viaX: 0,
    viaY: 0,
    delay: Math.random() * SPREAD_MS,
    travel: TRAVEL_MS[0] + Math.random() * (TRAVEL_MS[1] - TRAVEL_MS[0]),
    size: 0.85 + Math.random() * 0.35,
  })

  /**
   * Takes the K's dots from where the ring has them: each to the part of the K on its own side, so they open out into it
   * and few cross. Out from the ring first, still going the way it turned.
   */
  const leaveRing = (from: RingDot[]) => {
    const middle = { x: canvas!.clientWidth / 2, y: canvas!.clientHeight / 2 - RING.lift }
    const round = (x: number, y: number) => Math.atan2(y, x)
    const left = from.map((d) => ({ d, angle: round(d.x - middle.x, d.y - middle.y) })).sort((a, b) => a.angle - b.angle)
    dots.sort((a, b) => round((a.u - 0.5) * K_BOX.width, (a.v - 0.5) * K_BOX.height) - round((b.u - 0.5) * K_BOX.width, (b.v - 0.5) * K_BOX.height))
    dots.forEach((dot, i) => {
      const { d, angle } = left[Math.floor((i * left.length) / dots.length)]!
      const out = 20 + Math.random() * 90
      const on = 30 + Math.random() * 50
      dot.from = d
      dot.viaX = d.x + Math.cos(angle) * out - Math.sin(angle) * on
      dot.viaY = d.y + Math.sin(angle) * out + Math.cos(angle) * on
    })
  }

  /** Where the dots on their way from the ring to the K are. */
  const place = (elapsed: number, rect: Rect) =>
    dots.map((d): RingDot => {
      const t = still ? 0 : clamp((elapsed - d.delay) / d.travel)
      const e = t * t * (3 - 2 * t)
      const { x, y, size, alpha } = d.from
      return {
        x: bend(e, x, d.viaX, rect.x + d.u * K_BOX.width * rect.scale),
        y: bend(e, y, d.viaY, rect.y + d.v * K_BOX.height * rect.scale),
        size: size + (d.size - size) * e,
        alpha: alpha + (1 - alpha) * clamp(t * 1.6),
      }
    })
  /** How far the solid K is in. */
  const solidAt = (elapsed: number) => (still ? clamp(elapsed / 400) : clamp((elapsed - SOLID_MS[0]) / (SOLID_MS[1] - SOLID_MS[0])))

  const accentNow = () => getComputedStyle(canvas!).color

  const fillK = (rect: Rect, alpha: number, accent: string) => {
    const c = ctx!
    c.save()
    c.translate(rect.x, rect.y)
    c.scale(rect.scale, rect.scale)
    c.translate(-K_BOX.x, -K_BOX.y)
    c.globalAlpha = alpha
    c.fillStyle = accent
    c.fill(k!)
    // The stencil cut, taken out of the K as in the icon.
    c.globalCompositeOperation = 'destination-out'
    c.globalAlpha = 1
    c.fillRect(K_BOX.x - 2, K_CUT.y, K_BOX.width + 4, K_CUT.height)
    c.restore()
  }

  /** The intro: dots travelling to the K, the solid K, its one shimmer. Says whether anything is still moving. */
  const drawForming = (elapsed: number) => {
    const { rect, accent } = beginFrame()
    const c = ctx!
    const solid = solidAt(elapsed)
    const travelling = solid < 1
    // Once every dot has landed, the frame draws only over the K, and the next clears only that.
    const landed = travelling && !still && dots.every((d) => elapsed >= d.delay + d.travel)
    if (!travelling || landed) dirty = kBounds(rect)
    // The dots give way to the solid K as it comes in.
    if (travelling) paint?.(place(elapsed, rect), accent, 1 - solid)
    if (solid > 0) fillK(rect, solid, accent)
    const shimmer = still ? 1 : clamp((elapsed - SHIMMER_MS[0]) / (SHIMMER_MS[1] - SHIMMER_MS[0]))
    if (shimmer > 0 && shimmer < 1) {
      // A soft band of light crossing the K once, left to right, drawn only over the K.
      const kWidth = K_BOX.width * rect.scale
      const centre = rect.x - kWidth * 0.3 + easeInOut(shimmer) * kWidth * 1.6
      const band = c.createLinearGradient(centre - kWidth * 0.22, rect.y, centre + kWidth * 0.22, rect.y + kWidth * 0.12)
      const light = lightOver(accent)
      // Clear of its own colour at the ends: 'transparent' is a clear black, which would smudge the band's edges.
      band.addColorStop(0, `${light}0`)
      band.addColorStop(0.5, light)
      band.addColorStop(1, `${light}0`)
      c.save()
      c.globalCompositeOperation = 'source-atop'
      c.globalAlpha = 0.6
      c.fillStyle = band
      // Over the K's box only: source-atop leaves the rest untouched anyway, and filling the whole window cost a slow
      // machine a dropped frame or two on every frame of the pass.
      const k = kBounds(rect)
      c.fillRect(k.x, k.y, k.width, k.height)
      c.restore()
    }
    c.globalAlpha = 1
    lastRect = rect
    return still ? solid < 1 : shimmer < 1
  }

  // --- The exit: the intro in reverse -------------------------------------------------------------------------------

  /** A mote loosening out of the K or a word: drifting out from the K's middle, eased to a stop. */
  const loose = (m: Mote, elapsed: number) => {
    const t = easeOut(clamp((elapsed - m.delay) / EXIT_MS.dissolve.drift))
    return { x: m.x + m.dx * t, y: m.y + m.dy * t }
  }

  /** Sends each dot to a point on the shapes: spread along them by length, left dots to left points, so few cross. */
  const aim = (shapes: Shape[], time: number) => {
    const e = exit!
    const lengths = shapes.map(lengthOf)
    const total = lengths.reduce((a, b) => a + b, 0)
    if (!total) {
      e.dissolving = true
      return
    }
    e.shapes = shapes
    e.aimed = time
    const n = e.motes.length
    const points = Array.from({ length: n }, (_, i) => {
      let at = ((i + Math.random() * 0.8) / n) * total
      let s = 0
      while (s < shapes.length - 1 && at > lengths[s]!) at -= lengths[s++]!
      return { ...pointOn(shapes[s]!, clamp(at / (lengths[s]! || 1))), shape: s }
    })
    const key = (p: { x: number; y: number }) => p.x + p.y * 0.35
    points.sort((a, b) => key(a) - key(b))
    const order = [...e.motes].sort((a, b) => key(a) - key(b))
    const { spread, travel } = EXIT_MS.lines
    order.forEach((m, rank) => {
      const p = points[rank]!
      // It sets off from where it has loosened to so far.
      const from = loose(m, time - e.start)
      m.x = from.x
      m.y = from.y
      m.dx = 0
      m.dy = 0
      m.tx = p.x
      m.ty = p.y
      m.shape = p.shape
      m.delay = (rank / n) * spread * 0.7 + Math.random() * spread * 0.3
      m.travel = travel[0] + Math.random() * (travel[1] - travel[0])
      m.bow = (Math.random() - 0.5) * 0.35
    })
  }

  /** Draws a shape as a hairline, `alpha` of the way in. A heading's letters are its dots, not a stroke. */
  const strokeShape = (shape: Shape, alpha: number) => {
    const c = ctx!
    if (shape.kind === 'text' || alpha <= 0) return
    c.globalAlpha = alpha
    c.strokeStyle = shape.colour
    c.lineWidth = 1
    c.beginPath()
    if (shape.kind === 'line') {
      c.moveTo(shape.x1, shape.y1)
      c.lineTo(shape.x2, shape.y2)
    } else c.roundRect(shape.x, shape.y, shape.width, shape.height, shape.radius)
    c.stroke()
  }

  const dotAt = (x: number, y: number, size: number) => {
    const c = ctx!
    c.beginPath()
    c.arc(x, y, size, 0, Math.PI * 2)
    c.fill()
  }

  /** How faint an exit's dot is as what it came from gives way to it. */
  const shown = (m: Mote, broken: number) => m.alpha + (0.9 - m.alpha) * broken

  /** One frame of the exit. Says whether anything still moves. */
  const drawExit = (time: number) => {
    const e = exit!
    beginFrame()
    const c = ctx!
    const elapsed = time - e.start
    const broken = clamp(elapsed / EXIT_MS.break)
    // The solid K gives way to its dots, as it took over from them.
    if (broken < 1 && e.k) fillK(e.k, e.kAlpha * (1 - easeInOut(broken)), e.accent)
    // Lines with nothing to aim at yet loosen as the dissolve does; too long without, they dissolve after all.
    if (e.variant === 'lines' && !e.shapes && elapsed > EXIT_MS.lines.wait) e.dissolving = true
    const dissolve = e.variant === 'dissolve' || e.dissolving
    if (dissolve || !e.shapes) {
      for (const m of e.motes) {
        const p = loose(m, elapsed)
        const t = clamp((elapsed - m.delay) / EXIT_MS.dissolve.drift)
        c.globalAlpha = shown(m, broken) * (dissolve ? (1 - t) ** 1.6 : 1)
        if (c.globalAlpha <= 0.01) continue
        c.fillStyle = m.colour
        dotAt(p.x, p.y, m.size)
      }
      c.globalAlpha = 1
      if (!dissolve) return true
      if (elapsed >= EXIT_MS.dissolve.reveal) reveal(time)
      return elapsed < EXIT_MS.dissolve.drift + EXIT_MS.dissolve.spread
    }
    // Lines: the dots fly to their points; each shape draws in as its dots land, then holds while the screen fades in.
    const since = time - e.aimed
    const counts = e.shapes.map(() => ({ landed: 0, all: 0 }))
    const screenIn = e.revealed === undefined ? 0 : clamp((time - e.revealed) / EXIT_MS.lines.hold)
    for (const m of e.motes) {
      const t = clamp((since - m.delay) / m.travel)
      const count = counts[m.shape]!
      count.all++
      if (t >= 1) count.landed++
      const ease = easeInOut(t)
      const x = bend(ease, m.x, (m.x + m.tx) / 2 - (m.ty - m.y) * m.bow, m.tx)
      const y = bend(ease, m.y, (m.y + m.ty) / 2 + (m.tx - m.x) * m.bow, m.ty)
      const shape = e.shapes[m.shape]!
      // Landed on a line, a dot melts into it; on a heading's letters it stays until the real heading starts coming in.
      const melt = shape.kind === 'text' ? clamp(screenIn * 2.5) : clamp((since - m.delay - m.travel) / 160)
      c.globalAlpha = shown(m, broken) * (1 - melt)
      if (c.globalAlpha <= 0.01) continue
      c.fillStyle = t >= 1 && shape.kind === 'text' ? shape.colour : m.colour
      dotAt(x, y, m.size * (shape.kind === 'text' ? 1 : 1 - melt * 0.4))
    }
    e.shapes.forEach((shape, i) => {
      const { landed, all } = counts[i]!
      strokeShape(shape, all ? easeOut(landed / all) : 1)
    })
    c.globalAlpha = 1
    const share = counts.reduce((a, l) => a + l.landed, 0) / Math.max(1, e.motes.length)
    if (share >= 0.92 || elapsed >= EXIT_MS.lines.latest) reveal(time)
    return e.revealed === undefined || time - e.revealed < EXIT_MS.lines.hold
  }

  const reveal = (time: number) => {
    const e = exit!
    if (e.revealed !== undefined) return
    e.revealed = time
    e.handlers.reveal()
  }

  /** The exit is over (or jumped to its end): nothing more is drawn or asked for, and the screen takes the canvas away. */
  const end = () => {
    const e = exit
    if (!e || e.ended) return
    reveal(now())
    e.ended = true
    e.stopListening()
    halt()
    if (canvas && ctx) {
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, canvas.width, canvas.height)
    }
    e.handlers.end()
  }

  /** While anything moves, the window's idle-time loads wait (idle-gate.ts): the frames get the spare time. */
  let holding: (() => void) | undefined
  const unhold = () => {
    holding?.()
    holding = undefined
  }

  /** No frame is asked for any more. */
  const halt = () => {
    cancelAnimationFrame(frame)
    frame = 0
    unhold()
  }

  // Its own clock, not the frame's timestamp, so the K's start (taken from the same clock) lines up with every frame.
  const tick = () => {
    const time = now()
    frame = 0
    draw(time)
    if (frame) return
    unhold()
    // The K stands formed until the intro goes on: the moment for what waited (intro-news.ts).
    if (!exit) introRests()
  }
  const draw = (time: number) => {
    if (!canvas || !ctx) return
    if (exit) {
      if (exit.ended) return
      if (drawExit(time)) frame = requestAnimationFrame(tick)
      else end()
      return
    }
    // Formed: nothing moves until the intro goes, or the window resizes.
    if (box && formStart !== undefined && drawForming(time - formStart)) frame = requestAnimationFrame(tick)
  }

  const kick = () => {
    if (!frame && canvas && ctx && !exit?.ended) {
      frame = requestAnimationFrame(tick)
      holding ??= holdIdle()
    }
  }

  /** The ring, once there's a canvas and an intro on it. A hand-off from a setup step has none. */
  const startRing = () => {
    if (canvas && box && !ring && formStart === undefined && !exit) {
      ring = drawRing(canvas, RING, { start: ringStart(), colour: accentNow(), still })
      paint = ring?.paint
    }
  }
  const stopRing = () => {
    ring?.stop()
    ring = undefined
  }
  /** The ring breaks up into the K, from where its dots are now. */
  const form = () => {
    if (formStart !== undefined || exit) return
    formStart = now()
    if (!canvas || !ring) return
    dots = makeDots()
    leaveRing(ring.at(epoch(formStart)))
    stopRing()
    measured = undefined
    dirty = undefined
    // Says so in the page, for what measures the intro (bench/perf/intro.ts).
    canvas.dataset.introCanvas = 'k'
    kick()
  }

  const redraw = () => {
    measured = undefined
    if ((box && formStart !== undefined) || exit) kick()
  }

  type Point = { x: number; y: number }
  /** A dot about to move off from a point, loosening out from `centre`. */
  const moteAt = (centre: Point) => ({ x, y }: Point, colour: string, size: number, alpha = 0): Mote => {
    // Out from the middle (the K's, or the step's), a little off-straight, further for the dots that were further out.
    const angle = Math.atan2(y - centre.y, x - centre.x) + (Math.random() - 0.5) * 0.9
    const reach = 36 + Math.random() * 90 + Math.hypot(x - centre.x, y - centre.y) * 0.25
    return {
      x,
      y,
      colour,
      size,
      alpha,
      dx: Math.cos(angle) * reach,
      dy: Math.sin(angle) * reach * 0.8,
      delay: Math.random() * EXIT_MS.dissolve.spread,
      tx: x,
      ty: y,
      shape: 0,
      travel: 1,
      bow: 0,
    }
  }

  /** From window pixels to the canvas's. */
  const onCanvas = () => {
    const origin = canvas!.getBoundingClientRect()
    return (p: Point): Point => ({ x: p.x - origin.left, y: p.y - origin.top })
  }

  /** Letters' dots, in canvas pixels. */
  const letterMotes = (points: Point[], colour: string, mote: ReturnType<typeof moteAt>) =>
    points.map(onCanvas()).map((p) => mote(p, colour, 0.75 + Math.random() * 0.3))
  const wordMotes = (words: (HTMLElement | null)[], mote: ReturnType<typeof moteAt>) =>
    words.flatMap((word) => (word ? letterMotes(textPoints(word, 2.5), getComputedStyle(word).color, mote) : []))

  /** The K's dots (or the ring's, not broken up yet) and the words' dots, where they are now, ready to move off. */
  const motes = (rect: Rect, words: (HTMLElement | null)[], accent: string, time: number): Mote[] => {
    const mote = moteAt({ x: rect.x + (K_BOX.width * rect.scale) / 2, y: rect.y + (K_BOX.height * rect.scale) / 2 })
    const elapsed = time - (formStart ?? time)
    const faint = 1 - solidAt(elapsed)
    const all = (ring?.at(epoch(time)) ?? place(elapsed, rect)).map((d) => mote(d, accent, d.size, d.alpha * faint))
    return [...all, ...wordMotes(words, mote)]
  }

  /**
   * A step's dots: its heading's letters (as the intro's words), dots along its cards' outlines every ~5 px (in the
   * accent, as the K's), and its other words. They loosen out from the step's middle.
   */
  const stepMotes = (from: HTMLElement, words: (HTMLElement | null)[], accent: string): Mote[] => {
    const at = onCanvas()
    const r = from.getBoundingClientRect()
    const mote = moteAt(at({ x: r.left + r.width / 2, y: r.top + r.height / 2 }))
    const all = hairlines(from).flatMap((shape) => {
      if (shape.kind === 'text') return letterMotes(shape.points, shape.colour, mote)
      const n = Math.round(lengthOf(shape) / 5)
      return Array.from({ length: n }, (_, i) => mote(at(pointOn(shape, (i + Math.random() * 0.5) / n)), accent, 0.85 + Math.random() * 0.35))
    })
    return [...all, ...wordMotes(words, mote)]
  }

  /** Starts an exit with these dots: a key or click from now on jumps to its end. */
  const play = (variant: ExitVariant, moving: Mote[], k: Rect | undefined, kAlpha: number, handlers: ExitHandlers) => {
    const time = now()
    exit = {
      variant,
      start: time,
      motes: moving,
      k,
      kAlpha,
      accent: accentNow(),
      shapes: undefined,
      aimed: time,
      dissolving: false,
      revealed: undefined,
      ended: false,
      handlers,
      stopListening: onGoOn((event) => {
        introUsed(event)
        end()
      }),
    }
    cancelAnimationFrame(frame)
    frame = 0
    return time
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
      measured = undefined
      dirty = undefined
      still = reducedMotion()
      startRing()
      redraw()
      window.addEventListener('resize', redraw)
      return () => {
        // Taken away mid-exit (the screen closing): the exit ends here, so nothing waits on it.
        end()
        stopRing()
        halt()
        window.removeEventListener('resize', redraw)
        canvas = null
        ctx = null
      }
    },
    mark(node) {
      if (!node) return
      box = node
      measured = undefined
      // A box back again after an exit (React's development double mount, say) starts afresh.
      if (exit) exit = formStart = undefined
      startRing()
      return () => {
        box = null
        // Gone without an exit (the screen closing): nothing more to draw.
        if (!exit) halt()
      }
    },
    form,
    skip() {
      if (exit) return
      form()
      formStart = now() - SHIMMER_MS[1]
      kick()
    },
    exit({ variant, words, targets, ...handlers }) {
      if (!canvas || !ctx || !box || still || exit || !(ring || dots.length)) return false
      // Measured before the clock starts: laying out an app just drawn takes a moment, which would come off the flight.
      const shapes = variant === 'lines' ? targets?.() : undefined
      const rect = lastRect ?? markRect()
      const at = now()
      const moving = motes(rect, words, accentNow(), at)
      // Before the solid K is in there's none to give way: the dots go straight to the lines.
      const solid = formStart === undefined ? 0 : solidAt(at - formStart)
      const time = play(variant, moving, solid ? rect : undefined, solid, handlers)
      stopRing()
      if (variant === 'lines') {
        if (shapes) aim(shapes, time)
        else handlers.gather?.()
      }
      kick()
      return true
    },
    handoff({ from, words, targets, ...handlers }) {
      // After the intro's own exit (long over by now), the field is free for one more.
      if (!canvas || !ctx || still || (exit && !exit.ended)) return false
      const moving = stepMotes(from, words, accentNow())
      if (!moving.length) return false
      const time = play('lines', moving, undefined, 0, handlers)
      aim(targets(), time)
      kick()
      return true
    },
    target(shapes) {
      if (!exit || exit.ended || exit.dissolving || exit.shapes || exit.variant !== 'lines') return
      aim(shapes, now())
      kick()
    },
    running: () => frame !== 0,
  }
}
