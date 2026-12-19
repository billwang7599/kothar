// Runs in the page before Kothar's own code (Playwright's addInitScript). It watches every frame and long task and
// gives the suite a few measures; it changes nothing in the app. Plain JavaScript: the page loads it as it is.
;(() => {
  const perf = {
    recording: false,
    frames: [],
    longTasks: [],
    lastFrame: 0,
    // Per frame while recording: whether the "Loading earlier messages" dots were drawn, and whether the scroller
    // showed no message at all (blank space where rows should be).
    dotsFrames: 0,
    blankFrames: 0,
    pausedDotsFrames: 0,
    paused: false,
    start() {
      this.frames = []
      this.longTasks = []
      this.dotsFrames = this.blankFrames = this.pausedDotsFrames = 0
      this.lastFrame = 0
      this.recording = true
    },
    stop() {
      this.recording = false
      return { frames: this.frames, longTasks: this.longTasks, dotsFrames: this.dotsFrames, blankFrames: this.blankFrames, pausedDotsFrames: this.pausedDotsFrames }
    },
    scroller: () => document.querySelector('[data-transcript-scroller]'),
    // The first message whose box is in view, and where its top is: what the reader's eye is on.
    anchor() {
      const view = this.scroller()
      if (!view) return null
      const top = view.getBoundingClientRect().top
      for (const article of view.querySelectorAll('[data-feed-article]')) {
        const box = article.getBoundingClientRect()
        if (box.bottom > top + 1) return { el: article, top: box.top }
      }
      return null
    },
    // Frames until fn() is true, checked once a frame; resolves with the time of the frame that found it.
    until(fn, maxFrames = 6000) {
      return new Promise((resolve, reject) => {
        let n = 0
        const tick = (t) => {
          if (fn()) return resolve(t)
          if (++n > maxFrames) return reject(new Error('perf: gave up waiting after ' + maxFrames + ' frames'))
          requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      })
    },
    wait: (n) =>
      new Promise((resolve) => {
        const tick = () => (--n <= 0 ? resolve() : requestAnimationFrame(tick))
        requestAnimationFrame(tick)
      }),
    // Settled: the transcript's height and the anchor stayed the same for `quiet` frames in a row, with no dots.
    settled(quiet = 30) {
      let same = 0
      let last = ''
      return this.until(() => {
        const view = this.scroller()
        const a = this.anchor()
        const key = view ? `${view.scrollHeight}:${Math.round(view.scrollTop)}:${a ? Math.round(a.top) : ''}:${!!document.querySelector('[data-loading-older]')}` : ''
        same = key && key === last && !document.querySelector('[data-loading-older]') ? same + 1 : 0
        last = key
        return same >= quiet
      })
    },
    // How far the message under the reader's eye moves over `frames` frames from now, in px (largest distance seen).
    async drift(frames) {
      const first = this.anchor()
      if (!first) return -1
      // Drift only counts away from the bottom, where nothing should move the view: at the bottom, following a reply
      // is meant to. A run that stopped at the bottom measured nothing, so it fails instead of passing as 0.
      const view = this.scroller()
      if (view.scrollHeight - view.clientHeight - view.scrollTop < 200) throw new Error('perf: drift measured at the bottom of the chat')
      let el = first.el
      const top0 = first.top
      // A message drawn again (a new element for the same message) is found again by its text; one that's gone from
      // the page altogether counts as the view having moved far (9999).
      const key = (el.textContent || '').slice(0, 120)
      const find = () => [...view.querySelectorAll('[data-feed-article]')].find((a) => (a.textContent || '').slice(0, 120) === key)
      let worst = 0
      await new Promise((resolve) => {
        let n = 0
        const tick = () => {
          if (!el.isConnected) el = find() || el
          const top = el.isConnected ? el.getBoundingClientRect().top : NaN
          worst = Math.max(worst, Number.isNaN(top) ? 9999 : Math.abs(top - top0))
          if (++n >= frames) return resolve()
          requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      })
      return Math.round(worst)
    },
    // Time from a key's press to the frame after the target shows: press → found in a frame → painted. The key is
    // timed from its keydown, in the capture phase, before any of the app's handlers.
    keyAt: 0,
    async timeToShow(selector, maxFrames) {
      const at = await this.until(() => !!document.querySelector(selector) && this.keyAt > 0, maxFrames)
      const pressed = this.keyAt
      this.keyAt = 0
      // The frame that found it paints after this callback; the next frame's time is after that paint.
      const painted = await new Promise((resolve) => requestAnimationFrame((t) => resolve(t)))
      return { found: at - pressed, painted: painted - pressed }
    },
    // Keypress to paint while typing: from each keydown to the frame after it, as the eye sees the letter.
    typed: [],
    typing: false,
  }
  addEventListener(
    'keydown',
    (e) => {
      perf.keyAt = e.timeStamp
      if (e.target instanceof HTMLTextAreaElement && perf.typing) {
        const at = e.timeStamp
        requestAnimationFrame(() => requestAnimationFrame((t) => perf.typed.push(t - at)))
      }
    },
    true,
  )
  const frame = (t) => {
    if (perf.recording) {
      if (perf.lastFrame) perf.frames.push(t - perf.lastFrame)
      perf.lastFrame = t
      // The dots as the eye sees them: in the transcript's view and faded in. They wait out of sight for half a
      // second (styles.css .loading-later), and a loading row far above the view shows nothing either.
      const row = document.querySelector('[data-loading-older]')
      const scroller = row && perf.scroller()
      const r = scroller && row.getBoundingClientRect()
      const v = scroller && scroller.getBoundingClientRect()
      const dots = !!r && r.bottom > v.top && r.top < v.bottom && Number(getComputedStyle(row).opacity) > 0.05
      if (dots) perf.dotsFrames++
      if (dots && perf.paused) perf.pausedDotsFrames++
      const view = perf.scroller()
      if (view && view.scrollHeight > view.clientHeight) {
        const box = view.getBoundingClientRect()
        let any = false
        for (const article of view.querySelectorAll('[data-feed-article]')) {
          const r = article.getBoundingClientRect()
          if (r.bottom > box.top && r.top < box.bottom) {
            any = true
            break
          }
        }
        if (!any) perf.blankFrames++
      }
    }
    if (!perf.off) requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
  // The idle measure turns the frame watcher off, so its own per-frame work isn't counted as the app's.
  perf.off = false
  perf.sleep = () => {
    perf.off = true
  }
  try {
    new PerformanceObserver((list) => {
      if (perf.recording) for (const entry of list.getEntries()) perf.longTasks.push(entry.duration)
    }).observe({ type: 'longtask' })
  } catch {}
  window.__perf = perf
})()
