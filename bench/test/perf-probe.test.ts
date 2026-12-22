// The perf suite's in-page probe (perf/probe.js) in headless Chromium, on a small page built here: it still counts
// what it counted (blank frames, loading dots, dots while paused, drift), and it never lays the page out early itself.
// Needs bench/'s Playwright and its Chromium (kothar-ci has both); skipped where the browser can't start.
// PERF_PROBE=<file> runs the same tests against another probe, e.g. the old one, to see what they catch.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { forcedCounts, PROBE_URL } from '../perf/trace.ts'

const PROBE = readFileSync(process.env.PERF_PROBE ?? new URL('../perf/probe.js', import.meta.url), 'utf8') + `\n//# sourceURL=${PROBE_URL}\n`

// A transcript: a 300 px scroller with the loading row, 30 messages 100 px tall, then 3,000 px with no message and 5
// more messages at the bottom, and a line the "app" rewrites every 4 ms, so the page's layout is out of date whenever a
// frame starts.
const PAGE = `<!doctype html><body style="margin:0">
<div data-transcript-scroller style="height:300px;overflow:auto">
  <div data-loading-older id="dots" style="height:40px;opacity:0">…</div>
  ${Array.from({ length: 30 }, (_, i) => `<article data-feed-article style="height:100px">message ${i}</article>`).join('')}
  <div style="height:3000px"></div>
  ${Array.from({ length: 5 }, (_, i) => `<article data-feed-article style="height:100px">last ${i}</article>`).join('')}
</div>
<div id="ticker"></div>
<script>
  let n = 0
  setInterval(() => { const t = document.getElementById('ticker'); t.textContent = 'tick '.repeat(1 + (n++ % 40)); t.style.width = (100 + (n % 7)) + 'px' }, 4)
</script>
</body>`

let browser: any
let page: any
let skip = ''

before(async () => {
  try {
    const require = createRequire(process.env.PLAYWRIGHT_FROM ? join(process.env.PLAYWRIGHT_FROM, '/') : new URL('../', import.meta.url))
    browser = await require('playwright').chromium.launch({ args: ['--disable-gpu', '--disable-smooth-scrolling'] })
  } catch (error) {
    skip = `no headless Chromium here (${String(error).split('\n')[0]})`
  }
})
after(async () => {
  await browser?.close()
})

async function fresh() {
  const context = await browser.newContext({ viewport: { width: 800, height: 600 } })
  page = await context.newPage()
  await page.addInitScript(PROBE)
  // A real navigation: init scripts run in new documents, and setContent() only rewrites the blank page already open.
  await page.route('http://probe.test/', (route: any) => route.fulfill({ contentType: 'text/html', body: PAGE }))
  await page.goto('http://probe.test/')
  await page.evaluate(() => (window as any).__perf.wait(5))
  return context
}
/** settled() waits for the loading row to go, as the app's does once older messages are in. */
const loaded = () => page.evaluate(() => document.getElementById('dots')!.remove())
const scrollTo = (y: number) => page.evaluate((y: number) => (document.querySelector('[data-transcript-scroller]')!.scrollTop = y), y)
/** Records `frames` frames, with the page as set() leaves it, and returns what the probe saw. */
async function record(frames: number, set = () => {}) {
  await page.evaluate(() => (window as any).__perf.start())
  set()
  await page.evaluate((n: number) => (window as any).__perf.wait(n), frames)
  return page.evaluate(() => (window as any).__perf.stop())
}

test('the probe forces no style recalc or layout of its own while recording, reading drift or waiting to settle', async (t) => {
  if (skip) return t.skip(skip)
  const context = await fresh()
  try {
    await loaded()
    await scrollTo(500)
    await browser.startTracing(page, { categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline.stack'] })
    const seen = await record(60)
    await page.evaluate(() => (window as any).__perf.drift(30))
    await page.evaluate(() => (window as any).__perf.settled(5))
    const forced = forcedCounts(JSON.parse(String(await browser.stopTracing())).traceEvents)
    assert.ok(seen.frames.length >= 50, `recorded ${seen.frames.length} frames`)
    assert.equal(forced.forcedStyleProbe, 0, 'style recalcs the probe forced')
    assert.equal(forced.forcedLayoutProbe, 0, 'layouts the probe forced')
  } finally {
    await context.close()
  }
})

test('the trace tells a forced layout apart: script that reads a box in a frame shows as the app', async (t) => {
  if (skip) return t.skip(skip)
  const context = await fresh()
  try {
    await browser.startTracing(page, { categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline.stack'] })
    await page.evaluate(
      () =>
        new Promise<void>((done) => {
          let n = 0
          const tick = () => {
            // Change the page, then read a box: the browser must lay it out on the spot.
            const ticker = document.getElementById('ticker')!
            ticker.style.width = 100 + (n % 5) + 'px'
            ticker.getBoundingClientRect()
            if (++n < 20) requestAnimationFrame(tick)
            else done()
          }
          requestAnimationFrame(tick)
        }),
    )
    const forced = forcedCounts(JSON.parse(String(await browser.stopTracing())).traceEvents)
    assert.ok(forced.forcedLayoutApp + forced.forcedStyleApp >= 10, `forced by the page: ${JSON.stringify(forced)}`)
  } finally {
    await context.close()
  }
})

test('blank frames: counted while no message is in view, not while one is', async (t) => {
  if (skip) return t.skip(skip)
  const context = await fresh()
  try {
    await scrollTo(500)
    assert.equal((await record(20)).blankFrames, 0)
    await scrollTo(3200)
    const blank = await record(20)
    assert.ok(blank.blankFrames >= 15, `blank frames ${blank.blankFrames} of ${blank.frames.length}`)
  } finally {
    await context.close()
  }
})

test('loading dots: counted only when in view and faded in, and apart while paused', async (t) => {
  if (skip) return t.skip(skip)
  const context = await fresh()
  try {
    await scrollTo(0)
    assert.equal((await record(20)).dotsFrames, 0, 'dots in view but not faded in')
    await page.evaluate(() => (document.getElementById('dots')!.style.opacity = '1'))
    const shown = await record(20)
    assert.ok(shown.dotsFrames >= 15, `dots frames ${shown.dotsFrames}`)
    assert.equal(shown.pausedDotsFrames, 0)
    await page.evaluate(() => ((window as any).__perf.paused = true))
    const paused = await record(20)
    await page.evaluate(() => ((window as any).__perf.paused = false))
    assert.ok(paused.pausedDotsFrames >= 15, `paused dots frames ${paused.pausedDotsFrames}`)
    await scrollTo(1500)
    assert.equal((await record(20)).dotsFrames, 0, 'dots scrolled out of view')
  } finally {
    await context.close()
  }
})

test('drift: 0 while the view is still, the distance when the message under the eye moves, and an error at the bottom', async (t) => {
  if (skip) return t.skip(skip)
  const context = await fresh()
  try {
    await scrollTo(500)
    assert.equal(await page.evaluate(() => (window as any).__perf.drift(20)), 0)
    // The view creeps 3 px a frame by itself, as a bug that moved the reader would.
    const moved = await page.evaluate(async () => {
      const view = document.querySelector('[data-transcript-scroller]')!
      let on = true
      const creep = () => {
        view.scrollTop += 3
        if (on) requestAnimationFrame(creep)
      }
      requestAnimationFrame(creep)
      const px = await (window as any).__perf.drift(20)
      on = false
      return px
    })
    assert.ok(moved >= 45, `drift ${moved} px`)
    await scrollTo(99_999)
    await assert.rejects(page.evaluate(() => (window as any).__perf.drift(5)), /at the bottom/)
  } finally {
    await context.close()
  }
})

test('settled waits for a still view and frames are timed from requestAnimationFrame', async (t) => {
  if (skip) return t.skip(skip)
  const context = await fresh()
  try {
    await loaded()
    await scrollTo(500)
    await page.evaluate(() => (window as any).__perf.settled(5))
    const seen = await record(30)
    assert.ok(seen.frames.length >= 25 && seen.frames.every((f: number) => f > 0), `frames ${JSON.stringify(seen.frames)}`)
  } finally {
    await context.close()
  }
})
