// Plays each engine card's clip ([data-clip]) on a loop while it is at least half in view, and pauses it when it
// leaves. The [data-clips-toggle] button pauses and plays them all. Under reduced motion (html.still) nothing plays and
// the posters, each clip's final frame, stay.

const clips = [...document.querySelectorAll<HTMLVideoElement>('[data-clip]')]
const toggles = [...document.querySelectorAll<HTMLButtonElement>('[data-clips-toggle]')]
const inView = new Set<HTMLVideoElement>()
let paused = false

/** Plays the clips in view, unless the visitor paused them. */
function sync() {
  for (const clip of clips) {
    if (!paused && inView.has(clip)) void clip.play().catch(() => {})
    else clip.pause()
  }
  for (const b of toggles) {
    b.textContent = paused ? 'Play' : 'Pause'
    b.setAttribute('aria-pressed', String(paused))
  }
}

if (!document.documentElement.classList.contains('still') && clips.length) {
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const clip = e.target as HTMLVideoElement
        if (e.isIntersecting) inView.add(clip)
        else inView.delete(clip)
      }
      sync()
    },
    { threshold: 0.5 },
  )
  for (const clip of clips) {
    clip.muted = true
    io.observe(clip)
  }
  for (const b of toggles) {
    b.hidden = false
    b.addEventListener('click', () => {
      paused = !paused
      sync()
    })
  }
  sync()
}
