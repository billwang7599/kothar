// The episode's player: a small themed page (an html view) holding the audio as a data: URL, since a view can load
// nothing else. Play and pause, a scrubber, the time, and the speed; all of it works from the keyboard once the page
// has focus: Space or K plays and pauses, the arrows (or J and L) move 10 seconds, and < and > change the speed.

export const SPEEDS = [1, 1.25, 1.5, 2, 0.75]

const escape = (text: string) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

export function playerPage(audio: { mime: string; base64: string; title: string; seconds: number }): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><style>
  html, body { margin: 0; background: transparent; }
  .player { display: flex; align-items: center; gap: var(--k-space-3, 12px); padding: 4px 2px; font: var(--k-weight-regular) var(--k-text-sm, 13px) / 1.4 var(--k-font); color: var(--k-text); }
  .play { flex: none; width: 36px; height: 36px; padding: 0; border-radius: 50%; border-color: var(--k-accent); background: var(--k-accent); color: var(--k-on-accent); }
  .play:hover { background: var(--k-accent-hover); }
  .play svg { width: 14px; height: 14px; fill: currentColor; transition: opacity var(--k-fast, 120ms) var(--k-ease, ease); }
  .play .pause { display: none; }
  .playing .play .pause { display: block; }
  .playing .play .start { display: none; }
  .track { flex: 1; min-width: 80px; display: flex; flex-direction: column; gap: 2px; }
  input[type=range] { width: 100%; margin: 0; accent-color: var(--k-accent); cursor: pointer; }
  .times { display: flex; justify-content: space-between; color: var(--k-muted); font: var(--k-weight-regular) var(--k-text-xs, 11px) / 1.3 var(--k-mono); font-variant-numeric: tabular-nums; }
  .speed { flex: none; min-width: 52px; font-variant-numeric: tabular-nums; }
  button:focus-visible, input:focus-visible { outline: 2px solid var(--k-accent); outline-offset: 2px; }
</style></head><body>
<div class="player" id="player">
  <button class="play" id="play" aria-label="Play ${escape(audio.title)}" title="Play (Space)">
    <svg class="start" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5v11l9.5-5.5z"/></svg>
    <svg class="pause" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5h3v11H4zM9 2.5h3v11H9z"/></svg>
  </button>
  <div class="track">
    <input id="seek" type="range" min="0" max="${Math.max(1, Math.round(audio.seconds))}" step="1" value="0" aria-label="Position">
    <div class="times"><span id="at">0:00</span><span id="length">${clock(audio.seconds)}</span></div>
  </div>
  <button class="speed k-ghost k-small" id="speed" aria-label="Playback speed" title="Speed (&lt; and &gt;)">1×</button>
</div>
<audio id="audio" preload="auto" src="data:${audio.mime};base64,${audio.base64}"></audio>
<script>
  const SPEEDS = ${JSON.stringify(SPEEDS)}
  const audio = document.getElementById('audio')
  const player = document.getElementById('player')
  const play = document.getElementById('play')
  const seek = document.getElementById('seek')
  const at = document.getElementById('at')
  const length = document.getElementById('length')
  const speed = document.getElementById('speed')
  let dragging = false
  const clock = (s) => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') }
  const toggle = () => (audio.paused ? audio.play() : audio.pause())
  const move = (by) => { audio.currentTime = Math.min(audio.duration || 0, Math.max(0, audio.currentTime + by)) }
  const setSpeed = (step) => {
    const i = SPEEDS.indexOf(audio.playbackRate)
    const sorted = [...SPEEDS].sort((a, b) => a - b)
    const next = step === 0 ? SPEEDS[(i + 1) % SPEEDS.length] : sorted[Math.min(sorted.length - 1, Math.max(0, sorted.indexOf(audio.playbackRate) + step))]
    audio.playbackRate = next
    speed.textContent = next + '×'
  }
  play.addEventListener('click', toggle)
  speed.addEventListener('click', () => setSpeed(0))
  audio.addEventListener('play', () => { player.classList.add('playing'); play.setAttribute('aria-label', 'Pause'); play.title = 'Pause (Space)' })
  audio.addEventListener('pause', () => { player.classList.remove('playing'); play.setAttribute('aria-label', 'Play'); play.title = 'Play (Space)' })
  audio.addEventListener('loadedmetadata', () => { seek.max = Math.max(1, Math.round(audio.duration)); length.textContent = clock(audio.duration) })
  audio.addEventListener('timeupdate', () => { if (!dragging) seek.value = audio.currentTime; at.textContent = clock(audio.currentTime) })
  seek.addEventListener('input', () => { dragging = true; at.textContent = clock(seek.value) })
  seek.addEventListener('change', () => { audio.currentTime = Number(seek.value); dragging = false })
  document.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (e.target === seek && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return
    if (e.key === ' ' || e.key === 'k') { if (e.target === play || e.target === speed) return; e.preventDefault(); toggle() }
    else if (e.key === 'ArrowLeft' || e.key === 'j') { e.preventDefault(); move(-10) }
    else if (e.key === 'ArrowRight' || e.key === 'l') { e.preventDefault(); move(10) }
    else if (e.key === '<' || e.key === ',') setSpeed(-1)
    else if (e.key === '>' || e.key === '.') setSpeed(1)
  })
</script>
</body></html>`
}

export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** "8 min", or "45 s" for a short one. */
export function length(seconds: number): string {
  return seconds < 60 ? `${Math.round(seconds)} s` : `${Math.round(seconds / 60)} min`
}
