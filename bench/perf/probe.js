// Runs in the page before Kothar's own code (Playwright's addInitScript). It watches every frame and long task and
// gives the suite a few measures; it changes nothing in the app. Plain JavaScript: the page loads it as it is.
//
// It never reads a box or a computed style where that would make the browser lay the page out early. A read in a
// requestAnimationFrame callback (or any script between frames) finds the page changed since the last frame and forces
// a style and layout pass then and there; the app's own work later in the frame changes it again and the browser lays
// it out a second time. The first probe did that every frame while recording: 249 forced restyles in one streamed
// reply, 342 while scrolling through one, all counted as the app's. Now every such read waits for afterLayout(): a
// ResizeObserver callback, which the browser runs inside its own frame step right after style and layout and before
// paint, so the boxes are already worked out and reading them costs nothing extra. Frame times still come from
// requestAnimationFrame's timestamps, which read nothing.
;(() => {
  // Observing an element anew always earns one callback, in the next frame, after its layout. So: queue the read,
  // observe the page's root element, and stop observing it in the callback. Only ever called from requestAnimationFrame
  // (never from inside the callback itself, where a new observation would wait a frame and Chrome reports a loop).
  const later = []
  let watcher
  const afterLayout = (fn) => {
    later.push(fn)
    if (later.length > 1) return
    watcher ??= new ResizeObserver(() => {
      watcher.unobserve(document.documentElement)
      for (const read of later.splice(0)) read()
    })
    watcher.observe(document.documentElement)
  }
  // fn(t) after each frame's layout from the next one on (t: that frame's requestAnimationFrame time) until it returns
  // something truthy; resolves with that.
  const eachLayout = (fn, maxFrames = 6000) =>
    new Promise((resolve, reject) => {
      let n = 0
      const tick = (t) =>
        afterLayout(() => {
          let got
          try {
            got = fn(t)
          } catch (error) {
            return reject(error)
          }
          if (got) return resolve(got)
          if (++n > maxFrames) return reject(new Error('perf: gave up waiting after ' + maxFrames + ' frames'))
          requestAnimationFrame(tick)
        })
      requestAnimationFrame(tick)
    })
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
    // Frames until fn() is true, checked once a frame; resolves with the time of the frame that found it. fn runs at the
    // frame's start, so it may only look for elements, never read a box (that's what settled() and drift() are for).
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
    // Settled: the transcript's height and the anchor stayed the same for `quiet` frames in a row, with no dots. Read
    // after each frame's layout, so waiting for it doesn't lay the page out early either.
    settled(quiet = 30) {
      let same = 0
      let last = ''
      return eachLayout(() => {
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
      // Drift only counts away from the bottom, where nothing should move the view: at the bottom, following a reply
      // is meant to. A run that stopped at the bottom measured nothing, so it fails instead of passing as 0. Every read
      // is after a frame's layout (afterLayout), the first one included.
      const start = await eachLayout(() => {
        const first = this.anchor()
        if (!first) return { none: true }
        const view = this.scroller()
        return { first, atBottom: view.scrollHeight - view.clientHeight - view.scrollTop < 200 }
      })
      if (start.none) return -1
      if (start.atBottom) throw new Error('perf: drift measured at the bottom of the chat')
      const view = this.scroller()
      let el = start.first.el
      const top0 = start.first.top
      // A message drawn again (a new element for the same message) is found again by its text; one that's gone from
      // the page altogether counts as the view having moved far (9999).
      const key = (el.textContent || '').slice(0, 120)
      const find = () => [...view.querySelectorAll('[data-feed-article]')].find((a) => (a.textContent || '').slice(0, 120) === key)
      let worst = 0
      let n = 0
      await eachLayout(() => {
        if (!el.isConnected) el = find() || el
        const top = el.isConnected ? el.getBoundingClientRect().top : NaN
        worst = Math.max(worst, Number.isNaN(top) ? 9999 : Math.abs(top - top0))
        return ++n >= frames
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
  // What one frame showed, read after its layout: whether the "Loading earlier messages" dots were drawn, and whether
  // the scroller showed no message at all. `paused` is as it was when the frame began.
  const look = (paused) => {
    if (!perf.recording) return
    // The dots as the eye sees them: in the transcript's view and faded in. They wait out of sight for half a second
    // (styles.css .loading-later), and a loading row far above the view shows nothing either.
    const row = document.querySelector('[data-loading-older]')
    const scroller = row && perf.scroller()
    const r = scroller && row.getBoundingClientRect()
    const v = scroller && scroller.getBoundingClientRect()
    const dots = !!r && r.bottom > v.top && r.top < v.bottom && Number(getComputedStyle(row).opacity) > 0.05
    if (dots) perf.dotsFrames++
    if (dots && paused) perf.pausedDotsFrames++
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
  const frame = (t) => {
    if (perf.recording) {
      if (perf.lastFrame) perf.frames.push(t - perf.lastFrame)
      perf.lastFrame = t
      const paused = perf.paused
      afterLayout(() => look(paused))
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
