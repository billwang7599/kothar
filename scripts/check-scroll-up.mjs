// Scroll-up check: while a reply streams (thinking, text, tool calls, a table, code), scrolling up must keep what the
// user is reading where it is on screen. Nothing may pull the view back down or nudge it until they go back down.
//
// Runs the core with the fake engine and chats with some history, sends a message, and partway through the reply
// scrolls up each way a person can: a mouse wheel, a trackpad flick (many small steps, slowing down), PageUp, Home, and
// the scrollbar's thumb pressed and dragged with the mouse. It does this the moment the new message shows (while the
// view may still be gliding to it), while it's held near the top, and after the user has gone down to follow the
// bottom; and once with the thumb grabbed before Enter and dragged as the message shows, a drag with no press of its
// own. Then it watches a line of text near the top of the view while the reply keeps streaming, and fails if that line
// moved on screen by more than a pixel or two.
//
// Where the view was before the user's first step is the last place a scroll event or Kothar's own move left it, not
// where it is when the step's event runs: Chromium has often scrolled by then, so a small step read as no step at all.
// A scroll with no press, wheel or key isn't one of the ways: in a browser that only comes from a wheel turned before
// Enter that the browser applies late (Safari does), and that send must still land on its message (chat-room.test.tsx).
// THROTTLE=<n> slows the page's CPU n times, for a loaded machine.
//
// Playwright isn't a dependency of the repo, so this runs where it's installed (kothar-ci):
//   (cd packages/ui && npx vite build --outDir /tmp/scroll-ui)
//   NODE_PATH=~/pw/node_modules node scripts/check-scroll-up.mjs /tmp/scroll-ui [port]
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { SEEDED_AT } from '../bench/seeded-at.ts'
import { browserLock } from './ci-lock.mjs'

const [distArg, portArg = '4993'] = process.argv.slice(2)
if (!distArg) {
  console.error('usage: node scripts/check-scroll-up.mjs <ui dist> [port]')
  process.exit(2)
}
const root = resolve(import.meta.dirname, '..')
const dist = resolve(distArg)
const port = Number(portArg)
const { chromium } = createRequire(`${process.env.NODE_PATH ?? join(root, 'node_modules')}/`)('playwright')

const SENTENCE = 'The parser reads one token at a time and keeps a small stack of open blocks, closing each one as its end arrives. '
const garage = `/tmp/scroll-up-${port}`
rmSync(garage, { recursive: true, force: true })
const at = (i) => new Date(Date.parse(SEEDED_AT) + i * 60_000).toISOString()
const history = []
for (let t = 0; t < 12; t++) {
  history.push({ at: at(t * 4 + 1), type: 'user.message', text: `Earlier question ${t}` })
  history.push({ at: at(t * 4 + 2), type: 'turn.started' })
  history.push({ at: at(t * 4 + 3), type: 'text.completed', text: [1, 2, 3].map(() => SENTENCE.repeat(4)).join('\n\n') })
  history.push({ at: at(t * 4 + 4), type: 'turn.completed' })
}

// A long reply like a real one: thinking, then text in parts, each part with a tool call, a table and some code.
const words = (text) => text.split(/(?<= )/)
const thinking = (text) => words(text).map((t) => ({ type: 'thinking.delta', text: t }))
const say = (text) => [...words(text).map((t) => ({ type: 'text.delta', text: t })), { type: 'text.completed', text }]
const tool = (i) => [
  { type: 'tool.started', toolId: `t${i}`, name: 'Bash', kind: 'shell', summary: `grep -n token src/part${i}.ts`, input: { command: `grep -n token src/part${i}.ts` } },
  { type: 'tool.completed', toolId: `t${i}`, output: Array.from({ length: 6 }, (_, n) => `src/part${i}.ts:${n * 7 + 3}: token`).join('\n'), isError: false },
]
const part = (i) =>
  `Part ${i}: ${SENTENCE.repeat(3)}\n\n| Step | What it does | Cost |\n|---|---|---|\n` +
  [1, 2, 3].map((n) => `| ${n} | reads token ${n} of part ${i} and closes ${'its block '.repeat(n)}| ${n * i} ms |`).join('\n') +
  `\n\n\`\`\`ts\nfunction part${i}(tokens: Token[]) {\n  return tokens.map((t) => t.kind)\n}\n\`\`\`\n\n${SENTENCE.repeat(2)}`
const script = [
  ...thinking(SENTENCE.repeat(10)),
  ...Array.from({ length: 16 }, (_, i) => [...(i % 3 === 1 ? thinking(SENTENCE) : []), ...say(part(i + 1)), ...tool(i + 1)]).flat(),
]

// Each case gets its own space, so each starts idle with the same history.
const WAYS = ['wheel', 'trackpad flick', 'small wheel step', 'pageup', 'home', 'scrollbar drag']
const PHASES = ['sending, held', 'thinking, held', 'writing, held', 'writing, following']
/** The thumb grabbed before Enter: only as the message shows. */
const HELD_DRAG = 'scrollbar grabbed before Enter'
let spaces = 0
const cases = [...WAYS.flatMap((way) => PHASES.map((phase) => ({ way, phase }))), { way: HELD_DRAG, phase: 'sending, held' }].map(
  ({ way, phase }) => {
    const id = `a${String(++spaces).padStart(7, '0')}`
    const dir = join(garage, 'chats', id)
    mkdirSync(dir, { recursive: true })
    const chat = { id, name: `Scrolling ${spaces}`, folders: [], files: [], engine: 'fake', archived: false, createdAt: at(0), allowAll: true }
    writeFileSync(join(dir, 'chat.json'), JSON.stringify(chat))
    writeFileSync(join(dir, 'log.jsonl'), history.map((l) => JSON.stringify(l)).join('\n') + '\n')
    return { way, phase, name: chat.name }
  },
)

const env = { ...process.env, KOTHAR_TOKEN: 'su', KOTHAR_PORT: String(port), KOTHAR_ENGINE: 'fake', KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work') }
const { createFakeAdapter } = await import(pathToFileURL(join(root, 'packages/core/src/adapters/fake.ts')).href)
const { startCore } = await import(pathToFileURL(join(root, 'packages/core/src/main.ts')).href)
const kothar = await startCore({ env, uiDir: dist, adapters: [createFakeAdapter(script, 12)], startProfile: 'allow-all' })

const LIST = 'main .overflow-y-auto'
const ways = {
  wheel: async (page) => {
    for (let i = 0; i < 3; i++) {
      await page.mouse.wheel(0, -100)
      await page.waitForTimeout(40)
    }
  },
  // A flick on a trackpad: many small steps, slowing down, while output keeps arriving between them.
  'trackpad flick': async (page) => {
    for (let d = 40; d >= 1; d = Math.floor(d * 0.8)) {
      await page.mouse.wheel(0, -d)
      await page.waitForTimeout(16)
    }
  },
  'small wheel step': async (page) => page.mouse.wheel(0, -8),
  pageup: async (page) => page.keyboard.press('PageUp'),
  home: async (page) => page.keyboard.press('Home'),
  // The scrollbar's thumb pressed with the mouse and dragged up.
  'scrollbar drag': async (page) => {
    const at = await thumb(page)
    await page.mouse.move(at.x, at.y)
    await page.mouse.down()
    await dragUp(page, at)
  },
  // Grabbed before Enter (grab below); the drag has no press of its own.
  [HELD_DRAG]: async (page, grabbed) => dragUp(page, grabbed),
}

/** The middle of the transcript's scrollbar thumb, on the page; fails the run if the browser drew no scrollbar. */
async function thumb(page) {
  const at = await page.$eval(LIST, (l) => {
    const r = l.getBoundingClientRect()
    // Its gutter is kept on both edges (scrollbar-gutter: stable both-edges): the bar is the right one.
    const bar = (l.offsetWidth - l.clientWidth) / 2
    const h = l.clientHeight
    const length = Math.max(20, (h * h) / l.scrollHeight)
    return { bar, x: r.right - bar / 2, y: r.top + (l.scrollTop / (l.scrollHeight - h)) * (h - length) + length / 2 }
  })
  if (at.bar < 4) throw new Error(`no scrollbar to drag (${at.bar}px): the browser hides it`)
  return at
}
async function dragUp(page, from) {
  for (let i = 1; i <= 8; i++) await page.mouse.move(from.x, from.y - 12 * i)
  await page.mouse.up()
}

const failures = []
// Shared browser lock on kothar-ci: waits while a timed perf run has the machine (scripts/ci-lock.mjs).
await browserLock()
// Headless Chromium hides scrollbars unless told not to; this check drags one.
const browser = await chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] })
try {
  // ONLY=<text> runs just the cases whose name has it (or any of several, split by |).
  for (const { way, phase, name } of cases.filter((c) => (process.env.ONLY ?? '').split('|').some((only) => `${c.way}, ${c.phase}`.includes(only)))) {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 } })
    await page.addInitScript(() => {
      // The intro plays once per launch; this page counts as already past it.
      sessionStorage.setItem('kothar.intro.played', 'true')
      sessionStorage.setItem('kothar.inChat', 'true')
      // The last place the transcript's view was left, by a scroll event or by Kothar setting it, and that place at the
      // user's first step once armed: their step's own event can come after the browser has already moved the view.
      const isList = (el) => !!el?.hasAttribute?.('data-transcript-scroller')
      const top = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')
      Object.defineProperty(Element.prototype, 'scrollTop', {
        configurable: true,
        get() {
          return top.get.call(this)
        },
        set(v) {
          top.set.call(this, v)
          if (isList(this)) window.__last = top.get.call(this)
        },
      })
      addEventListener(
        'scroll',
        (e) => {
          if (!isList(e.target)) return
          // A thumb grabbed before Enter: the page sees no event for the drag, only its scroll, the first not Kothar's.
          if (window.__grabbed && window.__armed && window.__before === undefined && Math.abs(e.target.scrollTop - window.__last) > 1)
            window.__before = window.__last
          window.__last = e.target.scrollTop
        },
        { capture: true, passive: true },
      )
      const first = () => window.__armed && window.__before === undefined && (window.__before = window.__last)
      for (const type of ['wheel', 'keydown', 'pointerdown']) addEventListener(type, first, { capture: true, passive: true })
      addEventListener('pointermove', (e) => e.buttons && first(), { capture: true, passive: true })
    })
    if (process.env.THROTTLE) await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.THROTTLE) })
    await page.goto(`http://127.0.0.1:${port}/#token=su`)
    await page.getByText(name, { exact: true }).first().click()
    const box = page.locator('main textarea').last()
    await box.waitFor({ timeout: 20000 })
    await box.fill(`Walk me through the parser (${way}, ${phase})`)
    const list = page.locator(LIST)
    const sending = phase === 'sending, held'
    const sent = '[data-part="tail"][data-item-kind="user"]'
    const users = await list.evaluate((l, sel) => l.querySelectorAll(sel).length, sent)
    let grabbed
    if (sending) {
      // Read a few screens up, so the send jumps then glides to its message.
      await list.evaluate((l) => (l.scrollTop = Math.max(0, l.scrollHeight - l.clientHeight * 3)))
      const lb = await list.boundingBox()
      await page.mouse.move(lb.x + lb.width / 2, lb.y + lb.height / 2)
      if (way === HELD_DRAG) {
        grabbed = await thumb(page)
        await page.mouse.move(grabbed.x, grabbed.y)
        await page.mouse.down()
      }
    }
    await box.press('Enter')
    const shows = (text) => page.waitForFunction((t) => document.querySelector('main')?.textContent?.includes(t), text, { timeout: 30000 })
    if (sending)
      await page.waitForFunction(([sel, n]) => document.querySelectorAll(`main .overflow-y-auto ${sel}`).length > n, [sent, users], { polling: 'raf', timeout: 30000 })
    else {
      await shows('Thinking')
      const lb = await list.boundingBox()
      await page.mouse.move(lb.x + lb.width / 2, lb.y + lb.height / 2)
    }
    if (phase === 'writing, held' || phase === 'writing, following') await shows('Part 4:')
    if (phase === 'writing, following') {
      // Down to the bottom, where the view follows the reply, and a moment there.
      for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 2000)
      await page.waitForTimeout(400)
      const gap = await list.evaluate((l) => l.scrollHeight - l.scrollTop - l.clientHeight)
      if (gap > 40) failures.push(`${way}, ${phase}: didn't follow the bottom before scrolling up (${Math.round(gap)}px above it)`)
    }
    // Keys go to the transcript, as after clicking in it. Then the user's first step is watched for.
    await list.evaluate((l) => {
      if (l.tabIndex < 0) l.tabIndex = -1
      l.focus({ preventScroll: true })
      window.__before = undefined
      window.__armed = true
    })
    if (grabbed) await page.evaluate(() => (window.__grabbed = true))
    await ways[way](page, grabbed)
    // A single wheel step's event can still be on its way when Playwright returns.
    const seen = await page
      .waitForFunction(() => window.__before !== undefined, null, { polling: 'raf', timeout: 5000 })
      .then(() => true, () => false)
    if (!seen) {
      failures.push(`${way}, ${phase}: the page never saw the user's step`)
      await page.close()
      continue
    }
    const before = await page.evaluate(() => window.__before)
    // Let a smooth scroll finish, then watch the line of text near the top of the view as the reply keeps streaming.
    await page.waitForTimeout(450)
    const watched = await list.evaluate(
      (l) =>
        new Promise((done) => {
          const box = l.getBoundingClientRect()
          const blocks = [...l.querySelectorAll('p, li, tr, pre, h1, h2, h3, [data-item-kind]')]
          const line = blocks.reverse().find((el) => {
            const r = el.getBoundingClientRect()
            return r.height > 0 && r.top >= box.top + 40 && r.top < box.top + box.height / 2
          })
          const startText = l.textContent.length
          const start = performance.now()
          const samples = []
          const tick = () => {
            samples.push({ y: line ? line.getBoundingClientRect().top : 0, top: l.scrollTop })
            const streamed = l.textContent.length - startText
            const t = performance.now() - start
            if (t < 2500 || (streamed < 1200 && t < 12000)) requestAnimationFrame(tick)
            else done({ samples, streamed, found: !!line, top: l.scrollTop })
          }
          requestAnimationFrame(tick)
        }),
    )
    const { samples } = watched
    const moved = Math.max(...samples.map((s) => Math.abs(s.y - samples[0].y)))
    const up = before - samples[0].top
    const shift = Math.round(samples.at(-1).y - samples[0].y)
    console.log(`${way.padEnd(16)} ${phase.padEnd(19)} up ${String(Math.round(up)).padStart(5)}px, then the text moved ${Math.round(moved)}px (${shift >= 0 ? '+' : ''}${shift}) while ${watched.streamed} characters streamed`)
    const label = `${way}, ${phase}`
    if (up < 4) failures.push(`${label}: the view didn't stay up (${Math.round(up)}px)`)
    else if (!watched.found) failures.push(`${label}: no text to watch near the top of the view`)
    else if (moved > 2) failures.push(`${label}: what the user was reading moved ${Math.round(moved)}px by itself`)
    if (watched.streamed <= 0) failures.push(`${label}: nothing streamed while watching`)
    await page.close()
  }
} finally {
  await browser.close()
  await kothar.close?.()
}
if (failures.length) {
  console.error(`\n${failures.length} problem(s):\n- ${failures.join('\n- ')}`)
  process.exit(1)
}
console.log('\nScrolling up stays put while a reply streams.')
process.exit(0)
