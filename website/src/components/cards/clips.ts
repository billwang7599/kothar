// Plays the homepage's clips ([data-clip]). The engine cards' clips play in step: the cards shown at this width start
// together from 0, each holds its last frame when it ends, and once all have ended they hold 1.5 s more and restart
// together; scrolling the row out of view pauses them, and back in view restarts the group from 0. A figure's clip
// loops on its own while it is half in view. Every [data-clips-toggle] button pauses and plays them all. Under reduced
// motion (html.still) nothing plays and the posters, each clip's final frame, stay.

const HOLD_MS = 1500

const clips = [...document.querySelectorAll<HTMLVideoElement>('[data-clip]')]
const cards = clips.filter((clip) => clip.closest('.cards'))
const figures = clips.filter((clip) => !cards.includes(clip))
const toggles = [...document.querySelectorAll<HTMLButtonElement>('[data-clips-toggle]')]
const inView = new Set<HTMLVideoElement>()
const ended = new Set<HTMLVideoElement>()
let paused = false
let running = false
let group: HTMLVideoElement[] = []
/** Bumped on every (re)start, so a start still waiting for clips to load is dropped once a newer one begins. */
let round = 0
let hold: ReturnType<typeof setTimeout> | undefined

/** The card clips the width rules show (a hidden card's has no layout box). */
const shown = () => cards.filter((clip) => clip.getClientRects().length > 0)
const rowInView = () => shown().some((clip) => inView.has(clip))

/** Resolves once the clip can play to its end (or after 4 s), loading it in full first. */
function loaded(clip: HTMLVideoElement) {
  if (clip.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA) return Promise.resolve()
  clip.preload = 'auto'
  return new Promise<void>((done) => {
    clip.addEventListener('canplaythrough', () => done(), { once: true })
    clip.addEventListener('error', () => done(), { once: true })
    // A browser that never says it can play through (data saver, Low Power Mode) shouldn't hold back the others.
    setTimeout(done, 4000)
    if (clip.readyState < HTMLMediaElement.HAVE_METADATA || clip.networkState === HTMLMediaElement.NETWORK_IDLE) clip.load()
  })
}

/** Stops the card clips and forgets the group, so the next start begins from 0. */
function stop() {
  round++
  clearTimeout(hold)
  running = false
  for (const clip of cards) clip.pause()
}

/** Rewinds the shown card clips and plays them together once all of them have loaded. */
async function start() {
  stop()
  const mine = round
  group = shown()
  ended.clear()
  await Promise.all(group.map(loaded))
  if (mine !== round || paused || !rowInView()) return
  running = true
  for (const clip of group) {
    clip.currentTime = 0
    void clip.play().catch(() => {})
  }
}

/** After the group's last clip ends: hold every final frame for a moment, then restart them all from 0. */
function holdThenRestart() {
  clearTimeout(hold)
  hold = setTimeout(() => void start(), HOLD_MS)
}

/** Starts, pauses or resumes the card group for the row's visibility and the toggle. */
function syncCards() {
  if (!rowInView()) return stop()
  if (paused) {
    clearTimeout(hold)
    for (const clip of cards) clip.pause()
    return
  }
  if (!running) return void start()
  // Back from Pause: the clips still playing go on; if all had ended, the hold before the restart begins again.
  for (const clip of group) if (!ended.has(clip)) void clip.play().catch(() => {})
  if (group.every((clip) => ended.has(clip))) holdThenRestart()
}

/** Loops each figure clip while it is half in view, unless the visitor paused them. */
function syncFigures() {
  for (const clip of figures) {
    if (!paused && inView.has(clip)) void clip.play().catch(() => {})
    else clip.pause()
  }
}

/** Plays the figure clips and the card group, unless the visitor paused them, and labels the toggles. */
function sync() {
  syncFigures()
  syncCards()
  for (const b of toggles) {
    b.textContent = paused ? 'Play' : 'Pause'
    b.setAttribute('aria-pressed', String(paused))
  }
}

if (!document.documentElement.classList.contains('still') && clips.length) {
  const io = new IntersectionObserver(
    (entries) => {
      const row = rowInView()
      for (const e of entries) {
        const clip = e.target as HTMLVideoElement
        if (e.isIntersecting) inView.add(clip)
        else inView.delete(clip)
      }
      syncFigures()
      if (rowInView() !== row) syncCards()
    },
    { threshold: 0.5 },
  )
  for (const clip of clips) {
    clip.muted = true
    io.observe(clip)
  }
  for (const clip of cards) {
    clip.loop = false
    clip.addEventListener('ended', () => {
      ended.add(clip)
      if (running && !paused && group.every((c) => ended.has(c))) holdThenRestart()
    })
  }
  // Crossing a width rule changes which cards show, so the new set starts together from 0.
  addEventListener('resize', () => {
    const now = shown()
    if (now.length === group.length && now.every((clip, i) => clip === group[i])) return
    stop()
    syncCards()
  })
  for (const b of toggles) {
    b.hidden = false
    b.addEventListener('click', () => {
      paused = !paused
      sync()
    })
  }
  sync()
}
