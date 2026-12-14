// The motes (Particles.astro): fine particles drifting slowly behind a band, at three depths. The rules are in
// DESIGN.md, "Motes".
//
// - Ambient only. Motes wander on their own and wrap at the edges; nothing ever pulls them into a shape or a word.
// - Depth: a mote's depth (0.25–1) sets its size, brightness and speed, and how far it shifts with the pointer
//   (a few pixels of parallax, eased), so near motes move more than far ones. A few near ones carry a soft halo.
// - Near the pointer, motes brighten a little. Mouse and pen only; touch screens get the plain drift.
// - Colour comes from the band's CSS (--mote for near motes, --mote-far for far ones, --mote-accent for halos,
//   --mote-alpha for strength), so light, dark and the ink band each pick their own. A theme switch is picked up on the next frame.
// - Cost: the canvas is capped at 1.5× device pixels, the count follows the band's area (about 60 on a phone, up to
//   about 220 on a wide screen), and nothing draws while the band is off screen or the tab is hidden.
// - Reduced motion (html.still): one still frame, redrawn only when the band changes size.

type Mote = { x: number; y: number; z: number; vx: number; vy: number; r: number; a: number; tw: number; halo: boolean }

const root = document.documentElement
const still = root.classList.contains('still')
const DPR_CAP = 1.5
const AREA_PER_MOTE = 7000 // px² of band per mote
const MIN_MOTES = 40
const MAX_MOTES = 220
const PARALLAX = 14 // px a near mote shifts as the pointer crosses the band
const NEAR = 180 // px around the pointer where motes brighten

let pointer: { x: number; y: number } | null = null
addEventListener(
  'pointermove',
  (e) => {
    pointer = e.pointerType === 'touch' ? null : { x: e.clientX, y: e.clientY }
  },
  { passive: true },
)
document.addEventListener('pointerleave', () => (pointer = null))

// A soft round halo, drawn once and stamped under the near motes that carry one.
const halo = document.createElement('canvas')
{
  halo.width = halo.height = 64
  const h = halo.getContext('2d')!
  const g = h.createRadialGradient(32, 32, 0, 32, 32, 32)
  g.addColorStop(0, 'rgb(255 255 255 / 0.55)')
  g.addColorStop(0.35, 'rgb(255 255 255 / 0.16)')
  g.addColorStop(1, 'rgb(255 255 255 / 0)')
  h.fillStyle = g
  h.fillRect(0, 0, 64, 64)
}

function band(wrap: HTMLElement) {
  const canvas = wrap.querySelector('canvas')!
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  // A tinted copy of the halo per colour, so stamping it costs one drawImage.
  const tinted = document.createElement('canvas')
  tinted.width = tinted.height = 64
  const tint = tinted.getContext('2d')!

  let w = 0
  let h = 0
  let motes: Mote[] = []
  let colour = ''
  let mote = '255 255 255'
  let far = mote
  let accent = '37 99 217'
  let alpha = 0.7
  let px = 0 // eased parallax, -1…1 across the band
  let py = 0
  let visible = false
  let frame = 0
  let last = 0

  const readColour = () => {
    const css = getComputedStyle(wrap)
    const next = ['--mote', '--mote-far', '--mote-accent', '--mote-alpha'].map((v) => css.getPropertyValue(v)).join('|')
    if (next === colour) return
    colour = next
    mote = css.getPropertyValue('--mote').trim() || mote
    far = css.getPropertyValue('--mote-far').trim() || mote
    accent = css.getPropertyValue('--mote-accent').trim() || accent
    alpha = parseFloat(css.getPropertyValue('--mote-alpha')) || alpha
    tint.clearRect(0, 0, 64, 64)
    tint.globalCompositeOperation = 'source-over'
    tint.drawImage(halo, 0, 0)
    tint.globalCompositeOperation = 'source-in'
    tint.fillStyle = `rgb(${accent})`
    tint.fillRect(0, 0, 64, 64)
  }

  const spawn = (): Mote => {
    // Most motes are far and faint; few are near. Squaring the random number weights depth toward the back.
    const z = 0.25 + 0.75 * Math.random() ** 2
    const angle = Math.random() * Math.PI * 2
    const speed = (2 + Math.random() * 4) * z // px per second
    return {
      x: Math.random() * w,
      y: Math.random() * h,
      z,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 1.5 * z, // a slight rise, like dust in warm air
      r: 0.5 + z * 1.1,
      a: 0.25 + z * 0.75,
      tw: Math.random() * Math.PI * 2,
      halo: z > 0.8 && Math.random() < 0.35,
    }
  }

  const resize = () => {
    const rect = wrap.getBoundingClientRect()
    if (rect.width === w && rect.height === h) return
    w = rect.width
    h = rect.height
    const dpr = Math.min(devicePixelRatio || 1, DPR_CAP)
    canvas.width = Math.round(w * dpr)
    canvas.height = Math.round(h * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const count = Math.max(MIN_MOTES, Math.min(MAX_MOTES, Math.round((w * h) / AREA_PER_MOTE)))
    motes = motes.filter((m) => m.x <= w && m.y <= h).slice(0, count)
    while (motes.length < count) motes.push(spawn())
    draw(0)
  }

  const draw = (dt: number) => {
    readColour()
    const rect = wrap.getBoundingClientRect()
    // The pointer, relative to the band's centre, as -1…1; motes ease toward it over about a second.
    const local = pointer && pointer.y >= rect.top && pointer.y <= rect.bottom ? pointer : null
    const tx = local ? ((local.x - rect.left) / w) * 2 - 1 : 0
    const ty = local ? ((local.y - rect.top) / h) * 2 - 1 : 0
    const ease = 1 - Math.exp(-dt * 2)
    px += (tx - px) * ease
    py += (ty - py) * ease
    const lx = local ? local.x - rect.left : -1e4
    const ly = local ? local.y - rect.top : -1e4

    ctx.clearRect(0, 0, w, h)
    for (const m of motes) {
      if (dt) {
        m.x += m.vx * dt
        m.y += m.vy * dt
        m.tw += dt * (0.4 + m.z * 0.6)
        if (m.x < -8) m.x += w + 16
        else if (m.x > w + 8) m.x -= w + 16
        if (m.y < -8) m.y += h + 16
        else if (m.y > h + 8) m.y -= h + 16
      }
      const x = m.x - px * PARALLAX * m.z
      const y = m.y - py * PARALLAX * m.z
      const d = Math.hypot(x - lx, y - ly)
      const lit = d < NEAR ? (1 - d / NEAR) ** 2 : 0
      const a = alpha * m.a * (0.75 + 0.25 * Math.sin(m.tw)) * (1 + lit * 0.9)
      if (m.halo || lit > 0.3) {
        const s = (m.r + 2) * 6 * (1 + lit * 0.5)
        ctx.globalAlpha = Math.min(1, a * 0.6)
        ctx.drawImage(tinted, x - s / 2, y - s / 2, s, s)
      }
      ctx.globalAlpha = Math.min(1, a)
      ctx.fillStyle = `rgb(${m.z < 0.5 ? far : mote})`
      ctx.beginPath()
      ctx.arc(x, y, m.r, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.globalAlpha = 1
  }

  const tick = (now: number) => {
    frame = 0
    if (!visible || document.hidden) return
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0
    last = now
    draw(dt)
    frame = requestAnimationFrame(tick)
  }
  const run = () => {
    if (still || frame || !visible || document.hidden) return
    last = 0
    frame = requestAnimationFrame(tick)
  }

  new ResizeObserver(resize).observe(wrap)
  resize()
  if (still) {
    // Reduced motion: the still frame follows a theme switch too.
    new MutationObserver(() => draw(0)).observe(root, { attributes: true, attributeFilter: ['data-theme'] })
    return
  }
  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting
    run()
  }).observe(wrap)
  document.addEventListener('visibilitychange', run)
}

document.querySelectorAll<HTMLElement>('[data-motes]').forEach(band)
