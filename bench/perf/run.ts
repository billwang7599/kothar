// The perf suite: runs every scenario against the built UI in headless Chromium, with Kothar's core in this process on
// the fake engine (the windowless ones, such as extensions, need neither), and prints one JSON object of metrics (lower is always better). check.ts compares it with
// baseline.json. Run on kothar-ci (CONTRIBUTING.md → Performance), never against a real engine or model.
//
//   node bench/perf/run.ts [--runs 3] [--out results.json] [--only scroll,typing] [--base ../base-checkout]
//
// --base: a built checkout of the commit to compare with (the PR's base). The stream scenario then runs for it and for
// this checkout alternately, PAIRED_ROUNDS each (paired.ts), and the result carries both sides' rounds under `paired`.
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { cpus } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { gzipSync } from 'node:zlib'
import { REPO, startKothar, type Running } from './core.ts'
import { LONG } from './seed.ts'
import { takeLock } from '../../scripts/ci-lock.mjs'
import { extensionsScenario } from './extension-process.ts'
import { pairedOrder, PAIRED_ROUNDS } from './paired.ts'
import { forcedCounts, PROBE_URL } from './trace.ts'

type Page = any
type Metrics = Record<string, number>

const args = process.argv.slice(2)
const option = (name: string, fallback: string) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : fallback
}
const RUNS = Number(option('runs', '5'))
const OUT = option('out', '')
const ONLY = option('only', '').split(',').filter(Boolean)
const BASE = option('base', '')
// Every timed scenario runs with the CPU slowed 4×: a fast machine hides slow frames, and a slowed one magnifies
// changes so they rise above noise.
const THROTTLE = 4
const VIEWPORT = { width: 1440, height: 900 }

// Playwright comes from bench/'s own install, or PLAYWRIGHT_FROM (a folder with node_modules/playwright).
const require = createRequire(process.env.PLAYWRIGHT_FROM ? join(process.env.PLAYWRIGHT_FROM, '/') : new URL('../', import.meta.url))
const { chromium } = require('playwright')
// PERF_PROBE: another probe file in place of probe.js, to measure the same build with an older probe (see the
// Decisions line on the probe in CONTRIBUTING.md). The sourceURL names it in traces, so PERF_TRACE_FORCED can tell the
// probe's forced layouts from the app's.
const PROBE = readFileSync(process.env.PERF_PROBE ?? new URL('./probe.js', import.meta.url), 'utf8') + `\n//# sourceURL=${PROBE_URL}\n`
// PERF_TRACE_FORCED=1: trace each recorded part and add how many style recalcs and layouts script forced early, split
// into the probe's and the app's (forced*Probe, forced*App). For diagnosis only: tracing slows the page, so its timings
// don't compare with the baseline; never record a baseline from such a run.
const TRACE_FORCED = !!process.env.PERF_TRACE_FORCED

// The baseline's timings are only comparable on a quiet machine: on kothar-ci other jobs (tests, builds, screenshots)
// can take most of its cores, and under that every timed metric reads 30–200% worse. So before each scenario the suite
// waits until the rest of the machine is quiet (at least QUIET_IDLE of all cores idle over 2 s), and gives up after
// PERF_QUIET_WAIT minutes (default 20) with an error that says so, rather than reporting noise as a regression.
const QUIET_IDLE = Number(process.env.PERF_QUIET_IDLE ?? '0.85')
const QUIET_WAIT_MS = Number(process.env.PERF_QUIET_WAIT ?? '20') * 60_000
const cpuTimes = () => cpus().reduce((t, c) => ({ idle: t.idle + c.times.idle, total: t.total + Object.values(c.times).reduce((a, b) => a + b, 0) }), { idle: 0, total: 0 })
async function idleShare(ms = 2000) {
  const a = cpuTimes()
  await wait(ms)
  const b = cpuTimes()
  return (b.idle - a.idle) / Math.max(1, b.total - a.total)
}
export async function waitForQuiet() {
  const start = Date.now()
  let told = false
  for (;;) {
    const idle = await idleShare()
    if (idle >= QUIET_IDLE) return
    if (Date.now() - start > QUIET_WAIT_MS) {
      // check.ts reports this as "not measured" (exit 75), never as a slowdown.
      throw Object.assign(new Error(`machine too busy to measure: only ${Math.round(idle * 100)}% idle after ${QUIET_WAIT_MS / 60_000} min (needs ${Math.round(QUIET_IDLE * 100)}%). Timings now wouldn't compare with the baseline; try again when other jobs finish.`), { code: 'PERF_MACHINE_BUSY' })
    }
    if (!told) console.error(`waiting for a quiet machine: ${Math.round(idle * 100)}% idle, needs ${Math.round(QUIET_IDLE * 100)}%…`)
    told = true
  }
}

const median = (xs: number[]) => {
  if (!xs.length) return 0
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
const pct = (xs: number[], p: number) => {
  if (!xs.length) return 0
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]
}
const round = (n: number, places = 1) => Math.round(n * 10 ** places) / 10 ** places

async function cdpMetrics(cdp: any): Promise<Metrics> {
  const { metrics } = await cdp.send('Performance.getMetrics')
  return Object.fromEntries(metrics.map((m: { name: string; value: number }) => [m.name, m.value]))
}

/** Records frames, long tasks and the renderer's layout/style/script counters around fn. */
async function recorded(page: Page, cdp: any, fn: () => Promise<void>) {
  const tracer = TRACE_FORCED ? page.context().browser() : undefined
  if (tracer) await tracer.startTracing(page, { categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline.stack'] })
  const before = await cdpMetrics(cdp)
  const t0 = Date.now()
  await page.evaluate(() => (window as any).__perf.start())
  await fn()
  const seen = await page.evaluate(() => (window as any).__perf.stop())
  const wall = Date.now() - t0
  const after = await cdpMetrics(cdp)
  const forced = tracer ? forcedCounts(JSON.parse(String(await tracer.stopTracing())).traceEvents) : {}
  const d = (k: string) => (after[k] ?? 0) - (before[k] ?? 0)
  const frames: number[] = seen.frames
  // A frame is dropped when it took more than 1.5 of a 60 Hz frame; long frames are over 50 ms (a visible hitch).
  return {
    frameP50: round(median(frames)),
    frameP95: round(pct(frames, 95)),
    droppedFrames: frames.filter((f) => f > 25).length,
    longFrames: frames.filter((f) => f > 50).length,
    longTasks: seen.longTasks.length,
    longTaskMs: round(seen.longTasks.reduce((a: number, b: number) => a + b, 0), 0),
    layouts: d('LayoutCount'),
    styleRecalcs: d('RecalcStyleCount'),
    layoutMs: round(d('LayoutDuration') * 1000, 0),
    styleMs: round(d('RecalcStyleDuration') * 1000, 0),
    scriptMs: round(d('ScriptDuration') * 1000, 0),
    busyMsPerS: round((d('TaskDuration') * 1000) / (wall / 1000)),
    wallMs: wall,
    dotsFrames: seen.dotsFrames,
    pausedDotsFrames: seen.pausedDotsFrames,
    blankFrames: seen.blankFrames,
    ...forced,
  }
}

type Session = { page: Page; cdp: any; close: () => Promise<void> }

async function open(browser: any, kothar: Running, { chat = LONG.id, skipIntro = true, throttle = THROTTLE } = {}): Promise<Session> {
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1, colorScheme: 'light', reducedMotion: 'no-preference' })
  const page = await context.newPage()
  page.on('pageerror', (e: Error) => console.error('pageerror', String(e).slice(0, 300)))
  await page.addInitScript(PROBE)
  await page.addInitScript(
    ({ chat, skipIntro }: { chat: string; skipIntro: boolean }) => {
      if (skipIntro) sessionStorage.setItem('kothar.intro.played', 'true')
      localStorage.setItem('kothar.selectedChat', chat)
    },
    { chat, skipIntro },
  )
  const cdp = await context.newCDPSession(page)
  await cdp.send('Performance.enable')
  if (throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle })
  return { page, cdp, close: () => context.close() }
}

/** Opens the long chat and waits until it's drawn and still. */
async function openLong(browser: any, kothar: Running) {
  const s = await open(browser, kothar)
  await s.page.goto(`${kothar.url}/#token=${kothar.token}`)
  await s.page.locator('[data-composer] textarea').waitFor()
  await s.page.locator('[data-feed-article]').first().waitFor()
  await s.page.evaluate(() => (window as any).__perf.settled(30))
  return s
}

// ── Scenarios ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Wheel events one per frame, as a trackpad sends them. */
async function wheel(page: Page, deltas: number[]) {
  await page.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2)
  for (const dy of deltas) {
    await page.mouse.wheel(0, dy)
    await page.evaluate(() => (window as any).__perf.wait(1))
  }
}
const flick = (dy: number, n: number) => Array.from({ length: n }, () => dy)
// A flick that then coasts: big steps that shrink, as momentum scrolling sends.
const momentum = (dy: number, n: number) => Array.from({ length: n }, (_, i) => Math.round(dy * 0.9 ** i)).filter((d) => Math.abs(d) >= 2)
async function pause(page: Page, frames: number) {
  await page.evaluate(async (frames: number) => {
    const perf = (window as any).__perf
    perf.paused = true
    await perf.wait(frames)
    perf.paused = false
  }, frames)
}

/** Erratic scrolling in the 2,000-message chat: flicks, momentum, pauses mid-scroll, reversals, older pages loading. */
async function scrollScenario(browser: any, kothar: Running): Promise<Metrics> {
  const { page, cdp, close } = await openLong(browser, kothar)
  try {
    const m = await recorded(page, cdp, async () => {
      await wheel(page, flick(-120, 10))
      await pause(page, 20)
      await wheel(page, momentum(-600, 40))
      await pause(page, 40)
      await wheel(page, flick(200, 6)) // reversal
      await wheel(page, flick(-200, 6))
      await pause(page, 10)
      for (let i = 0; i < 4; i++) {
        // long fast flings up: older pages load in ahead of the view
        await wheel(page, momentum(-1500, 30))
        await pause(page, 15)
      }
      for (let i = 0; i < 16; i++) await wheel(page, [i % 2 ? 90 : -110]) // jitter
      await pause(page, 30)
      await wheel(page, momentum(2000, 30)) // fling back down
      await pause(page, 30)
    })
    // Drift: in the 5 s (300 frames at 60 Hz) after scrolling stops, away from the bottom, nothing may move.
    const drift = await page.evaluate(() => (window as any).__perf.drift(300))
    return { ...m, driftPx: drift }
  } finally {
    await close()
  }
}

/** A fake reply streams while the reader scrolls up and down in it, then stops away from the bottom. */
async function streamScenario(browser: any, kothar: Running): Promise<{ stream: Metrics; scrollWhileStreaming: Metrics }> {
  const { page, cdp, close } = await openLong(browser, kothar)
  try {
    const send = async () => {
      await page.locator('[data-composer] textarea').fill('Tell me about the scroll')
      await page.keyboard.press('Enter')
      await page.locator('[data-composer] textarea').fill('')
    }
    const idle = () => page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'), null, { timeout: 120_000, polling: 'raf' })
    // 1. Just watching it stream, at the bottom.
    const stream = await recorded(page, cdp, async () => {
      await send()
      await page.waitForFunction(() => document.querySelector('[aria-busy="true"]'), null, { timeout: 30_000, polling: 'raf' })
      await idle()
    })
    await page.evaluate(() => (window as any).__perf.settled(30))
    // 2. Scrolling while the next one streams, then stopping mid-chat and reading.
    let drift = 0
    const scrolled = await recorded(page, cdp, async () => {
      await send()
      await page.waitForFunction(() => document.querySelector('[aria-busy="true"]'), null, { timeout: 30_000, polling: 'raf' })
      await wheel(page, momentum(-500, 20))
      await pause(page, 20)
      await wheel(page, flick(150, 4))
      await wheel(page, momentum(-900, 25))
      drift = await page.evaluate(() => (window as any).__perf.drift(300))
      await idle()
    })
    return { stream, scrollWhileStreaming: { ...scrolled, driftPx: drift } }
  } finally {
    await close()
  }
}

/** Keypress to paint in the message box of the long chat: 60 letters, one at a time. */
async function typingScenario(browser: any, kothar: Running): Promise<Metrics> {
  const { page, cdp, close } = await openLong(browser, kothar)
  try {
    await page.locator('[data-composer] textarea').click()
    await page.evaluate(() => {
      const perf = (window as any).__perf
      perf.typed = []
      perf.typing = true
    })
    const m = await recorded(page, cdp, async () => {
      for (const ch of 'the quick brown fox jumps over the lazy dog and keeps going on'.slice(0, 60)) {
        await page.keyboard.press(ch === ' ' ? 'Space' : ch)
        await page.evaluate(() => (window as any).__perf.wait(2))
      }
    })
    const typed: number[] = await page.evaluate(() => (window as any).__perf.typed)
    return { keyToPaintP50: round(median(typed)), keyToPaintP95: round(pct(typed, 95)), layouts: m.layouts, styleRecalcs: m.styleRecalcs, longTasks: m.longTasks }
  } finally {
    await close()
  }
}

/** Startup to a usable workspace for a set-up user, intro skipped: the long chat drawn and the message box there. */
async function startupScenario(browser: any, kothar: Running): Promise<Metrics> {
  const s = await open(browser, kothar)
  try {
    await s.page.goto(`${kothar.url}/#token=${kothar.token}`)
    const at = await s.page.evaluate(async () => {
      const perf = (window as any).__perf
      return perf.until(() => !!document.querySelector('[data-composer] textarea') && !!document.querySelector('[data-feed-article]'))
    })
    await s.page.evaluate(() => (window as any).__perf.settled(30))
    const nav = await s.page.evaluate(() => {
      const n = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming
      return { dcl: n.domContentLoadedEventEnd, load: n.loadEventEnd }
    })
    return { interactiveMs: round(at, 0), domContentLoadedMs: round(nav.dcl, 0) }
  } finally {
    await s.close()
  }
}

/** The intro as a set-up user sees it on launch, CPU slowed 4×: its frames until the workspace takes over. */
async function introScenario(browser: any, kothar: Running): Promise<Metrics> {
  const s = await open(browser, kothar, { skipIntro: false })
  try {
    await s.page.goto(`${kothar.url}/#token=${kothar.token}`)
    const m = await recorded(s.page, s.cdp, async () => {
      await s.page.evaluate(() => (window as any).__perf.until(() => !!document.querySelector('[data-composer] textarea') && !!document.querySelector('[data-feed-article]')))
    })
    const frames = await s.page.evaluate(() => (window as any).__perf.frames.length)
    if (frames < 20) throw new Error(`intro: only ${frames} frames recorded; did it play?`)
    return { frameP50: m.frameP50, frameP95: m.frameP95, droppedFrames: m.droppedFrames, longTasks: m.longTasks, longTaskMs: m.longTaskMs, toWorkspaceMs: m.wallMs }
  } finally {
    await s.close()
  }
}

/** Time from the key to the frame after it's painted, for ⌘O, ⌘K, Settings and moving between spaces. */
async function openScenario(browser: any, kothar: Running): Promise<Metrics> {
  const { page, close } = await openLong(browser, kothar)
  // A key now and then lands while the window is still settling from the last switch and opens nothing; it's pressed
  // again (at most twice) and timed from the press that worked. Each retry is counted and printed, never hidden.
  let retries = 0
  const press = async (key: string, selector: string) => {
    for (let attempt = 0; ; attempt++) {
      await page.evaluate(() => ((window as any).__perf.keyAt = 0))
      const shown = page.evaluate((selector: string) => (window as any).__perf.timeToShow(selector, 600), selector)
      await page.keyboard.press(key)
      try {
        return (await shown).painted as number
      } catch (error) {
        if (attempt >= 2) throw error
        retries++
      }
    }
  }
  const closed = () => page.waitForFunction(() => !document.querySelector('[role=dialog]'), null, { polling: 'raf' })
  const out: Record<string, number[]> = { searchMs: [], actionsMs: [], settingsMs: [], switchSpaceMs: [], switchBackMs: [] }
  try {
    for (let i = 0; i < 5; i++) {
      out.searchMs.push(await press('Control+o', '[role=dialog] input[placeholder="Search spaces and messages"]'))
      await page.keyboard.press('Escape')
      await closed()
      out.actionsMs.push(await press('Control+k', '[role=dialog] [role=listbox]'))
      await page.keyboard.press('Escape')
      await closed()
      out.settingsMs.push(await press('Control+Comma', '[role=dialog] input[placeholder="Search settings"]'))
      await page.keyboard.press('Escape')
      await closed()
      // To the next space (Medium chat, 200 messages) and back to the long one: until the other chat's messages show.
      const away = page.evaluate(async (from: string) => {
        const perf = (window as any).__perf
        const at = await perf.until(() => perf.keyAt > 0 && localStorage.getItem('kothar.selectedChat') !== from && !!document.querySelector('[data-feed-article]') && !!document.querySelector('[data-composer] textarea'))
        const pressed = perf.keyAt
        perf.keyAt = 0
        const painted = await new Promise<number>((r) => requestAnimationFrame(r))
        return { at: at - pressed, painted: painted - pressed }
      }, LONG.id)
      await page.keyboard.press('Control+ArrowDown')
      out.switchSpaceMs.push((await away).painted)
      await page.evaluate(() => (window as any).__perf.settled(20))
      const back = page.evaluate(async (to: string) => {
        const perf = (window as any).__perf
        const at = await perf.until(() => perf.keyAt > 0 && localStorage.getItem('kothar.selectedChat') === to && !!document.querySelector('[data-feed-article]'))
        const pressed = perf.keyAt
        perf.keyAt = 0
        const painted = await new Promise<number>((r) => requestAnimationFrame(r))
        return { at: at - pressed, painted: painted - pressed }
      }, LONG.id)
      await page.keyboard.press('Control+ArrowUp')
      out.switchBackMs.push((await back).painted)
      await page.evaluate(() => (window as any).__perf.settled(20))
    }
    if (retries) console.error(`open: ${retries} key(s) pressed again`)
    return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, round(median(v), 0)]))
  } catch (error) {
    if (process.env.PERF_SHOTS) await page.screenshot({ path: join(process.env.PERF_SHOTS, 'open-failed.png') })
    console.error('open: failed after', JSON.stringify(out))
    throw error
  } finally {
    await close()
  }
}

/** Main-thread work while nothing happens, and the heap and DOM size, with the long chat open and settled. */
async function idleScenario(browser: any, kothar: Running): Promise<Metrics> {
  const { page, cdp, close } = await openLong(browser, kothar)
  try {
    await page.evaluate(() => (window as any).__perf.sleep())
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
    await cdp.send('HeapProfiler.enable')
    await cdp.send('HeapProfiler.collectGarbage')
    const before = await cdpMetrics(cdp)
    const t0 = Date.now()
    // real-time: idle work is measured over a fixed window of wall time; nothing is awaited but the clock itself.
    await new Promise((r) => setTimeout(r, 5000))
    const after = await cdpMetrics(cdp)
    const seconds = (Date.now() - t0) / 1000
    await cdp.send('HeapProfiler.collectGarbage')
    const heap = await cdpMetrics(cdp)
    return {
      idleBusyMsPerS: round(((after.TaskDuration - before.TaskDuration) * 1000) / seconds),
      idleLayouts: after.LayoutCount - before.LayoutCount,
      idleStyleRecalcs: after.RecalcStyleCount - before.RecalcStyleCount,
      heapMB: round(heap.JSHeapUsedSize / 1048576),
      // Elements in the page now (the renderer's own node count includes ones waiting to be collected).
      domNodes: await page.evaluate(() => document.getElementsByTagName('*').length),
    }
  } finally {
    await close()
  }
}

/** What the window loads at launch: index.html's scripts, preloads and styles, raw and gzipped. */
function bundle(): Metrics {
  const dist = new URL('packages/ui/dist/', REPO).pathname
  const html = readFileSync(join(dist, 'index.html'), 'utf8')
  const refs = [...html.matchAll(/(?:src|href)="\/?(assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1])
  const sum = (ext: string, gz: boolean) =>
    refs.filter((r) => r.endsWith(ext)).reduce((n, r) => {
      const bytes = readFileSync(join(dist, r))
      return n + (gz ? gzipSync(bytes, { level: 9 }).length : bytes.length)
    }, 0)
  const all = readdirSync(join(dist, 'assets')).filter((f) => f.endsWith('.js')).reduce((n, f) => n + statSync(join(dist, 'assets', f)).size, 0)
  return {
    initialJsKB: round(sum('.js', false) / 1024),
    initialJsGzipKB: round(sum('.js', true) / 1024),
    initialCssKB: round(sum('.css', false) / 1024),
    initialCssGzipKB: round(sum('.css', true) / 1024),
    allJsKB: round(all / 1024),
  }
}

// ── Main ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const scenarios: Record<string, (browser: any, kothar: Running) => Promise<Record<string, Metrics> | Metrics>> = {
  scroll: scrollScenario,
  stream: streamScenario as any,
  typing: typingScenario,
  startup: startupScenario,
  intro: introScenario,
  open: openScenario,
  idle: idleScenario,
}

// Scenarios with no window: they need no browser or core of their own, only the quiet machine and the lock.
// extensions: an extension in a process of its own (extension-process.ts): first use, idle size and CPU, per call, and
// that idle ones are stopped.
const windowless: Record<string, () => Promise<Metrics>> = {
  extensions: extensionsScenario,
}

function flatten(name: string, m: Record<string, Metrics> | Metrics, into: Metrics) {
  for (const [k, v] of Object.entries(m)) {
    // A scripted scenario's wall time is mostly the script's own pacing, not the app's; only the intro reports it.
    if (k === 'wallMs') continue
    if (typeof v === 'number') into[`${name}.${k}`] = v
    else for (const [k2, v2] of Object.entries(v as Metrics)) if (k2 !== 'wallMs') into[`${k}.${k2}`] = v2
  }
}

export async function runSuite(runs = RUNS, only = ONLY, base = BASE) {
  const perRun: Metrics[] = []
  const timed = [...Object.keys(scenarios), ...Object.keys(windowless)].filter((name) => !only.length || only.includes(name))
  const baseRoot = base ? new URL(base.endsWith('/') ? base : `${base}/`, `file://${process.cwd()}/`) : undefined
  // The bundle alone needs no browser: it's a deterministic measure CI can check on any machine.
  if (!timed.length) return { metrics: Object.fromEntries(Object.entries(bundle()).map(([k, v]) => [`bundle.${k}`, v])), runs: [], browser: 'none', throttle: 0 }
  // Alone on the machine's browser lock (scripts/ci-lock.mjs): no other perf run or headless browser work runs beside
  // the timed scenarios. Can't get it in PERF_LOCK_WAIT minutes: PERF_MACHINE_BUSY, reported as "not measured".
  const lock = await takeLock('perf')
  try {
    // With a base: stream runs only in the paired rounds, both sides alternating; its other metrics come from this
    // checkout's paired rounds, so the job takes about as long as before plus the base's rounds.
    const pairs = baseRoot && timed.includes('stream') ? await pairedRuns(baseRoot) : undefined
    const result = await timedRuns(runs, pairs ? timed.filter((t) => t !== 'stream') : timed, only, perRun)
    if (!pairs) return result
    for (const [k, v] of Object.entries(medians(pairs.head))) result.metrics[k] = v
    return { ...result, paired: { base: base, rounds: pairs.head.length, head: pairs.head, baseRuns: pairs.base } }
  } finally {
    await lock.release()
  }
}

async function oneScenario(name: string, root?: URL) {
  // A fresh main folder, core and browser for every scenario: the streaming one adds replies to the long chat, and one
  // scenario's heap, caches and renderer mustn't carry into the next.
  // Smooth scrolling off: a wheel event moves the view at once, so "scrolling stopped" is the last event, and drift
  // measured from there is the app's own movement, not the tail of the browser's scroll animation.
  const metrics: Metrics = {}
  const kothar = await startKothar(root)
  const browser = await chromium.launch({ args: ['--disable-gpu', '--disable-smooth-scrolling', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'] })
  try {
    flatten(name, await scenarios[name](browser, kothar), metrics)
  } finally {
    await browser.close()
    await kothar.close()
  }
  return metrics
}

const medians = (runs: Metrics[]) => Object.fromEntries(Object.keys(runs[0] ?? {}).map((k) => [k, round(median(runs.map((r) => r[k])), 1)]))

/** The stream scenario for the base checkout and this one, alternating (pairedOrder), PAIRED_ROUNDS each. */
async function pairedRuns(baseRoot: URL) {
  const out = { head: [] as Metrics[], base: [] as Metrics[] }
  const order = pairedOrder(PAIRED_ROUNDS)
  for (const [i, side] of order.entries()) {
    await waitForQuiet()
    const t = Date.now()
    out[side].push(await oneScenario('stream', side === 'base' ? baseRoot : undefined))
    const m = out[side].at(-1)!
    console.error(`paired ${i + 1}/${order.length} stream ${side} ${((Date.now() - t) / 1000).toFixed(0)}s: dropped ${m['stream.droppedFrames']}, while scrolling ${m['scrollWhileStreaming.droppedFrames']}`)
  }
  return out
}

async function timedRuns(runs: number, timed: string[], only: string[], perRun: Metrics[]) {
  for (let run = 0; run < runs && timed.length; run++) {
    const metrics: Metrics = {}
    for (const name of timed) {
      await waitForQuiet()
      const t = Date.now()
      if (windowless[name]) {
        flatten(name, await windowless[name](), metrics)
        console.error(`run ${run + 1}/${runs} ${name} ${((Date.now() - t) / 1000).toFixed(0)}s`)
        continue
      }
      Object.assign(metrics, await oneScenario(name))
      console.error(`run ${run + 1}/${runs} ${name} ${((Date.now() - t) / 1000).toFixed(0)}s`)
    }
    perRun.push(metrics)
  }
  const result: Metrics = medians(perRun)
  if (!only.length || only.includes('bundle')) Object.assign(result, Object.fromEntries(Object.entries(bundle()).map(([k, v]) => [`bundle.${k}`, v])))
  return { metrics: result, runs: perRun, browser: chromium.name(), throttle: THROTTLE }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = await runSuite()
  const text = JSON.stringify(out, null, 2) + '\n'
  if (OUT) writeFileSync(OUT, text)
  process.stdout.write(text)
}
