// How smooth Kothar is on a phone: what the page's main thread does in each frame while a sidebar opens, a finger
// swipes, a long chat scrolls, a reply streams, the keyboard comes up, a space opens, and the app first loads; and what
// comes over the socket. Chromium at 390 × 844 with touch, the CPU slowed 4× (--throttle), on the fake engine and
// generated chats. It prints JSON (--out writes it), and never fails on a number: it's for comparing two builds.
//
// A phone's screen draws up to 120 times a second, 8.3 ms a frame; headless Chromium draws 60. So the measure isn't the
// frame rate but the main thread's work in each frame (from a trace): over 8.3 ms misses a 120 Hz frame, over 16.7 ms
// a 60 Hz one. Layouts while something slides are the other tell: a slide by width lays the page out every frame, and
// the browser can't run it off the main thread. None of this is an iPhone; it finds work to remove, not Hz.
//
//   npm run build -w @kothar/ui && cd bench && node phone/smooth.ts --out /tmp/after.json
//   node phone/smooth.ts --root ~/kothar-base     another built checkout, with this script
//   node phone/smooth.ts --only button,stream     some parts, so they can run side by side
import { writeFileSync } from 'node:fs'
import { deflateRawSync } from 'node:zlib'
import { pathToFileURL } from 'node:url'
import { chromium, type Browser, type CDPSession, type Page } from 'playwright'
import { WebSocket } from 'ws'
import { browserLock } from '../../scripts/ci-lock.mjs'
import { REPO, startKothar, type Running } from '../perf/core.ts'
import { median, work, type Work } from './smooth-trace.ts'
import { FAKE_KEYBOARD } from './keyboard.ts'

const args = process.argv.slice(2)
const option = (name: string, fallback: string) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1]! : fallback)
const ROOT = args.includes('--root') ? pathToFileURL(`${option('root', '')}/`) : REPO
const ONLY = option('only', '').split(',').filter(Boolean)
const RUNS = Number(option('runs', '3'))
const THROTTLE = Number(option('throttle', '4'))
const SIZE = { width: 390, height: 844 }

// Thirty spaces with a full first page each, as a few weeks of use leave: what a phone is sent as it opens.
const LONG = { id: 'smoothlong', name: 'Long chat', turns: 600 }
const SPACES = [LONG, ...Array.from({ length: 30 }, (_, i) => ({ id: `smooth${i}`, name: `Project ${i + 1}: notes, builds and reviews`, turns: 40 }))]
const NEXT = SPACES[1]!

// A reply with everything a phone draws: prose with marks, a long list, a wide table, long code.
function script(): object[] {
  const out: string[] = ['Thinking it over. ']
  for (let p = 0; p < 2; p++) {
    out.push(`Paragraph ${p} says **what changed** in the chat, why \`keepPlace()\` holds the line, and what is left to do before it ships. `.repeat(4), '\n\n')
    out.push(Array.from({ length: 10 }, (_, i) => `- Point ${i} of the list, with \`code${i}\` and a few more words after it`).join('\n'), '\n\n')
    out.push('```ts\n' + Array.from({ length: 28 }, (_, i) => `const value${p}${i} = compute(${i}, { rounds: ${p}, label: 'step ${i}' }) // keep the step`).join('\n') + '\n```\n\n')
    out.push('| File | Lines | Status | Notes |\n|---|---|---|---|\n' + Array.from({ length: 10 }, (_, i) => `| src/file${i}.ts | ${i * 41} | changed | uses the new formatter |`).join('\n') + '\n\n')
  }
  const text = out.join('')
  return [...text.split(/(?<= )/).map((word) => ({ type: 'text.delta', text: word })), { type: 'text.completed', text }]
}

type Seen = { type: string; chatId?: string; bytes: number; raw: string }
type Phone = { page: Page; cdp: CDPSession; seen: Seen[]; close: () => Promise<void> }

async function phone(browser: Browser, kothar: Running, chat = LONG.id): Promise<Phone> {
  const context = await browser.newContext({ viewport: SIZE, hasTouch: true, isMobile: true, deviceScaleFactor: 3 })
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  page.on('pageerror', (e) => /ResizeObserver loop/.test(String(e)) || console.error('pageerror', String(e).slice(0, 300)))
  await page.addInitScript(FAKE_KEYBOARD)
  await page.addInitScript((chat: string) => {
    sessionStorage.setItem('kothar.intro.played', 'true')
    sessionStorage.setItem('kothar.inChat', 'true')
    localStorage.setItem('kothar.selectedChat', chat)
    // What reading the socket's biggest message costs (the snapshot).
    const parse = JSON.parse
    JSON.parse = (text: string, ...rest: []) => {
      if (typeof text !== 'string' || text.length < 200_000) return parse(text, ...rest)
      const at = performance.now()
      const value = parse(text, ...rest)
      ;((window as any).__parses ??= []).push(performance.now() - at)
      return value
    }
  }, chat)
  const cdp = await context.newCDPSession(page)
  await cdp.send('Network.enable')
  const seen: Seen[] = []
  cdp.on('Network.webSocketFrameReceived', ({ response }) => {
    const { type, chatId } = JSON.parse(response.payloadData)
    seen.push({ type, chatId, bytes: Buffer.byteLength(response.payloadData), raw: response.payloadData })
  })
  if (THROTTLE > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE })
  return { page, cdp, seen, close: () => context.close() }
}

const usable = (page: Page) => page.waitForFunction(() => !!document.querySelector('[data-composer] textarea') && !!document.querySelector('[data-feed-article]') && !document.querySelector('[data-setup-screen]'), undefined, { polling: 'raf', timeout: 60_000 })
/** Nothing moves: no animation, no sheet on its way, and the chat's height and place the same for 20 frames. */
const still = (page: Page) =>
  page.waitForFunction(
    () => {
      const w = window as any
      const list = document.querySelector('[data-transcript-scroller]')
      const now = `${list?.scrollTop} ${list?.scrollHeight} ${document.querySelectorAll('[data-swiped], [data-sheet][data-state="closed"]').length} ${document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity && a.playState === 'running').length}`
      w.__same = now === w.__last ? (w.__same ?? 0) + 1 : 0
      w.__last = now
      return w.__same > 20
    },
    undefined,
    { polling: 'raf', timeout: 60_000 },
  )

async function opened(browser: Browser, kothar: Running) {
  const p = await phone(browser, kothar)
  await p.page.goto(`${kothar.url}/#token=${kothar.token}`)
  await usable(p.page)
  await still(p.page)
  // What's fetched once the window is idle is in, so it isn't counted here (the load part times it).
  await p.page.waitForLoadState('networkidle')
  return p
}

/** What the page did while fn ran and until it was still again. */
async function traced(browser: Browser, page: Page, fn: () => Promise<unknown>, rest = true): Promise<Work> {
  await browser.startTracing(page, { categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame', '__metadata'] })
  await fn()
  if (rest) await still(page)
  return work(JSON.parse(String(await browser.stopTracing())).traceEvents)
}

type Point = [number, number]
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** A finger along these points, a move every 8 ms (a 120 Hz touch screen), not waiting for the page to take each. */
async function finger(cdp: CDPSession, points: Point[], every = 8) {
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', p?: Point) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p[0], y: p[1], id: 1 }] : [] })
  const sent = [send('touchStart', points[0])]
  for (const p of points.slice(1)) {
    await sleep(every)
    sent.push(send('touchMove', p))
  }
  await sleep(every)
  sent.push(send('touchEnd'))
  await Promise.all(sent)
}
const line = (from: Point, to: Point, n: number): Point[] => Array.from({ length: n + 1 }, (_, i) => [from[0] + ((to[0] - from[0]) * i) / n, from[1] + ((to[1] - from[1]) * i) / n])
/** A flick up or down the transcript, which then coasts. px > 0: down the page (towards older messages). */
const flick = (cdp: CDPSession, px: number, n = 8) => finger(cdp, line([195, 420 - px / 2], [195, 420 + px / 2], n))

const SPACES_BUTTON = '[data-chat-header] :is([data-back], [aria-label="Left sidebar"])'
const sheetGone = (page: Page) => page.waitForFunction(() => !document.querySelector('[data-sheet]'), undefined, { polling: 'raf' })
const tapAt = (page: Page, selector: string) => page.evaluate((s) => document.querySelector<HTMLElement>(s)!.click(), selector)

/** A height in the chat where a finger can go from side to side: not on code or a table, which scroll sideways. */
const plainRow = (page: Page) =>
  page.evaluate(() => {
    const plain = (x: number, y: number) => {
      const el = document.elementFromPoint(x, y)
      return !!el?.closest('[data-transcript-scroller]') && !el.closest('pre, table, .code-block, [data-table-scroll], [data-edge-fade], button')
    }
    for (let y = 90; y < innerHeight - 100; y += 4) if ([80, 200, 330].every((x) => [-16, 0, 16].every((by) => plain(x, y + by)))) return y
    throw new Error('no plain row to swipe on')
  })

const say = async (page: Page) => {
  await page.locator('[data-composer] textarea').fill('Tell me about the scroll')
  await page.locator('[data-composer] [data-send-or-stop="send"]').first().click()
  await page.waitForFunction(() => document.querySelector('[aria-busy="true"]'), undefined, { polling: 'raf', timeout: 30_000 })
}
const quiet = (page: Page) => page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'), undefined, { polling: 'raf', timeout: 120_000 })

/** Bytes by kind, and how much of the streamed kind was for chats the phone isn't showing. */
function socket(seen: Seen[]) {
  const total = seen.reduce((n, m) => n + m.bytes, 0)
  const other = seen.filter((m) => m.chatId && m.chatId !== LONG.id).reduce((n, m) => n + m.bytes, 0)
  return { messages: seen.length, kB: Math.round(total / 1000), otherChatsKB: Math.round(other / 1000) }
}

/** Sends to other chats, so they stream while the phone shows one. */
async function othersBusy(kothar: Running, count: number) {
  const ws = new WebSocket(`${kothar.url.replace('http', 'ws')}/?token=${kothar.token}`, { origin: kothar.url })
  await new Promise((r) => ws.once('open', r))
  for (const s of SPACES.slice(2, 2 + count)) ws.send(JSON.stringify({ type: 'chat.send', chatId: s.id, text: 'Tell me too' }))
  return () => ws.close()
}

const PARTS: Record<string, (browser: Browser, kothar: Running) => Promise<Record<string, Work | Record<string, number>>>> = {
  async button(browser, kothar) {
    const { page, close } = await opened(browser, kothar)
    const open = await traced(browser, page, () => tapAt(page, SPACES_BUTTON))
    const shut = await traced(browser, page, () => tapAt(page, `[data-sheet] [data-chat-id="${LONG.id}"] button, [data-sheet] button[data-chat-id="${LONG.id}"], [data-sheet] [data-chat-id="${LONG.id}"]`).then(() => sheetGone(page)))
    await close()
    return { 'list opens (button)': open, 'list closes (tap)': shut }
  },
  async swipe(browser, kothar) {
    const { page, cdp, close } = await opened(browser, kothar)
    const y = await plainRow(page)
    const open = await traced(browser, page, () => finger(cdp, line([80, y], [330, y + 4], 24)))
    const shut = await traced(browser, page, () => finger(cdp, line([330, y], [80, y + 4], 24)).then(() => sheetGone(page)))
    await close()
    return { 'list opens (swipe)': open, 'list closes (swipe)': shut }
  },
  async scroll(browser, kothar) {
    const { page, cdp, seen, close } = await opened(browser, kothar)
    // More rows is more work, so two builds compare only where these match.
    const rows = () => page.locator('[data-transcript-scroller] [data-part]').count()
    const before = await rows()
    seen.length = 0
    const w = await traced(browser, page, async () => {
      for (const px of [300, 420, 420]) await flick(cdp, px)
      await sleep(400)
      for (const px of [420, 420, -300, 300, -300]) await flick(cdp, px, 6)
      await sleep(600)
      for (let i = 0; i < 8; i++) await flick(cdp, 460, 6)
      await sleep(500)
    })
    const pages = { rowsBefore: before, rowsAfter: await rows(), pagesLoaded: seen.filter((m) => m.type === 'chat.history').length, messages: seen.length }
    await close()
    return { 'long chat scrolls': w, 'long chat scrolls, rows': pages }
  },
  async stream(browser, kothar) {
    const { page, seen, close } = await opened(browser, kothar)
    seen.length = 0
    const w = await traced(browser, page, () => say(page).then(() => quiet(page)))
    await close()
    return { 'reply streams': w, 'socket, one reply': socket(seen) }
  },
  async streamscroll(browser, kothar) {
    const { page, cdp, close } = await opened(browser, kothar)
    const w = await traced(browser, page, async () => {
      await say(page)
      for (let i = 0; i < 4; i++) {
        for (const px of [300, 400, -200]) await flick(cdp, px)
        await sleep(500)
      }
      await quiet(page)
    })
    await close()
    return { 'scroll while a reply streams': w }
  },
  // The open chat is still, and five others stream: whatever the page does then is for chats it isn't showing.
  async others(browser, kothar) {
    const { page, seen, close } = await opened(browser, kothar)
    seen.length = 0
    let stop = () => {}
    const at = Date.now()
    const w = await traced(browser, page, async () => {
      stop = await othersBusy(kothar, 5)
      await sleep(8000)
    }, false)
    const s = socket(seen)
    stop()
    await close()
    return { 'five other chats stream': w, 'socket, five others': { ...s, kBPerMinute: Math.round((s.kB * 60_000) / (Date.now() - at)) } }
  },
  async keyboard(browser, kothar) {
    const { page, close } = await opened(browser, kothar)
    await page.locator('[data-composer] textarea').tap()
    await still(page)
    // Safari reports the keyboard as it comes: a few steps, then its full height.
    const go = (steps: number[]) =>
      page.evaluate(async (steps) => {
        for (const px of steps) {
          ;(window as any).__keyboard(px)
          await new Promise((r) => requestAnimationFrame(r))
        }
      }, steps)
    const up = await traced(browser, page, () => go([60, 140, 210, 270, 310, 336]))
    const down = await traced(browser, page, () => go([310, 270, 210, 140, 60, 0]))
    await close()
    return { 'keyboard comes up': up, 'keyboard goes': down }
  },
  async spaces(browser, kothar) {
    const { page, close } = await opened(browser, kothar)
    await tapAt(page, SPACES_BUTTON)
    await still(page)
    const w = await traced(browser, page, () => page.locator(`[data-sheet] [data-chat-id="${NEXT.id}"]`).first().tap().then(() => sheetGone(page)))
    await close()
    return { 'a space opens from the list': w }
  },
  async load(browser, kothar) {
    const p = await phone(browser, kothar)
    let readyMs = 0
    const w = await traced(browser, p.page, async () => {
      await p.page.goto(`${kothar.url}/#token=${kothar.token}`)
      readyMs = await usable(p.page).then(() => p.page.evaluate(() => performance.now()))
    })
    const snapshot = p.seen.find((m) => m.type === 'snapshot')!
    const parse = await p.page.evaluate(() => (window as any).__parses?.[0] ?? 0)
    const kB = (n: number) => Math.round(n / 1000)
    const chats = JSON.parse(snapshot.raw).chats as { id: string; entries: unknown[] }[]
    const open = chats.find((c) => c.id === LONG.id)
    const entriesKB = kB(chats.reduce((n, c) => n + JSON.stringify(c.entries).length, 0))
    const out = { readyMs: Math.round(readyMs), snapshotKB: kB(snapshot.bytes), snapshotZipKB: kB(deflateRawSync(snapshot.raw).length), entriesKB, openChatKB: kB(JSON.stringify(open?.entries ?? []).length), parseMs: Math.round(parse), afterSnapshotKB: socket(p.seen).kB - kB(snapshot.bytes) }
    await p.close()
    return { 'first load': w, 'first load, socket': out }
  },
  // The first scroll, the moment the chat shows, while the rest of the window's code still comes in.
  async firstscroll(browser, kothar) {
    const p = await phone(browser, kothar)
    await p.page.goto(`${kothar.url}/#token=${kothar.token}`)
    await usable(p.page)
    const w = await traced(browser, p.page, async () => {
      for (const px of [300, 400, 400, -300, 400]) {
        await flick(p.cdp, px)
        await sleep(250)
      }
    })
    await p.close()
    return { 'first scroll after loading': w }
  },
}

const lock = await browserLock()
const all: Record<string, Record<string, number>[]> = {}
try {
  for (const [name, part] of Object.entries(PARTS)) {
    if (ONLY.length && !ONLY.includes(name)) continue
    for (let i = 0; i < RUNS; i++) {
      // A core of its own each time: a reply streamed in one run must not be history in the next.
      const kothar = await startKothar(ROOT, { spaces: SPACES, script })
      const browser = await chromium.launch()
      try {
        for (const [what, numbers] of Object.entries(await part(browser, kothar))) (all[what] ??= []).push(numbers)
      } catch (error) {
        console.error(`${name}: ${String(error).split('\n').slice(0, 4).join(' | ')}`)
        process.exitCode = 1
      } finally {
        await browser.close()
        await kothar.close()
      }
    }
  }
} finally {
  await lock.release()
}
const result = Object.fromEntries(Object.entries(all).map(([what, runs]) => [what, Object.fromEntries(Object.keys(runs[0]!).map((k) => [k, median(runs.map((r) => r[k]!))]))]))
const json = JSON.stringify(result, null, 1)
if (option('out', '')) writeFileSync(option('out', ''), json)
console.log(json)
process.exit()
