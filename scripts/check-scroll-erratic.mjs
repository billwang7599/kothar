// Erratic-scroll check: in a long chat (hundreds of messages), scroll the way people really do (fast flicks with
// trackpad momentum, pauses mid-way, reversals, keys, a resize, scrolling up while a reply streams) and then watch.
// It fails when:
// - the view moves by itself while the user is still and away from the bottom (drift), over IDLE_MS after the session;
// - the "Loading earlier messages" dots, or a screen with no message in it, show at any sampled frame of the session
//   once the user has paused (a pause must never show loading or blank space).
// It prints scrollTop over the idle time (min, max, total moved) for each case, so a run before and after a change can
// be compared.
//
// Playwright isn't a dependency of the repo, so this runs where it's installed (kothar-ci):
//   (cd packages/ui && npx vite build --outDir /tmp/erratic-ui)
//   NODE_PATH=~/pw/node_modules node scripts/check-scroll-erratic.mjs /tmp/erratic-ui [port]
// TURNS=<n> sets the chat's length (default 300 turns, 600 messages); CPU=<n> slows the page's CPU n times.
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { SEEDED_AT } from '../bench/seeded-at.ts'
import { browserLock } from './ci-lock.mjs'

const [distArg, portArg = '4994'] = process.argv.slice(2)
if (!distArg) {
  console.error('usage: node scripts/check-scroll-erratic.mjs <ui dist> [port]')
  process.exit(2)
}
const root = resolve(import.meta.dirname, '..')
const dist = resolve(distArg)
const port = Number(portArg)
const TURNS = Number(process.env.TURNS ?? 300)
const CPU = Number(process.env.CPU ?? 1)
const IDLE_MS = 5000
const { chromium } = createRequire(`${process.env.NODE_PATH ?? join(root, 'node_modules')}/`)('playwright')

const SENTENCE = 'The parser reads one token at a time and keeps a small stack of open blocks, closing each one as its end arrives. '
const garage = `/tmp/scroll-erratic-${port}`
rmSync(garage, { recursive: true, force: true })
const at = (i) => new Date(Date.parse(SEEDED_AT) + i * 60_000).toISOString()
// Turns of different heights, like a real chat: short answers, long ones, a table, code, a quote.
const reply = (t) => {
  const parts = [`Answer ${t}: ${SENTENCE.repeat(1 + (t % 4))}`]
  if (t % 3 === 0) parts.push('| Step | Cost |\n|---|---|\n' + [1, 2, 3].map((n) => `| step ${n} of ${t} | ${n * t} ms |`).join('\n'))
  if (t % 5 === 0) parts.push('```ts\n' + Array.from({ length: 3 + (t % 7) }, (_, n) => `const v${n} = parse(tokens[${n}]) // ${t}`).join('\n') + '\n```')
  if (t % 2 === 0) parts.push(SENTENCE.repeat(2 + (t % 3)))
  return parts.join('\n\n')
}
// Shaped like a real lead chat: most turns run tool steps, many are woken by a subagent's report instead of a message.
const history = []
let n = 0
const push = (e) => history.push({ at: at(++n), ...e })
for (let t = 0; t < TURNS; t++) {
  if (t % 3 === 2) {
    const text = `## Report ${t}\n\n- ${SENTENCE}\n- ${SENTENCE}\n\n${SENTENCE.repeat(6)}\n\n\`\`\`sh\nnpm test -- report${t}\n\`\`\``
    push({ type: 'worker.report', text, chatId: `w${t}`, name: `Subagent ${t}`, summary: [`Did part ${t}`] })
  } else {
    const q = t % 7 === 0 ? `> quoted line from turn ${t - 1}\n\nQuestion ${t}: why?` : `Question ${t}: ${'and then what? '.repeat(1 + (t % 3))}`
    push({ type: 'user.message', text: q })
  }
  push({ type: 'turn.started' })
  for (let s = 0; s < t % 12; s++) {
    const toolId = `t${t}-${s}`
    push({ type: 'tool.started', toolId, name: 'Bash', kind: 'shell', summary: `grep -n token src/part${t}.ts`, input: { command: `grep -n token src/part${t}.ts` } })
    push({ type: 'tool.completed', toolId, output: Array.from({ length: 4 + s }, (_, k) => `src/part${t}.ts:${k * 7 + 3}: token`).join('\n'), isError: false })
  }
  push({ type: 'text.completed', text: reply(t) })
  push({ type: 'turn.completed' })
}

// A reply long enough to still stream while the user scrolls around.
const words = (text) => text.split(/(?<= )/)
const say = (text) => [...words(text).map((t) => ({ type: 'text.delta', text: t })), { type: 'text.completed', text }]
const step = (i) => [
  { type: 'tool.started', toolId: `s${i}`, name: 'Bash', kind: 'shell', summary: `grep -n token src/live${i}.ts`, input: { command: `grep -n token src/live${i}.ts` } },
  { type: 'tool.completed', toolId: `s${i}`, output: `src/live${i}.ts:3: token`, isError: false },
]
const script = Array.from({ length: 40 }, (_, i) => [...say(`Part ${i}: ${SENTENCE.repeat(3)}\n\n`), ...step(i)]).flat()

const CASES = ['idle chat', 'while a reply streams', 'back from another chat', 'near the bottom while streaming']
const cases = CASES.map((name, i) => {
  const id = `e${String(i + 1).padStart(7, '0')}`
  const dir = join(garage, 'chats', id)
  mkdirSync(dir, { recursive: true })
  const chat = { id, name: `Erratic ${i + 1}`, folders: [], files: [], engine: 'fake', archived: false, createdAt: at(0), allowAll: true }
  writeFileSync(join(dir, 'chat.json'), JSON.stringify(chat))
  // LOG=<path>: a real chat's log in place of the made-up one (it's copied into the temporary folder, removed after).
  if (process.env.LOG) copyFileSync(process.env.LOG, join(dir, 'log.jsonl'))
  else writeFileSync(join(dir, 'log.jsonl'), history.map((l) => JSON.stringify(l)).join('\n') + '\n')
  return { name, title: chat.name }
})

const env = { ...process.env, KOTHAR_TOKEN: 'su', KOTHAR_PORT: String(port), KOTHAR_ENGINE: 'fake', KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work') }
const { createFakeAdapter } = await import(pathToFileURL(join(root, 'packages/core/src/adapters/fake.ts')).href)
const { startCore } = await import(pathToFileURL(join(root, 'packages/core/src/main.ts')).href)
const kothar = await startCore({ env, uiDir: dist, adapters: [createFakeAdapter(script, 40)], startProfile: 'allow-all' })

const LIST = 'main [data-transcript-scroller]'

/** Watches every frame from inside the page: whether the dots or an empty screen show, and while the user is still. */
const watcher = () => {
  const l = document.querySelector('main [data-transcript-scroller]')
  const w = (window.__watch = { input: performance.now(), bad: [], frames: 0 })
  for (const type of ['wheel', 'keydown', 'pointerdown']) l.addEventListener(type, (e) => ((w.input = performance.now()), (w.last = e.key ?? type)), { capture: true })
  const tick = () => {
    w.frames++
    const box = l.getBoundingClientRect()
    const still = performance.now() - w.input
    // The dots as the user sees them: in view and not still faded out (a short wait shows nothing, styles.css).
    const seen = (el) => el && Number(getComputedStyle(el).opacity) > 0.05 && el.getBoundingClientRect()
    const anyDots = seen(l.querySelector('[data-loading-older]'))
    if (anyDots && anyDots.bottom > box.top && anyDots.top < box.bottom) w.dotsMoving = (w.dotsMoving ?? 0) + 1
    // A pause: the user hasn't touched anything for a while and a wheel's momentum has ended.
    if (still > 250) {
      const dots = seen(l.querySelector('[data-loading-older]'))
      const dotsShow = dots && dots.bottom > box.top && dots.top < box.bottom
      const rows = [...l.querySelectorAll('[data-item-kind]')].filter((el) => {
        const r = el.getBoundingClientRect()
        return r.bottom > box.top + 8 && r.top < box.bottom - 8
      })
      // Blank: no message in view, or rows covering less than a third of it.
      const covered = rows.reduce((px, el) => {
        const r = el.getBoundingClientRect()
        return px + Math.max(0, Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top))
      }, 0)
      if (dotsShow || covered < box.height / 3) w.bad.push({ last: w.last, t: Math.round(still), top: Math.round(l.scrollTop), dots: !!dotsShow, covered: Math.round(covered) })
    }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

/** A trackpad flick: a burst of steps that slows down, like momentum after the fingers lift. */
const flick = async (page, dir, start = 120) => {
  for (let d = start; d >= 2; d = Math.floor(d * 0.9)) {
    await page.mouse.wheel(0, dir * d)
    await page.waitForTimeout(16)
  }
}
const pause = (page, ms) => page.waitForTimeout(ms)

/** The erratic session: flicks, pauses at odd moments, reversals, keys and a resize. Ends somewhere mid-chat. */
const session = async (page) => {
  for (let i = 0; i < 4; i++) {
    await flick(page, -1, 200)
    await pause(page, 120 + i * 200)
  }
  await flick(page, 1, 90)
  await pause(page, 700)
  await flick(page, -1, 250)
  await flick(page, 1, 60)
  await pause(page, 900)
  await page.keyboard.press('PageUp')
  await page.keyboard.press('PageUp')
  await pause(page, 600)
  await page.keyboard.press('PageDown')
  await pause(page, 400)
  await page.setViewportSize({ width: 900, height: 700 })
  await pause(page, 500)
  await page.setViewportSize({ width: 1100, height: 800 })
  for (let i = 0; i < 6; i++) {
    await flick(page, i % 2 ? 1 : -1, 160 - i * 15)
    await pause(page, 80 + (i % 3) * 400)
  }
  // Far back, down again (what's far above is let go of), then back up through it, with pauses on the way.
  for (let i = 0; i < 25; i++) {
    await flick(page, -1, 400)
    if (i % 5 === 4) await pause(page, 600)
  }
  for (let i = 0; i < 15; i++) await flick(page, 1, 400)
  await pause(page, 500)
  for (let i = 0; i < 20; i++) {
    await flick(page, -1, 400)
    if (i % 4 === 3) await pause(page, 400 + i * 30)
  }
  await page.keyboard.press('Home')
  await pause(page, 900)
  await flick(page, 1, 300)
  await pause(page, 1200)
  await flick(page, 1, 40)
}

/** Small erratic moves within the last few screens while the reply streams: up, pauses, a little down, up again. */
const nearBottom = async (page) => {
  for (let i = 0; i < 8; i++) {
    await flick(page, i % 3 === 2 ? 1 : -1, 60 + (i % 4) * 25)
    await pause(page, 150 + (i % 3) * 350)
  }
  await flick(page, -1, 80)
}

const failures = []
// Shared browser lock on kothar-ci: waits while a timed perf run has the machine (scripts/ci-lock.mjs).
await browserLock()
const browser = await chromium.launch()
try {
  for (const { name, title } of cases.filter((c) => c.name.includes(process.env.ONLY ?? ''))) {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 } })
    if (CPU > 1) await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: CPU })
    // PROBE=1: how long each page of older messages takes to come back, and how big it is.
    const pages = []
    if (process.env.PROBE)
      page.on('websocket', (ws) => {
        const asked = new Map()
        ws.on('framesent', ({ payload }) => {
          if (typeof payload !== 'string' || !payload.includes('"chat.history"')) return
          const m = JSON.parse(payload)
          asked.set(m.after !== undefined ? `a${m.after}` : `b${m.before}`, performance.now())
        })
        ws.on('framereceived', ({ payload }) => {
          if (typeof payload !== 'string' || !payload.startsWith('{"type":"chat.history"')) return
          const m = JSON.parse(payload)
          const key = m.after !== undefined ? `a${m.after}` : `b${m.before}`
          const sent = asked.get(key)
          asked.delete(key)
          pages.push({ ms: sent ? Math.round(performance.now() - sent) : -1, entries: m.entries.length, kb: Math.round(payload.length / 1024) })
        })
      })
    await page.addInitScript(() => (sessionStorage.setItem('kothar.intro.played', 'true'), sessionStorage.setItem('kothar.inChat', 'true')))
    await page.goto(`http://127.0.0.1:${port}/#token=su`)
    await page.getByText(title, { exact: true }).first().click()
    const box = page.locator('main textarea').last()
    await box.waitFor({ timeout: 20000 })
    const list = page.locator(LIST)
    await page.waitForFunction(() => document.querySelectorAll('main [data-item-kind]').length > 3, null, { timeout: 30000 })
    if (name !== 'idle chat') {
      await box.fill('Tell me more')
      await box.press('Enter')
      await page.waitForFunction(() => document.querySelector('main')?.textContent?.includes('Part 2:'), null, { timeout: 30000 })
    }
    if (name === 'back from another chat' || name === 'near the bottom while streaming') {
      // Away while the reply streams (the chat in the background is cut to its last page), then back to it.
      await page.getByText(cases[0].title, { exact: true }).first().click()
      await page.waitForFunction(() => document.querySelector('main')?.querySelectorAll('[data-item-kind]').length > 3, null, { timeout: 30000 })
      await pause(page, 3000)
      await page.getByText(title, { exact: true }).first().click()
      await page.waitForFunction(() => document.querySelector('main')?.textContent?.includes('Part 9:'), null, { timeout: 30000 })
    }
    const lb = await list.boundingBox()
    await page.mouse.move(lb.x + lb.width / 2, lb.y + lb.height / 2)
    await list.evaluate((l) => {
      if (l.tabIndex < 0) l.tabIndex = -1
      l.focus({ preventScroll: true })
    })
    await page.evaluate(watcher)
    // Every move Kothar makes itself, with where it came from, to find what moves the view.
    await list.evaluate((l) => {
      const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')
      window.__sets = []
      Object.defineProperty(l, 'scrollTop', {
        configurable: true,
        get: () => desc.get.call(l),
        set: (v) => {
          const was = desc.get.call(l)
          desc.set.call(l, v)
          const now = desc.get.call(l)
          if (Math.abs(now - was) >= 1 && window.__logSets) window.__sets.push({ was: Math.round(was), now: Math.round(now), stack: new Error().stack.split('\n').slice(2, 5).join(' | ') })
        },
      })
    })
    if (name === 'near the bottom while streaming') await nearBottom(page)
    else await session(page)
    await page.evaluate(() => (window.__logSets = true))
    // The user stops, away from the bottom, and reads: nothing may move for IDLE_MS.
    await pause(page, 300)
    const idle = await list.evaluate(
      (l, ms) =>
        new Promise((done) => {
          const samples = []
          const start = performance.now()
          // What the user reads: a row in view, where it sits on screen. Text moving under a still scrollTop is drift too.
          const box = l.getBoundingClientRect()
          const row = [...l.querySelectorAll('[data-item-kind]')].find((el) => el.getBoundingClientRect().top >= box.top)
          const onScreen = []
          const tick = () => {
            samples.push(l.scrollTop)
            if (row?.isConnected) onScreen.push(row.getBoundingClientRect().top - box.top)
            if (performance.now() - start < ms) requestAnimationFrame(tick)
            else done({ samples, onScreen, kept: !!row?.isConnected, gap: l.scrollHeight - l.scrollTop - l.clientHeight })
          }
          requestAnimationFrame(tick)
        }),
      IDLE_MS,
    )
    const { bad, frames, dotsMoving = 0 } = await page.evaluate(() => window.__watch)
    const s = idle.samples
    const moved = s.slice(1).reduce((px, top, i) => px + Math.abs(top - s[i]), 0)
    const range = Math.max(...s) - Math.min(...s)
    const o = idle.onScreen
    const rowRange = o.length ? Math.max(...o) - Math.min(...o) : 0
    const dots = bad.filter((b) => b.dots).length
    const blank = bad.filter((b) => !b.dots).length
    console.log(
      `${name.padEnd(22)} idle ${IDLE_MS / 1000}s: scrollTop ${Math.round(s[0])} → ${Math.round(s.at(-1))}, range ${Math.round(range)}px, moved ${Math.round(moved)}px` +
        ` (${Math.round(idle.gap)}px above the bottom), a row on screen moved ${Math.round(rowRange)}px${idle.kept ? '' : ' (row let go of)'}; paused frames with dots ${dots}, blank ${blank} of ${frames}; dots in view while moving ${dotsMoving}`,
    )
    const sets = await page.evaluate(() => window.__sets)
    if (sets.length) console.log(`  Kothar moved the view ${sets.length} times while idle: ${JSON.stringify(sets.slice(0, 4))}`)
    if (bad.length) console.log(`  first bad frames: ${JSON.stringify(bad.slice(0, 5))}`)
    if (pages.length) console.log(`  pages: ${pages.length}, ms ${pages.map((p) => p.ms).join(' ')}; entries ${pages.map((p) => p.entries).join(' ')}; kB ${pages.map((p) => p.kb).join(' ')}`)
    if (idle.gap > 100 && range > 1) failures.push(`${name}: the view drifted ${Math.round(range)}px while the user was still`)
    if (idle.gap > 100 && rowRange > 1) failures.push(`${name}: what the user reads moved ${Math.round(rowRange)}px on screen while they were still`)
    if (idle.gap > 100 && !idle.kept) failures.push(`${name}: the row the user was reading was let go of while they were still`)
    if (dots) failures.push(`${name}: loading dots showed on ${dots} paused frames`)
    if (blank) failures.push(`${name}: a blank screen showed on ${blank} paused frames`)
    await page.close()
  }
} finally {
  await browser.close()
  await kothar.close?.()
  rmSync(garage, { recursive: true, force: true })
}
if (failures.length) {
  console.error(`\n${failures.length} problem(s):\n- ${failures.join('\n- ')}`)
  process.exit(1)
}
console.log('\nErratic scrolling: no drift, no loading or blank screen on a pause.')
process.exit(0)
