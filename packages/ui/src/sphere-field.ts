// The Inbox's sphere (inbox-sphere.tsx): a ball of faint dots in the theme's accent, on which each space is one bright
// dot. This file is its maths and its drawing; it knows nothing of React.
//
// It asks for frames only while something changes or the ball turns, and the ball turns only while a space runs, the
// window is in front and the pointer isn't on it. Otherwise it stands still and asks for none. A frame reads nothing from
// the page and makes no objects: sizes come from a ResizeObserver, colours are read once per theme. Reduce Motion: no
// frames at all; a change is drawn once, as it is.

import { mediaMatches } from './reduced-motion.ts'
import { unfocused } from './window-focus.ts'

/** What a space's dot shows. `reply`: it finished something the user hasn't seen. `needs`: it waits for the user. */
export type SphereState = 'idle' | 'running' | 'reply' | 'needs'
export type SphereSpace = { id: string; name: string; state: SphereState }

// ---------------------------------------------------------------------------------------------------------------------
// The ball: dots spread evenly over it (a Fibonacci lattice), the same every time.

const DOTS = 800
// A small ball shows every other dot, which is an even spread too. The spaces' places are among those.
const KEPT = 2
const SPOTS = DOTS / KEPT
// A space keeps off the poles, so a turn can always bring it round to the front. Lower down it keeps off by more, as the
// ball leans towards the viewer.
const LOWEST = -0.5
const HIGHEST = 0.8
// How far apart spaces are when there's room, as the cosine of the angle between them.
const APART = Math.cos(0.75)
const TRIES = 24

const ballX = new Float32Array(DOTS)
const ballY = new Float32Array(DOTS)
const ballZ = new Float32Array(DOTS)
for (let i = 0; i < DOTS; i++) {
  const y = 1 - (2 * i + 1) / DOTS
  const ring = Math.sqrt(1 - y * y)
  const angle = i * Math.PI * (3 - Math.sqrt(5))
  ballX[i] = Math.cos(angle) * ring
  ballY[i] = y
  ballZ[i] = Math.sin(angle) * ring
}

const cosBetween = (a: number, b: number) => ballX[a]! * ballX[b]! + ballY[a]! * ballY[b]! + ballZ[a]! * ballZ[b]!

/**
 * Which dot of the ball each space is. It comes from the space's id, and one that would sit too close to another takes
 * the next place its id gives. `places` keeps them: a space already there never moves as others come and go.
 */
export function placeSpaces(ids: readonly string[], places: Map<string, number>): void {
  for (const id of places.keys()) if (!ids.includes(id)) places.delete(id)
  for (const id of ids) {
    if (places.has(id)) continue
    // FNV-1a of the id, then the ring's generator (mulberry32) from there.
    let seed = 2166136261
    for (let i = 0; i < id.length; i++) seed = Math.imul(seed ^ id.charCodeAt(i), 16777619)
    let best = 0
    let bestCos = 2
    for (let tries = 0; tries < TRIES && bestCos > APART; ) {
      seed = (seed + 0x6d2b79f5) | 0
      let n = Math.imul(seed ^ (seed >>> 15), seed | 1)
      n = (n + Math.imul(n ^ (n >>> 7), n | 61)) ^ n
      const spot = (((n ^ (n >>> 14)) >>> 0) % SPOTS) * KEPT
      if (ballY[spot]! < LOWEST || ballY[spot]! > HIGHEST) continue
      tries++
      let closest = -1
      for (const other of places.values()) closest = Math.max(closest, cosBetween(spot, other))
      if (closest < bestCos) [best, bestCos] = [spot, closest]
    }
    places.set(id, best)
  }
}

// For as long as the window is open, so closing the Inbox and opening it again moves nothing.
const kept = new Map<string, number>()

// ---------------------------------------------------------------------------------------------------------------------
// Drawing

/** The canvas's side, in CSS pixels: the large sphere's height (inbox-sphere.tsx). */
export const SPHERE_SIDE = 264
// A ball of this radius fills it, with room round it for a dot standing off the surface.
const LARGE = 96
const FILL = LARGE / (SPHERE_SIDE / 2)
// How far a dot that needs the user stands off the surface, of the radius.
const LIFT = 0.3
// The ball leans towards the viewer by this much, so its top shows.
const LEAN_SIN = Math.sin(0.36)
const LEAN_COS = Math.cos(0.36)
// One turn in 40 s, in radians a second.
const SPIN = (2 * Math.PI) / 40
// A dot brought to the front stops this far right of the middle, where one off the surface shows from the side.
const ASIDE = 0.62
// How soon the ball answers when it turns to something, and how soon a dot changes, both in seconds.
const TURN_RATE = 5
const CHANGE_S = 0.11
// While it only turns it draws about 20 frames a second, as every endless animation here does (DESIGN.md → Motion): a
// dot moves less than a pixel in each.
const REST_MS = 40
// How faint dots are drawn, in this many steps: one fill for each, not one for each dot.
const STEPS = 14
// How near the pointer has to be to a dot, in CSS pixels, and a finger.
const NEAR = 16
const NEAR_FINGER = 26
const LABEL_WIDEST = 260
// How far over its box a small ball's label may go: the Inbox's padding there (inbox-list.tsx, pt-16).
const OVER_BOX = 16

/** What each state pulls the ball's rest towards, so that what matters faces the user. */
const PULL: Record<SphereState, number> = { idle: 0.01, running: 0.1, reply: 1, needs: 20 }

type Dot = Pick<SphereSpace, 'id' | 'state'> & {
  spot: number
  gone: boolean
  /** How much of each look it has, 0–1, on its way to what `state` says: there at all, and one for each state and highlight. */
  shown: number
  running: number
  reply: number
  needs: number
  lit: number
  /** Where it was drawn, in canvas pixels, and how near: 1 at the front, −1 at the back. */
  x: number
  y: number
  z: number
}

const nudge = (now: number, to: number, by: number) => (Math.abs(to - now) < 0.004 ? to : now + (to - now) * by)
const clamp = (n: number) => Math.min(1, Math.max(0, n))

export type Sphere = {
  /** Puts it in its box and follows the box's size, the window and the theme until what it returns is called. */
  mount: (box: HTMLElement) => () => void
  /** What to show, and in which theme (anything that's another object for another one). Draws nothing when it's what's there already. */
  show: (spaces: readonly SphereSpace[], highlighted: string | undefined, theme?: unknown) => void
  /** The highlighted space's name, kept beside its dot. */
  label: (el: HTMLElement | null) => void
  /** The pointer came onto the box, or left it: the ball holds still under it. */
  pointer: (inside: boolean) => void
  /** The space at a point of the box, if one is near. */
  at: (x: number, y: number, finger?: boolean) => string | undefined
}

/** The sphere, or nothing where there's no canvas to draw on. onBroken: drawing failed later, and it took itself away. */
export function createSphere(onBroken?: () => void, places = kept): Sphere | undefined {
  let c: CanvasRenderingContext2D | null
  let glow: HTMLCanvasElement
  const canvas = document.createElement('canvas')
  try {
    c = canvas.getContext('2d')
    glow = document.createElement('canvas')
  } catch {
    return
  }
  if (!c) return
  const ctx = c
  canvas.style.cssText = `position:absolute;top:0;left:50%;width:${SPHERE_SIDE}px;height:${SPHERE_SIDE}px;margin-left:-${SPHERE_SIDE / 2}px;pointer-events:none`

  let dots: Dot[] = []
  let highlighted: string | undefined
  let labelled: HTMLElement | null = null
  let theme: unknown
  let accent = ''
  let amber = ''
  // The box, and the ball in it: its radius and how far down its middle is.
  let width = 0
  let radius = 0
  let middle = 0
  let yaw = 0
  let speed = 0
  let inside = false
  let still = false
  let onScreen = true
  let broken = false
  let mounted = false
  let frame = 0
  let rest: ReturnType<typeof setTimeout> | undefined
  let last = 0

  // How lit up each of the ball's dots is by the running spaces near it.
  const warm = new Float32Array(DOTS)
  let warmed = false
  // How wide a glow is, of its dot: tighter the more spaces run, so many don't blur into one.
  let glowing = 6
  // This frame's dots, by step of faintness: the first of each step, then each one's next. The back's steps, then the front's.
  const first = new Int16Array(STEPS * 2 + 2)
  const next = new Int16Array(DOTS)
  const px = new Float32Array(DOTS)
  const py = new Float32Array(DOTS)
  const size = new Float32Array(DOTS)

  /** Where a place on the ball is now, `out` of the radius from its middle. Left in `at…`, so a frame makes no objects. */
  let atX = 0
  let atY = 0
  let atZ = 0
  let cos = 1
  let sin = 0
  const project = (spot: number, out: number) => {
    const x = ballX[spot]! * cos + ballZ[spot]! * sin
    const z = ballZ[spot]! * cos - ballX[spot]! * sin
    const y = ballY[spot]!
    atZ = y * LEAN_SIN + z * LEAN_COS
    // What's nearer is a little larger, all round.
    const near = radius * out * (1 + atZ * 0.07)
    atX = SPHERE_SIDE / 2 + x * near
    atY = middle - (y * LEAN_COS - z * LEAN_SIN) * near
  }
  const aim = () => {
    cos = Math.cos(yaw)
    sin = Math.sin(yaw)
  }
  const placeDots = () => {
    aim()
    for (const dot of dots) {
      project(dot.spot, 1 + LIFT * dot.needs)
      dot.x = atX
      dot.y = atY
      dot.z = atZ
    }
  }

  /** How far the ball has to turn for what matters to face the user, or for the highlighted space to. */
  const toFront = (one?: Dot) => {
    let x = 0
    let z = 0
    for (const dot of one ? [one] : dots) {
      if (dot.gone) continue
      x += ballX[dot.spot]! * PULL[dot.state]
      z += ballZ[dot.spot]! * PULL[dot.state]
    }
    if (!x && !z) return 0
    const turn = ASIDE - Math.atan2(x, z) - yaw
    return turn - Math.round(turn / (2 * Math.PI)) * 2 * Math.PI
  }

  const runs = () => dots.some((dot) => dot.state === 'running' && !dot.gone)
  const turns = () => !still && !inside && !highlighted && runs() && !unfocused()

  /** One step of everything on its way somewhere. Whether anything still is. */
  const step = (seconds: number) => {
    const by = still ? 1 : 1 - Math.exp(-seconds / CHANGE_S)
    let moving = false
    let warming = !warmed
    const to = (now: number, target: number) => {
      const value = nudge(now, target, by)
      if (value !== target) moving = true
      return value
    }
    for (const dot of dots) {
      const [running, shown] = [dot.running, dot.shown]
      dot.shown = to(dot.shown, dot.gone ? 0 : 1)
      dot.running = to(dot.running, dot.state === 'running' ? 1 : 0)
      dot.reply = to(dot.reply, dot.state === 'reply' ? 1 : 0)
      dot.needs = to(dot.needs, dot.state === 'needs' ? 1 : 0)
      dot.lit = to(dot.lit, dot.id === highlighted ? 1 : 0)
      if (running !== dot.running || shown !== dot.shown) warming = true
    }
    if (dots.some((dot) => dot.gone && !dot.shown)) {
      dots = dots.filter((dot) => !dot.gone || dot.shown)
      warming = true
    }
    if (warming) warmUp()
    if (still) return false

    // Turning on its own, held under the pointer, or a spring without bounce to what it turns to.
    const one = highlighted ? dots.find((dot) => dot.id === highlighted) : undefined
    const free = turns()
    if (free || inside || (!one && runs())) {
      const target = free ? SPIN : 0
      speed += (target - speed) * (1 - Math.exp(-seconds * TURN_RATE))
      if (Math.abs(target - speed) < 0.003) speed = target
      else moving = true
      yaw += speed * seconds
    } else {
      const left = toFront(one)
      const pace = speed - TURN_RATE * left
      const fade = Math.exp(-TURN_RATE * seconds)
      const behind = (-left + pace * seconds) * fade
      yaw += left + behind
      speed = (pace - TURN_RATE * (-left + pace * seconds)) * fade
      if (Math.abs(behind) < 0.002 && Math.abs(speed) < 0.01) {
        yaw -= behind
        speed = 0
      } else moving = true
    }
    return moving
  }

  const warmUp = () => {
    warmed = true
    warm.fill(0)
    let hot = 0
    for (const dot of dots) {
      const heat = dot.running * dot.shown
      hot += heat
      if (!heat) continue
      for (let i = 0; i < DOTS; i++) {
        const near = (cosBetween(i, dot.spot) - 0.86) / 0.14
        if (near > 0) warm[i] = Math.max(warm[i]!, heat * near)
      }
    }
    glowing = 6 - 2 * clamp((hot - 6) / 24)
  }

  const disc = (x: number, y: number, r: number) => {
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
  }

  /** The faint dots: the back's, or the front's. */
  const drawBall = (front: boolean) => {
    ctx.fillStyle = accent
    const from = front ? STEPS + 1 : 0
    for (let s = 1; s <= STEPS; s++) {
      let i = first[from + s]!
      if (i < 0) continue
      ctx.globalAlpha = s / STEPS
      ctx.beginPath()
      for (; i >= 0; i = next[i]!) {
        const r = size[i]!
        // The back's are too small and faint to tell a square from a round one, and squares cost far less.
        if (!front) ctx.rect(px[i]! - r * 0.89, py[i]! - r * 0.89, r * 1.78, r * 1.78)
        else {
          ctx.moveTo(px[i]! + r, py[i]!)
          ctx.arc(px[i]!, py[i]!, r, 0, Math.PI * 2)
        }
      }
      ctx.fill()
    }
  }

  const layBall = (scale: number) => {
    first.fill(-1)
    // The half a small ball does without.
    const extra = clamp((radius - 44) / 40)
    for (let i = 0; i < DOTS; i++) {
      const there = i % KEPT ? extra : 1
      if (!there) continue
      project(i, 1)
      const near = (atZ + 1) / 2
      // One light, from above and a little to the left, as on the app's own surfaces.
      const light = clamp(0.5 + (middle - atY) / radius * 0.42 - ((atX - SPHERE_SIDE / 2) / radius) * 0.22)
      const heat = warm[i]! * (atZ > 0 ? 1 : 0.6)
      const alpha = there * clamp(0.06 + near * near * (0.2 + 0.8 * light * light) + heat * 0.45)
      px[i] = atX
      py[i] = atY
      size[i] = (0.45 + near * 0.72 + heat * 0.35) * scale
      const step = Math.ceil(alpha * STEPS) + (atZ > 0 ? STEPS + 1 : 0)
      next[i] = first[step]!
      first[step] = i
    }
  }

  const drawDot = (dot: Dot, scale: number) => {
    const { x, y, z, running, reply, needs, lit, shown } = dot
    const near = (z + 1) / 2
    // Seen through the ball, a dot is fainter and smaller, but only an idle one fades away: what a space does shows from
    // the far side too, and more than an idle one in front does.
    const seen = shown * Math.max(clamp(0.22 + near * 0.95), running * 0.76, reply * 0.82, needs * 0.88, lit)
    const deep = 0.62 + 0.38 * Math.max(near, running * 0.6, reply * 0.6, lit)
    const r = (2.5 + running * 0.7 + reply * 1.5 + needs * 1.9 + lit * 0.7) * scale * deep * (0.4 + 0.6 * shown)

    // Room round it, so it never runs into the ball's own dots.
    ctx.globalCompositeOperation = 'destination-out'
    ctx.globalAlpha = seen * (0.55 + 0.45 * Math.max(reply, needs, lit))
    disc(x, y, r + (1.6 + 2.6 * Math.max(reply, needs)) * scale)
    ctx.fill()
    ctx.globalCompositeOperation = 'source-over'

    if (running) {
      const halo = r * glowing
      ctx.globalAlpha = seen * running * 0.9
      ctx.drawImage(glow, x - halo, y - halo, halo * 2, halo * 2)
    }
    if (needs) {
      // What holds it off the surface: a line down to its place on the ball.
      project(dot.spot, 1)
      const long = Math.hypot(x - atX, y - atY)
      ctx.globalAlpha = seen * needs * 0.8
      ctx.strokeStyle = ctx.fillStyle = amber
      ctx.lineWidth = 1.1 * scale
      if (long > r) {
        ctx.beginPath()
        ctx.moveTo(atX, atY)
        ctx.lineTo(x + ((atX - x) * r) / long, y + ((atY - y) * r) / long)
        ctx.stroke()
        disc(atX, atY, 1.5 * scale)
        ctx.fill()
      }
    }
    // Its own colour, crossing over from the accent as it comes to need the user, or stops.
    if (needs < 1) {
      ctx.globalAlpha = seen
      ctx.fillStyle = accent
      disc(x, y, r)
      ctx.fill()
    }
    if (needs) {
      ctx.globalAlpha = seen * needs
      ctx.fillStyle = amber
      disc(x, y, r)
      ctx.fill()
    }
    const ring = Math.max(reply, needs, lit)
    if (ring) {
      ctx.globalAlpha = seen * ring * (0.55 + 0.45 * lit)
      ctx.strokeStyle = needs > 0.5 ? amber : accent
      ctx.lineWidth = (1 + lit * 0.4) * Math.max(scale, 0.8)
      disc(x, y, r + (2.6 + lit * 1.2) * scale)
      ctx.stroke()
    }
  }

  /** A canvas that fails takes only itself away. */
  const safely = (paint: () => void) => {
    try {
      paint()
    } catch (error) {
      console.warn('Kothar: the Inbox sphere stopped drawing', error)
      broken = true
      halt()
      canvas.remove()
      onBroken?.()
    }
  }
  const draw = () => {
    ctx.clearRect(0, 0, SPHERE_SIDE, SPHERE_SIDE)
    if (radius <= 0) return
    // A small ball's dots are smaller, though not by as much, or they couldn't be seen.
    const scale = 0.5 + 0.5 * (radius / LARGE)
    placeDots()
    layBall(scale)
    drawBall(false)
    for (const dot of dots) if (dot.z <= 0 && !dot.lit && !dot.needs) drawDot(dot, scale)
    drawBall(true)
    for (const dot of dots) if (dot.z > 0 && !dot.lit && !dot.needs) drawDot(dot, scale)
    // One that needs the user is never under another, and one pointed at shows whole, from the far side too.
    for (const dot of dots) if (dot.needs && !dot.lit) drawDot(dot, scale)
    for (const dot of dots) if (dot.lit) drawDot(dot, scale)
    ctx.globalAlpha = 1
    placeLabel()
  }

  const placeLabel = () => {
    const dot = labelled && dots.find((d) => d.id === highlighted)
    if (!dot || !labelled) return
    // Over it, it's shifted back by as much of its own width as the dot is across the box: at either edge it ends there, so it never
    // leaves the box, and nothing has to measure it. Under the dot when that's near the top.
    const across = dot.x + (width - SPHERE_SIDE) / 2
    // A small ball would be hidden behind it, so there it goes beside the dot, on the outer side, or over the whole ball
    // where there isn't the room (a phone). One that's turning to the front ends up on the right (ASIDE), so its name is
    // there from the start.
    const right = (!inside && !still) || dot.x >= SPHERE_SIDE / 2
    const room = (right ? width - across : across) - 14
    const small = radius < LARGE / 2
    const beside = small && room >= 170
    labelled.style.maxWidth = beside ? `${Math.min(room, LABEL_WIDEST)}px` : `min(100%, ${LABEL_WIDEST}px)`
    if (beside) {
      labelled.style.left = `${across + (right ? 14 : -14)}px`
      labelled.style.top = `${dot.y}px`
      labelled.style.transform = `translate(${right ? 0 : -100}%, -50%)`
      return
    }
    const x = clamp(across / width) * 100
    labelled.style.left = `${x}%`
    if (small) {
      // Its bottom at the ball's top, but never up past what shows.
      const bottom = middle - radius * 1.07
      labelled.style.top = `${bottom}px`
      labelled.style.transform = `translate(${-x}%, max(-100%, ${-bottom - OVER_BOX}px))`
      return
    }
    const over = dot.y > 42
    labelled.style.top = `${over ? dot.y - 12 : dot.y + 12}px`
    labelled.style.transform = `translate(${-x}%, ${over ? -100 : 0}%)`
  }

  const halt = () => {
    cancelAnimationFrame(frame)
    clearTimeout(rest)
    frame = last = 0
    rest = undefined
  }
  const onFrame = (time: number) => {
    frame = 0
    const moving = step(last ? Math.min(64, time - last) / 1000 : 1 / 60)
    last = time
    safely(draw)
    if (broken) return
    if (moving) frame = requestAnimationFrame(onFrame)
    else if (turns())
      rest = setTimeout(() => {
        rest = undefined
        frame = requestAnimationFrame(onFrame)
      }, REST_MS)
    else last = 0
  }
  /** Something changed: draws until it has settled, or once where nothing may move. */
  const wake = () => {
    if (!mounted || broken || !accent || !radius || !onScreen || document.hidden) return halt()
    if (still) {
      halt()
      step(0)
      return safely(draw)
    }
    clearTimeout(rest)
    rest = undefined
    frame ||= requestAnimationFrame(onFrame)
  }

  const recolour = () => {
    // The computed colours, as the startup dots take them: whatever a theme says, these are colours a canvas knows. A
    // broken accent comes out as the text's colour, and a broken amber as the accent.
    const style = getComputedStyle(canvas)
    accent = style.color
    amber = style.outlineColor
    if (!/^[a-z-]+\(|^#/.test(amber)) amber = accent
    glow.width = glow.height = 64
    const g = glow.getContext('2d')
    if (g) {
      // Its fade is in the light, not in the colour, so any way of writing a colour will do.
      const fade = g.createRadialGradient(32, 32, 0, 32, 32, 32)
      for (const [at, alpha] of [[0, 0.75], [0.25, 0.4], [0.55, 0.12], [1, 0]] as const) fade.addColorStop(at, `rgb(0 0 0 / ${alpha})`)
      g.fillStyle = fade
      g.fillRect(0, 0, 64, 64)
      g.globalCompositeOperation = 'source-in'
      g.fillStyle = accent
      g.fillRect(0, 0, 64, 64)
    }
  }
  /** As sharp as the screen it's on. */
  const sharpen = () => {
    const ratio = window.devicePixelRatio || 1
    canvas.width = canvas.height = Math.round(SPHERE_SIDE * ratio)
    ctx.setTransform(canvas.width / SPHERE_SIDE, 0, 0, canvas.width / SPHERE_SIDE, 0, 0)
    wake()
  }

  const mount = (box: HTMLElement) => {
    mounted = true
    canvas.style.color = 'var(--accent)'
    canvas.style.outlineColor = 'var(--amber)'
    box.prepend(canvas)
    const gone = new AbortController()
    const { signal } = gone

    const follow = (change: () => void, target: EventTarget, ...types: string[]) => {
      for (const type of types) target.addEventListener(type, change, { signal })
    }
    follow(wake, document, 'visibilitychange')
    // Focus going into a frame of the window's blurs it a moment before the document has it again (window-focus.ts).
    follow(() => setTimeout(wake), window, 'focus', 'blur')
    // A screen that lost its drawings (the graphics card started over) gets them back.
    follow(wake, canvas, 'contextrestored')
    const motion = () => {
      still = mediaMatches('(prefers-reduced-motion: reduce)')
      wake()
    }
    if (typeof matchMedia === 'function') follow(motion, matchMedia('(prefers-reduced-motion: reduce)'), 'change')
    // Another screen, or the window zoomed: the query is about the ratio it had, so each change asks a new one.
    const watchRatio = () => {
      sharpen()
      if (typeof matchMedia === 'function') matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener('change', watchRatio, { signal, once: true })
    }

    const sizes = new ResizeObserver(([entry]) => {
      const { width: across, height } = entry!.contentRect
      // It opens facing what matters.
      if (!radius) yaw += toFront()
      width = across
      radius = (Math.min(across, height, SPHERE_SIDE) / 2) * FILL
      middle = Math.min(height, SPHERE_SIDE) / 2
      // The box glides to a new size (inbox.css), and the ball is always the size of its box: drawn here, before the
      // box's new size is painted, so it never reaches past it, over the words and the message box below.
      if (accent && !broken) safely(draw)
      wake()
    })
    sizes.observe(box)
    const seen =
      typeof IntersectionObserver === 'function'
        ? new IntersectionObserver((entries) => {
            onScreen = entries.at(-1)!.isIntersecting
            wake()
          })
        : undefined
    seen?.observe(box)
    safely(recolour)
    motion()
    watchRatio()
    return () => {
      mounted = false
      gone.abort()
      sizes.disconnect()
      seen?.disconnect()
      halt()
      canvas.remove()
      radius = 0
    }
  }

  const show = (spaces: readonly SphereSpace[], lit: string | undefined, look?: unknown) => {
    let changed = lit !== highlighted || look !== theme
    if (mounted && look !== theme) safely(recolour)
    highlighted = lit
    theme = look
    placeSpaces(spaces.map((s) => s.id), places)
    const now = new Map(spaces.map((s) => [s.id, s]))
    for (const dot of dots) {
      const space = now.get(dot.id)
      if (dot.gone !== !space || (space && space.state !== dot.state)) changed = true
      dot.gone = !space
      if (space) Object.assign(dot, { state: space.state, spot: places.get(dot.id)! })
      now.delete(dot.id)
    }
    for (const { id, state } of now.values()) {
      changed = true
      const there = { shown: 0, running: 0, reply: 0, needs: 0, lit: 0 }
      // Those there as it opens don't fade in one by one: the ball opens as it is.
      if (!radius) Object.assign(there, { shown: 1, [state]: 1 })
      dots.push({ id, state, spot: places.get(id)!, gone: false, ...there, x: 0, y: 0, z: 0 })
    }
    if (!changed) return
    warmed = false
    placeDots()
    placeLabel()
    wake()
  }

  return {
    mount,
    show,
    label(el) {
      labelled = el
      placeLabel()
    },
    pointer(now) {
      if (inside === now) return
      inside = now
      wake()
    },
    at(x, y, finger) {
      const reach = finger ? NEAR_FINGER : NEAR
      let found: string | undefined
      let best = reach
      for (const dot of dots) {
        if (dot.gone) continue
        // What's in front wins from an idle one behind it. The others show from the far side too, so there the nearest wins.
        const far = Math.hypot(dot.x + (width - SPHERE_SIDE) / 2 - x, dot.y - y) + (dot.z < 0 && dot.state === 'idle' ? reach * 0.45 : 0)
        if (far < best) [found, best] = [dot.id, far]
      }
      return found
    },
  }
}
