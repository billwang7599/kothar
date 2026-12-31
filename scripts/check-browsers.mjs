// Cross-browser check: Kothar's window in Chromium, WebKit (Safari's engine) and Firefox's engine.
//
// Runs the core with the fake engine (no real engine or model is ever called) and a throwaway main folder: a space
// with code blocks, a plan waiting for approval and a subagent's report, and a second, empty main folder for first-run
// setup. Then, in each browser:
//
// - the smoke set (the default): a short list of things that have broken in one engine and not another, each an
//   assertion. It fails on any of them, and on any uncaught error in the page.
// - with --walk <shots dir>: the main surfaces at 1440, 1000 and 700 px, light and dark, one screenshot each, named
//   <surface>-<width>-<scheme>-<browser>.png, so the three browsers can be laid side by side. It still fails on page
//   errors, but not on looks: those are for a person to compare.
//
// Playwright comes from bench/'s install (as the perf suite's does), or NODE_PATH (a node_modules with playwright):
//   npm ci && npm ci --prefix bench && npx --prefix bench playwright install --with-deps webkit firefox
//   npm run build -w @kothar/ui
//   node scripts/check-browsers.mjs [ui dist, default packages/ui/dist] [--browsers webkit,firefox]
//     [--walk <shots dir>] [--surfaces plan,actions]  (the walk's surfaces to shoot; all by default)
// CI runs the smoke set in WebKit and Firefox (ci.yml, browsers); Chromium is covered by the perf suite.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { SEEDED_AT } from '../bench/seeded-at.ts'
import { browserLock } from './ci-lock.mjs'

const args = process.argv.slice(2)
const option = (name) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args.splice(i, 2)[1] : undefined
}
const walkDir = option('walk')
const surfaces = option('surfaces')?.split(',')
const only = option('browsers')
const root = resolve(import.meta.dirname, '..')
const dist = resolve(args[0] ?? join(root, 'packages/ui/dist'))
if (!existsSync(join(dist, 'index.html'))) {
  console.error(`No built window in ${dist}: run npm run build -w @kothar/ui, or pass the folder.`)
  process.exit(2)
}
const playwright = createRequire(`${process.env.NODE_PATH ?? join(root, 'bench/node_modules')}/`)('playwright')
const BROWSERS = (only ?? 'chromium,webkit,firefox').split(',').filter(Boolean)
if (walkDir) mkdirSync(walkDir, { recursive: true })

// ---------------------------------------------------------------------------------------------------------------------
// Main folders

const SPACE = 'xb000001'
const SUBAGENT = 'xb000002'
const PLAN_AT = '2026-12-01T00:10:00.000Z'
const at = (i) => new Date(Date.parse(SEEDED_AT) + i * 60_000).toISOString()
const CODE = {
  ts: 'export function total(items: { price: number; qty: number }[]): number {\n  // Sum of every line\n  return items.reduce((sum, item) => sum + item.price * item.qty, 0)\n}',
  py: 'def total(items):\n    """Sum of every line."""\n    return sum(i["price"] * i["qty"] for i in items)\n',
  sh: 'npm ci && npm test -- --run "packages/ui" | tee /tmp/out.txt',
}
const REPLY =
  'Here is the change, in three languages so the highlighting shows.\n\n' +
  '```ts\n' + CODE.ts + '\n```\n\n```python\n' + CODE.py + '```\n\n```sh\n' + CODE.sh + '\n```\n\n' +
  '| Browser | Engine |\n|---|---|\n| Safari | WebKit |\n| Firefox | Gecko |\n\n' +
  '- **Bold** and `inline code` and a [link](https://kothar.sh).\n- A second point.\n'

function writeChat(garage, id, meta, log) {
  const dir = join(garage, 'chats', id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'chat.json'), JSON.stringify({ id, folders: [], files: [], engine: 'fake', archived: false, createdAt: at(0), ...meta }))
  writeFileSync(join(dir, 'log.jsonl'), log.map((l) => JSON.stringify(l) + '\n').join(''))
  return dir
}

function seedWorkspace(garage) {
  const filler = []
  for (let t = 0; t < 12; t++) {
    filler.push({ at: at(1 + t * 3), type: 'user.message', text: `Question ${t}: how does the window keep its place while a reply streams in?` })
    filler.push({ at: at(2 + t * 3), type: 'turn.started' })
    filler.push({ at: at(2 + t * 3), type: 'text.completed', text: t % 3 === 0 ? REPLY : `Answer ${t}. ${'It keeps the line under your eye where it was, and only follows the end while you are at the bottom. '.repeat(3)}` })
    filler.push({ at: at(3 + t * 3), type: 'turn.completed' })
  }
  const dir = writeChat(garage, SPACE, { name: 'Cross-browser', order: 0 }, [
    ...filler,
    { at: at(50), type: 'worker.report', chatId: SUBAGENT, name: 'Check WebKit', text: 'Done. The composer grows, the code is highlighted.\n\n- First finding\n- Second finding', summary: ['Ran the smoke set'] },
    { at: at(51), type: 'user.message', text: 'Plan the fix first, please.' },
    { at: at(52), type: 'turn.started' },
    { at: at(53), type: 'extension.note', text: 'Plan: Fix the composer in Firefox', extension: 'plan', view: { id: 'plan-card', key: PLAN_AT } },
    { at: at(54), type: 'text.completed', text: 'I handed in a plan.' },
    { at: at(55), type: 'turn.completed' },
  ])
  // The Plan extension's chat storage is the chat's own folder.
  writeFileSync(
    join(dir, 'plan.json'),
    JSON.stringify({
      goal: 'Fix the composer in Firefox',
      files: ['packages/ui/src/chat/composer.tsx'],
      steps: [{ text: 'Reproduce in Firefox', status: 'todo' }, { text: 'Add a fallback', status: 'todo' }, { text: 'Test in all three', status: 'todo' }],
      risks: ['Chromium changes too'],
      tests: 'A Playwright check in WebKit and Firefox.',
      status: 'proposed',
      createdAt: PLAN_AT,
    }),
  )
  writeChat(garage, SUBAGENT, { name: 'Check Firefox', parentId: SPACE }, [
    { at: at(56), type: 'user.message', text: 'Check Firefox' },
    { at: at(56), type: 'turn.started' },
  ])
  for (let i = 0; i < 3; i++) writeChat(garage, `xb00001${i}`, { name: ['Onboarding', 'Release notes', 'Website'][i], order: i + 1 }, [])
}

// The fake engine streams a reply with code, one word every 12 ms (about 3 s), for every message sent.
const streamed = () => {
  const text = 'Streaming a reply. ' + 'Each word arrives on its own, as from a real engine. '.repeat(30) + '\n\n```ts\n' + CODE.ts + '\n```\n\nDone.'
  return [...text.split(/(?<= )/).map((word) => ({ type: 'text.delta', text: word })), { type: 'text.completed', text }]
}

// For replyRowsFit: replies longer than the window, one unseen (so Home lists it), one stopped, and a space that will
// wait for its subagents.
const LONG = 'xb000020'
const STOPPED = 'xb000021'
const WAITING = 'xb000022'
const LINES = Array.from({ length: 60 }, (_, i) => `- Line ${i + 1}`).join('\n')
function seedReplies(garage) {
  const turn = (end) => [
    { at: at(1), type: 'user.message', text: 'List every line.' },
    { at: at(2), type: 'turn.started' },
    { at: at(3), type: 'text.completed', text: LINES },
    { at: at(4), type: 'turn.completed', ...end },
  ]
  // Not first: Home's message box is on the first one, whose answer has no box of its own.
  writeChat(garage, LONG, { name: 'Long answer', order: 3, doneAt: at(4) }, turn())
  writeChat(garage, STOPPED, { name: 'Stopped', order: 1 }, turn({ error: 'Interrupted' }))
  writeChat(garage, WAITING, { name: 'Waiting', order: 2 }, [])
}
// The first turn starts two subagents and ends; theirs go on for minutes, longer than the check.
function subagentScript() {
  let turns = 0
  const spawn = (n) => ({ type: 'kothar', toolId: `sub${n}`, tool: 'spawn_subagent', input: { name: `Part ${n}`, task: `Do part ${n}.` } })
  return () => (turns++ ? Array.from({ length: 30_000 }, () => ({ type: 'text.delta', text: 'on ' })) : [spawn(1), spawn(2), { type: 'text.completed', text: LINES }])
}

// GitHub's release lookups (60 an hour without a token, shared by everything on the machine) are answered here, so the
// Marketplace's cards draw the same on every run instead of a rate-limit notice; the catalog itself still comes from
// GitHub. The answer has no files, so nothing can be installed (the install confirm isn't walked).
const realFetch = globalThis.fetch
globalThis.fetch = (url, init) =>
  /^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/releases\/latest$/.test(String(url))
    ? Promise.resolve(new Response(JSON.stringify({ tag_name: 'v1.0.0', assets: [], body: 'Notes for v1.0.0.' }), { headers: { 'content-type': 'application/json' } }))
    : realFetch(url, init)

const scratch = mkdtempSync(join(tmpdir(), 'kothar-browsers-'))
const at0 = (path) => pathToFileURL(join(root, path)).href
const { startCore } = await import(at0('packages/core/src/main.ts'))
const { createFakeAdapter } = await import(at0('packages/core/src/adapters/fake.ts'))
const { seedNewInstall } = await import(at0('packages/core/src/settings-file.ts'))

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })

async function start(name, { setUp, memory = false, seed = seedWorkspace, script = streamed }) {
  const garage = join(scratch, name)
  mkdirSync(join(garage, 'work'), { recursive: true })
  if (setUp) {
    seed(garage)
    seedNewInstall(garage, 'allow-all')
    const settings = JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8'))
    // Memory off but for the walk's Memory shots: with no summaries model it toasts over the transcript.
    writeFileSync(join(garage, 'settings.json'), JSON.stringify({ ...settings, gitMode: 'folder', setup: { done: true }, extensions: { memory: { enabled: memory } } }))
  }
  const token = 'xb'
  const env = { PATH: process.env.PATH, HOME: garage, KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_ENGINE: 'fake', KOTHAR_TOKEN: token, KOTHAR_PORT: String(await freePort()) }
  const core = await startCore({ env, home: garage, uiDir: dist, adapters: [createFakeAdapter(script, 12, { kotharMcp: script !== streamed })], startProfile: 'allow-all' })
  return { url: `${core.uiUrl}/#token=${token}`, close: () => core.close(true) }
}

// ---------------------------------------------------------------------------------------------------------------------
// Pages

const MOD = 'Control' // Linux: Mod is Ctrl (shortcuts.ts).
async function openPage(browser, url, { width = 1000, height = 800, scheme = 'dark', intro = false, home = false, touch = false, before } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, reducedMotion: 'reduce', hasTouch: touch })
  const page = await context.newPage()
  const errors = []
  // Leaving a page cancels whatever it's still fetching (a font, a part of the window loaded when idle), and Firefox
  // reports that like a failure. So nothing counts once the check itself closes the page, and a check never reloads one.
  let closing = false
  page.on('pageerror', (e) => !closing && errors.push(String(e.message ?? e).split('\n')[0]))
  page.on('console', (m) => !closing && m.type() === 'error' && !/WebSocket|Failed to load resource|ERR_/.test(m.text()) && errors.push(`console: ${m.text().slice(0, 200)}`))
  // Runs in every frame; a sandboxed extension frame has no storage, and throws for asking.
  if (!intro) await page.addInitScript(() => { try { sessionStorage.setItem('kothar.intro.played', 'true') } catch {} })
  // A launch opens Home; the other checks start in a chat, as a reload in one does.
  if (!intro && !home) await page.addInitScript(() => { try { sessionStorage.setItem('kothar.inChat', 'true') } catch {} })
  if (before) await page.addInitScript(...before)
  await page.goto(url)
  return { page, errors, close: () => ((closing = true), context.close()) }
}

async function openSpace(page, name = 'Cross-browser') {
  await page.locator('[data-composer] textarea').waitFor({ timeout: 20000 })
  if ((await page.getByRole('button', { name: 'New space', exact: true }).count()) === 0)
    await page.getByRole('button', { name: 'Left sidebar' }).first().click({ timeout: 3000 }).catch(() => {})
  await page.getByText(name, { exact: true }).first().click({ timeout: 5000 })
  await page.locator('[data-feed-article]').first().waitFor({ timeout: 10000 })
}

// The intro's first key finishes its animation; the next goes on to setup.
async function goPastIntro(page) {
  const setup = page.getByText(/pick your ai/i).first()
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Enter').catch(() => {})
    if (await setup.waitFor({ timeout: 4000 }).then(() => true, () => false)) return true
  }
  return false
}

const settle = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))

// ---------------------------------------------------------------------------------------------------------------------
// Smoke set: each returns undefined when fine, or what's wrong.

const SMOKE = {
  'workspace loads': async ({ page }) => {
    await openSpace(page)
  },
  'code blocks are highlighted': async ({ page }) => {
    await page.locator('[data-feed-article] pre').first().evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await page.waitForFunction(() => !!document.querySelector('[data-feed-article] pre code span[class]'), null, { timeout: 10000 }).catch(() => {})
    const spans = await page.locator('[data-feed-article] pre code span[class]').count()
    if (!spans) return 'no highlighted runs in any code block'
  },
  'a scroll up stays where it lands': async ({ page }) => {
    // From the chat's end, once the plan's card has drawn there: the check before leaves the list at its first code
    // block, the very top, where a scroll up goes nowhere.
    const wheels = 6
    const step = 300
    await page.getByRole('button', { name: 'Approve' }).first().waitFor({ timeout: 10000 })
    await page.evaluate(() => {
      const list = document.querySelector('[data-transcript-scroller]')
      list.scrollTop = list.scrollHeight
    })
    await page.waitForFunction(() => {
      const list = document.querySelector('[data-transcript-scroller]')
      return list.scrollHeight - list.clientHeight - list.scrollTop <= 1
    }, null, { timeout: 5000 })
    await settle(page)
    // How far the wheels moved the page is read from the first message, above it all: something growing at the chat's
    // end moves the last one, and not what's read.
    await page.evaluate(() => {
      const first = document.querySelector('[data-transcript-scroller] [data-feed-article]')
      const from = first.getBoundingClientRect().top
      const watch = (window.__scrollUp = { wheels: 0, by: () => Math.round(first.getBoundingClientRect().top - from) })
      addEventListener('wheel', () => watch.wheels++, { capture: true, passive: true })
    })
    await page.mouse.move(500, 300)
    for (let i = 0; i < wheels; i++) await page.mouse.wheel(0, -step)
    // Playwright doesn't wait for a wheel to scroll, and one can come late on a busy machine: read before it, the place
    // looked like the chat moving by itself. So it has landed once every wheel has moved the page.
    const landed = await page
      .waitForFunction(([n, px]) => window.__scrollUp.wheels >= n && window.__scrollUp.by() >= px - 2, [wheels, wheels * step], { timeout: 10000 })
      .then(() => true, () => false)
    if (!landed) return `${wheels} wheels up moved it ${await page.evaluate(() => window.__scrollUp.by())} px, not ${wheels * step}`
    // The drift this catches comes after a pause: watch the message being read for 60 frames (no fixed sleep), each of
    // them, so a jump there and back counts too. Its place on screen, not scrollTop, which a row above changing size moves.
    const drift = await page.evaluate(
      () =>
        new Promise((r) => {
          const list = document.querySelector('[data-transcript-scroller]').getBoundingClientRect()
          const read = [...document.querySelectorAll('[data-feed-article]')].find((row) => row.getBoundingClientRect().bottom > list.top + list.height / 3)
          const from = read.getBoundingClientRect().top
          let worst = 0
          let n = 0
          const tick = () => {
            const by = read.getBoundingClientRect().top - from
            if (Math.abs(by) > Math.abs(worst)) worst = by
            if (++n >= 60) r(Math.round(worst))
            else requestAnimationFrame(tick)
          }
          requestAnimationFrame(tick)
        }),
    )
    if (Math.abs(drift) > 2) return `what's read moved by itself, by ${drift} px`
  },
  'composer grows with its text': async ({ page }) => {
    const box = page.locator('[data-composer] textarea')
    await box.click()
    const one = (await box.boundingBox()).height
    await box.fill('one\ntwo\nthree\nfour\nfive')
    await settle(page)
    const five = (await box.boundingBox()).height
    await box.fill('')
    if (five < one * 2.5) return `5 lines are ${Math.round(five)} px tall, 1 line ${Math.round(one)} px: the box doesn't grow`
  },
  'a reply streams in': async ({ page }) => {
    const box = page.locator('[data-composer] textarea')
    await box.fill('Stream something')
    await page.keyboard.press('Enter')
    await page.getByText('Streaming a reply.').last().waitFor({ timeout: 10000 })
    await page.getByText('Done.', { exact: true }).last().waitFor({ timeout: 20000 })
  },
  'slash opens the tray': async ({ page }) => {
    const box = page.locator('[data-composer] textarea')
    await box.click()
    await page.keyboard.type('/')
    const shown = await page.getByRole('listbox').first().waitFor({ timeout: 3000 }).then(() => true, () => false)
    await page.keyboard.press('Escape')
    await box.fill('')
    if (!shown) return 'no tray after typing /'
  },
  'search (Mod+O) opens': async ({ page }) => {
    await page.locator('[data-composer] textarea').click()
    await page.keyboard.press(`${MOD}+o`)
    const shown = await page.getByRole('dialog').first().waitFor({ timeout: 3000 }).then(() => true, () => false)
    await page.keyboard.press('Escape')
    if (!shown) return 'no dialog'
  },
  'actions (Mod+K) open': async ({ page }) => {
    await page.locator('[data-composer] textarea').click()
    await page.keyboard.press(`${MOD}+k`)
    const shown = await page.getByRole('listbox').first().waitFor({ timeout: 3000 }).then(() => true, () => false)
    // The floating material is a sheet, 94% opaque: where a browser draws no backdrop blur (or draws it late), an empty
    // background leaves the chat's text showing through the list.
    const alpha = shown ? await page.locator('[data-chat-actions]').evaluate((el) => {
      const probe = document.createElement('canvas').getContext('2d')
      probe.fillStyle = getComputedStyle(el).backgroundColor
      probe.fillRect(0, 0, 1, 1)
      return probe.getImageData(0, 0, 1, 1).data[3] / 255
    }) : 1
    await page.keyboard.press('Escape')
    if (!shown) return 'no actions list'
    if (alpha < 0.9) return `the list's background is ${Math.round(alpha * 100)}% opaque: the chat shows through`
  },
  // ⌘N / Ctrl+N belongs to every browser (a page never sees it), so a browser tab's New space is ⌥⇧N (shortcuts.ts).
  'new space (Alt+Shift+N) opens': async ({ page }) => {
    await page.locator('[data-composer] textarea').click()
    await page.keyboard.press('Alt+Shift+N')
    const shown = await page.getByRole('dialog').first().waitFor({ timeout: 3000 }).then(() => true, () => false)
    await page.keyboard.press('Escape')
    if (!shown) return 'no New space dialog'
  },
  'settings open': async ({ page }) => {
    await page.keyboard.press(`${MOD}+,`)
    const shown = await page.getByRole('dialog').first().waitFor({ timeout: 5000 }).then(() => true, () => false)
    await page.keyboard.press('Escape')
    if (!shown) return 'no Settings dialog'
  },
  'marketplace opens': async ({ page }) => {
    await page.keyboard.press('Alt+Shift+X')
    const shown = await page.getByRole('dialog').first().waitFor({ timeout: 5000 }).then(() => true, () => false)
    await page.keyboard.press('Escape')
    if (!shown) return 'no Marketplace dialog'
  },
}

// Computers, in the sidebar's footer, shows only in the desktop app: a stand-in for its bridge, on pages of its own.
// The sidebar at its narrowest, its default and its widest (panel-width.tsx PANEL_LIMITS), and the larger text sizes.
async function computersFit(browser, url) {
  const problems = []
  for (const size of ['13', '20']) for (const width of ['180', '232', '420']) problems.push(...(await computersFitAt(browser, url, width, size)))
  return [...new Set(problems)]
}

function desktopStandIn([width, size]) {
  const computer = { id: 's1', name: 'Build machine in the office', kind: 'ssh', address: 'me@build-machine.office.example.com', deviceId: 'd1', addedAt: 1 }
  const state = { computers: [computer], current: 's1', connection: 'failed', error: { kind: 'signed-out', message: 'Signed out of Build machine in the office. Pair it again.' } }
  const none = () => () => {}
  window.kothar = { setAppearance: none, onQuitting: none, servers: { list: async () => state, status: async () => state, onChange: none } }
  try {
    localStorage.setItem('kothar.computers', '1')
    localStorage.setItem('kothar.sidebarWidth', width)
    localStorage.setItem('kothar.fontSize', size)
  } catch {}
}

/** Waits for the fonts the page draws with: its text has its real width, and one that can't load has been reported. */
async function fontsIn(page) {
  await settle(page)
  const done = await page.evaluate(() => Promise.race([document.fonts.ready.then(() => true), new Promise((r) => setTimeout(r, 10000, false))]))
  if (!done) throw new Error('fonts still loading after 10 s')
}

async function computersFitAt(browser, url, width, size) {
  const problems = []
  const { page, errors, close } = await openPage(browser, url, { before: [desktopStandIn, [width, size]] })
  try {
    // Sent to the button itself, so one past the edge is reported below and not as a click that never landed.
    await page.locator('[data-computers]').getByRole('button', { name: 'Pair again' }).dispatchEvent('click', {}, { timeout: 10000 })
    for (const choice of ['SSH', 'Tailscale']) {
      await page.getByRole('radio', { name: choice }).dispatchEvent('click', {}, { timeout: 5000 })
      await fontsIn(page)
      const out = await page.locator('[data-computers]').evaluate((section) => {
        const { left, right } = section.getBoundingClientRect()
        return [...section.querySelectorAll('button, input, p')].filter((el) => {
          const box = el.getBoundingClientRect()
          return box.right > right + 0.5 || box.left < left - 0.5
        }).map((el) => el.textContent || el.getAttribute('aria-label'))
      })
      if (out.length) problems.push(`${out.join(', ')} past the edge of a ${width} px sidebar (text ${size}, ${choice})`)
    }
  } catch (e) {
    problems.push(String(e.message ?? e).split('\n')[0])
  } finally {
    await close()
  }
  return [...problems, ...errors]
}

// Home first, then chats: Home's styles load with it and stay, so they must not reach a chat's rows. In each chat the
// reply's Copy and ⋯ are under its last line and off "Waiting for 2 subagents", at the end and scrolled up from it. On
// Home, the reply box stays in view under an answer taller than the window; with Home's message box set to that space,
// that box does, over it, and typing there moves nothing.
async function replyRowsFit(browserName, browser) {
  const core = await start(`replies-${browserName}`, { setUp: true, seed: seedReplies, script: subagentScript() })
  const problems = []
  try {
    for (const size of [{ width: 1000, height: 800 }, { width: 390, height: 844, touch: true }])
      problems.push(...(await replyRowsFitAt(browser, core.url, size)).map((problem) => `${problem} (${size.width} px)`))
  } finally {
    await core.close()
  }
  return problems
}

async function replyRowsFitAt(browser, url, size) {
  const problems = []
  const { page, errors, close } = await openPage(browser, url, { ...size, home: true })
  try {
    const box = page.locator('[data-reply-box]')
    const long = page.locator('[data-inbox-entry]').filter({ hasText: 'Long answer' })
    await long.waitFor({ timeout: 20000 })
    if (!(await box.count())) await long.locator('[data-inbox-row]').first().click({ timeout: 5000 })
    await box.waitFor({ timeout: 5000 })
    await fontsIn(page)
    const under = await box.evaluate((el) => {
      const list = el.closest('[data-inbox]')
      list.scrollTop = 0
      const bar = el.parentElement.parentElement.getBoundingClientRect()
      const answer = document.querySelector('[data-reply-answer]').getBoundingClientRect()
      const { bottom } = list.getBoundingClientRect()
      if (answer.bottom <= bottom) return 'the answer fits on Home, so this checks nothing'
      return Math.abs(bar.bottom - bottom) > 1 ? `Home's reply box ends ${Math.round(bar.bottom - bottom)} px from Home's bottom` : undefined
    })
    if (under) problems.push(under)
    await page.locator('[data-inbox-compose] [role=combobox]').click({ timeout: 5000 })
    await page.getByRole('option', { name: 'Long answer' }).click({ timeout: 5000 })
    await box.waitFor({ state: 'detached', timeout: 5000 })
    const pinned = () =>
      page.locator('[data-answers]').evaluate((el) => {
        const list = el.closest('[data-inbox]')
        const off = Math.round(el.getBoundingClientRect().top - list.getBoundingClientRect().top)
        return { scrolled: Math.round(list.scrollTop), off }
      })
    await page.locator('[data-inbox]').evaluate((list) => list.scrollTo(0, 400))
    const before = await pinned()
    await page.locator('[data-answers] textarea').pressSequentially('And', { timeout: 5000 })
    const after = await pinned()
    if (before.scrolled < 300 || before.off < 0 || before.off > 12) problems.push(`Home's message box isn't pinned over the answer it replies to: ${JSON.stringify(before)}`)
    if (after.scrolled !== before.scrolled) problems.push(`typing there scrolled Home from ${before.scrolled} to ${after.scrolled} px`)
    await page.locator('[data-answers] textarea').fill('')

    for (const [id, name] of [[STOPPED, 'a stopped reply'], [WAITING, 'a reply waiting for subagents']]) {
      const row = page.locator(`button[data-chat-id="${id}"]`)
      if (!(await row.isVisible())) await page.locator('[data-back], button[aria-label="Left sidebar"]').filter({ visible: true }).first().click({ timeout: 5000 })
      await row.click({ timeout: 5000 })
      await page.locator('[data-inbox-view]').waitFor({ state: 'detached', timeout: 5000 })
      const message = page.locator('[data-composer] textarea')
      await message.waitFor({ timeout: 5000 })
      const waits = page.getByText('Waiting for 2 subagents')
      if (id === WAITING) {
        // Still waiting from the size before, or asked now.
        if (!(await waits.waitFor({ timeout: 1500 }).then(() => true, () => false))) {
          await message.fill('Split this in two')
          await page.locator('[data-send-or-stop]').click({ timeout: 5000 })
        }
        await waits.waitFor({ timeout: 20000 })
      }
      await page.locator('[data-reply-end] [data-reply-bar]').last().waitFor({ state: 'attached', timeout: 10000 })
      await fontsIn(page)
      if (id === STOPPED) await page.locator('[data-reply-end]').last().getByText(/^Interrupted/).waitFor({ timeout: 5000 })
      for (const up of [0, 150]) {
        const wrong = await page.evaluate(async (up) => {
          const list = document.querySelector('[data-transcript-scroller]')
          list.scrollTop = list.scrollHeight - list.clientHeight - up
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
          const bar = [...document.querySelectorAll('[data-reply-end] [data-reply-bar]')].at(-1)
          const buttons = [...bar.querySelectorAll('button')].map((b) => b.getBoundingClientRect())
          // Each line of words, as drawn.
          const lines = (root) => {
            const out = []
            const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
            while (walk.nextNode()) {
              if (!walk.currentNode.data.trim() || bar.contains(walk.currentNode)) continue
              const range = document.createRange()
              range.selectNodeContents(walk.currentNode)
              out.push(...range.getClientRects())
            }
            return out
          }
          const waiting = document.querySelector('[data-waiting-on]')
          const said = lines(bar.closest('[data-item-kind]'))
          if (!said.length || !buttons.length) return 'has no words or no Copy to check'
          const over = Math.max(...said.map((line) => line.bottom)) - Math.min(...buttons.map((b) => b.top))
          if (over > 1) return `has Copy ${Math.round(over)} px over the end of its words`
          const covers = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1
          if (waiting && lines(waiting).some((line) => buttons.some((b) => covers(line, b)))) return 'has Copy or ⋯ over "Waiting for 2 subagents"'
        }, up)
        if (wrong) problems.push(`${name} ${wrong}${up ? `, scrolled up ${up} px` : ''}`)
      }
    }
  } catch (e) {
    problems.push(String(e.message ?? e).split('\n')[0])
  } finally {
    await close()
  }
  // WebKit reports a ResizeObserver that settles over two frames as an error; it's harmless (bench/phone/check.ts too).
  return [...problems, ...errors.filter((e) => !/ResizeObserver loop/.test(e))]
}

// A message sent offline outlives its window: closed before the computer is back online, it goes from the next window, once.
// From a chat's box and from Home's; with a second window that opens at the same moment, and without Web Locks, which a
// paired device on plain http hasn't got.
async function offlineSendKept(browserName, browser) {
  const core = await start(`offline-${browserName}`, { setUp: true })
  const chats = join(scratch, `offline-${browserName}`, 'chats')
  const times = (text) => readdirSync(chats).map((id) => join(chats, id, 'log.jsonl')).filter(existsSync).flatMap((log) => readFileSync(log, 'utf8').split('\n')).filter((l) => l.includes('"user.message"') && l.includes(text)).length
  const problems = []
  try {
    for (const [name, home, locks] of [["a chat's box", false, true], ["Home's box", true, true], ["a chat's box, without locks", false, false]]) {
      const text = `Written on a plane, in ${name}`
      const before = [(locks) => { if (!locks) Object.defineProperty(Navigator.prototype, 'locks', { value: undefined }) }, locks]
      const { page, close } = await openPage(browser, core.url, { home, before })
      const context = page.context()
      try {
        const box = page.locator(home ? '[data-inbox-compose] textarea' : '[data-composer]:not([data-composer="inbox"]) textarea').first()
        await box.waitFor({ timeout: 20000 })
        const next = [await context.newPage(), await context.newPage()]
        await context.setOffline(true)
        await page.waitForFunction(() => !navigator.onLine, null, { timeout: 5000 })
        await box.fill(text)
        await box.press('Enter')
        await page.waitForFunction((el) => el.value === '', await box.elementHandle(), { timeout: 5000 })
        // A closing page can go on for a moment, and would send it itself as the network is back: nothing more leaves this one.
        await page.evaluate(() => { WebSocket.prototype.send = () => {} })
        // As a user closes it, so the page hears that it's going.
        await Promise.all([page.waitForEvent('close'), page.close({ runBeforeUnload: true })])
        await context.setOffline(false)
        await Promise.all(next.map(async (p) => {
          await p.addInitScript(...before)
          await p.goto(core.url)
        }))
        for (let i = 0; i < 100 && !times(text); i++) await next[0].waitForTimeout(100)
        await next[0].waitForTimeout(500) // real-time: long enough for a second one to go
        const n = times(text)
        if (n !== 1) problems.push(`from ${name}, sent ${n} times`)
      } finally {
        await close()
      }
    }
  } catch (e) {
    problems.push(String(e.message ?? e).split('\n')[0])
  } finally {
    await core.close()
  }
  return problems
}

async function smoke(browserName, browser, workspace, setup) {
  const failures = []
  const { page, errors, close } = await openPage(browser, workspace.url)
  try {
    for (const [name, check] of Object.entries(SMOKE)) {
      const problem = await check({ page }).catch((e) => String(e.message ?? e).split('\n')[0])
      console.log(`${problem ? 'FAIL' : 'ok  '} ${browserName}: ${name}${problem ? `: ${problem}` : ''}`)
      if (problem) failures.push(`${browserName}: ${name}: ${problem}`)
    }
  } finally {
    await close()
  }
  const unfit = await computersFit(browser, workspace.url)
  console.log(`${unfit.length ? 'FAIL' : 'ok  '} ${browserName}: Computers fits the sidebar${unfit.length ? `: ${unfit.join('; ')}` : ''}`)
  failures.push(...unfit.map((problem) => `${browserName}: Computers fits the sidebar: ${problem}`))
  const lost = await offlineSendKept(browserName, browser)
  console.log(`${lost.length ? 'FAIL' : 'ok  '} ${browserName}: a message sent offline goes once, after its window closed${lost.length ? `: ${lost.join('; ')}` : ''}`)
  failures.push(...lost.map((problem) => `${browserName}: a message sent offline: ${problem}`))
  const covered = await replyRowsFit(browserName, browser)
  console.log(`${covered.length ? 'FAIL' : 'ok  '} ${browserName}: after Home, a reply's Copy row covers no words${covered.length ? `: ${covered.join('; ')}` : ''}`)
  failures.push(...covered.map((problem) => `${browserName}: after Home, a reply's Copy row covers no words: ${problem}`))
  // First run: the intro asks for a key, then setup asks for an engine.
  const first = await openPage(browser, setup.url, { intro: true })
  try {
    const shown = await goPastIntro(first.page)
    console.log(`${shown ? 'ok  ' : 'FAIL'} ${browserName}: first run shows setup`)
    if (!shown) failures.push(`${browserName}: first run shows setup`)
  } finally {
    await first.close()
  }
  for (const e of [...errors, ...first.errors]) failures.push(`${browserName}: page error: ${e}`)
  return failures
}

// ---------------------------------------------------------------------------------------------------------------------
// Walk: screenshots of every surface.

const reveal = (locator) => locator.evaluate((el) => el.scrollIntoView({ block: 'center' }), null, { timeout: 3000 })
const WIDTHS = [1440, 1000, 700]
const SCHEMES = ['light', 'dark']
const tryTo = (p) => p.then(() => true, () => false)
const SURFACES = [
  { name: 'chat', go: async () => {} },
  // The page's own scrollIntoView: Playwright's scrollIntoViewIfNeeded doesn't move the transcript in WebKit.
  { name: 'chat-code', go: async (page) => reveal(page.locator('[data-feed-article] pre').first()) },
  { name: 'plan', go: async (page) => reveal(page.getByRole('button', { name: 'Approve' }).first()) },
  { name: 'report', go: async (page) => reveal(page.getByText('Check WebKit').first()) },
  {
    name: 'composer-lines',
    go: async (page) => {
      await page.locator('[data-composer] textarea').fill('one\ntwo\nthree\nfour\nfive')
    },
    after: (page) => page.locator('[data-composer] textarea').fill(''),
  },
  {
    name: 'slash-tray',
    go: async (page) => {
      await page.locator('[data-composer] textarea').click()
      await page.keyboard.type('/')
    },
    after: async (page) => (await page.keyboard.press('Escape'), await page.locator('[data-composer] textarea').fill('')),
  },
  {
    name: 'streaming',
    go: async (page) => {
      await page.locator('[data-composer] textarea').fill('Stream something')
      await page.keyboard.press('Enter')
      await page.getByText('Streaming a reply.').first().waitFor({ timeout: 10000 })
      await page.mouse.move(500, 300)
      await page.mouse.wheel(0, -400)
    },
    after: (page) => page.getByText('Done.', { exact: true }).first().waitFor({ timeout: 30000 }),
  },
  {
    name: 'queued',
    go: async (page) => {
      const done = await page.getByText('Done.', { exact: true }).count()
      await page.locator('[data-composer] textarea').fill('Stream again')
      await page.keyboard.press('Enter')
      await page.getByText('Streaming a reply.').nth(1).waitFor({ timeout: 10000 })
      await page.locator('[data-composer] textarea').fill('A second message, queued')
      await page.keyboard.press('Alt+Enter')
      page.queuedFrom = done
    },
    // Both replies end before the next surface, so its Esc stops nothing.
    after: (page) => page.getByText('Done.', { exact: true }).nth(page.queuedFrom + 1).waitFor({ timeout: 60000 }),
  },
  { name: 'search', go: async (page) => (await page.keyboard.press(`${MOD}+o`), await page.keyboard.type('reply')), after: (page) => page.keyboard.press('Escape') },
  { name: 'palette', go: async (page) => page.keyboard.press(`${MOD}+p`), after: (page) => page.keyboard.press('Escape') },
  {
    name: 'actions',
    go: async (page) => (await page.locator('[data-composer] textarea').click(), await page.keyboard.press(`${MOD}+k`)),
    after: (page) => page.keyboard.press('Escape'),
  },
  {
    name: 'tooltip',
    go: async (page) => {
      const button = page.locator('[data-composer] button[aria-label]').first()
      await button.hover()
      await page.getByRole('tooltip').first().waitFor({ timeout: 3000 })
    },
    after: (page) => page.mouse.move(0, 0),
  },
  {
    name: 'focus-ring',
    go: async (page) => {
      await page.locator('[data-composer] textarea').click()
      await page.keyboard.press('Shift+Tab')
    },
  },
  {
    name: 'sidebar-rename',
    go: async (page) => {
      if ((await page.getByRole('button', { name: 'New space', exact: true }).count()) === 0) await page.getByRole('button', { name: 'Left sidebar' }).first().click()
      const row = page.getByText('Onboarding', { exact: true }).first()
      await row.hover()
      await page.getByRole('button', { name: /More|Actions|⋯/ }).filter({ visible: true }).first().click({ timeout: 3000 })
      await page.getByText('Rename', { exact: false }).first().click({ timeout: 3000 })
    },
    after: async (page) => page.keyboard.press('Escape'),
  },
  {
    name: 'sidebar-move',
    go: async (page) => {
      if ((await page.getByRole('button', { name: 'New space', exact: true }).count()) === 0) await page.getByRole('button', { name: 'Left sidebar' }).first().click()
      const row = page.getByText('Onboarding', { exact: true }).first()
      await row.hover()
      await page.getByRole('button', { name: /More|Actions|⋯/ }).filter({ visible: true }).first().click({ timeout: 3000 })
      await page.getByText('Move to', { exact: false }).first().click({ timeout: 3000 })
    },
    after: async (page) => (await page.keyboard.press('Escape'), await page.keyboard.press('Escape')),
  },
  { name: 'settings', go: async (page) => page.keyboard.press(`${MOD}+,`), after: (page) => page.keyboard.press('Escape') },
  ...['Appearance', 'Shortcuts', 'Memory', 'MCP servers', 'Browser'].map((tab) => ({
    name: `settings-${tab.toLowerCase().replace(/\W+/g, '-')}`,
    go: async (page) => {
      await page.keyboard.press(`${MOD}+,`)
      const dialog = page.getByRole('dialog')
      // The pages under More, shut at first.
      const more = dialog.locator('[data-settings-nav] button[aria-expanded="false"]')
      if (await more.isVisible().catch(() => false)) await more.click({ timeout: 3000 })
      const t = dialog.getByRole('tab', { name: tab, exact: true })
      if (await t.isVisible().catch(() => false)) await t.click({ timeout: 3000 })
      else {
        await dialog.getByRole('combobox').first().click({ timeout: 3000 })
        await page.getByRole('option', { name: tab, exact: true }).click({ timeout: 3000 })
      }
    },
    after: (page) => page.keyboard.press('Escape'),
  })),
  { name: 'marketplace', go: async (page) => page.keyboard.press('Alt+Shift+X'), after: (page) => page.keyboard.press('Escape') },
  {
    name: 'memory',
    go: async (page) => {
      const toggle = page.getByRole('button', { name: 'Right sidebar' }).first()
      if ((await page.locator('aside [role="tab"]').count()) === 0) await toggle.click({ timeout: 3000 })
      await page.locator('aside').getByRole('tab', { name: /^Memory/ }).first().click({ timeout: 3000 })
    },
    after: async (page) => page.keyboard.press(`${MOD}+]`),
  },
  {
    name: 'new-space-dialog',
    go: async (page) => {
      if ((await page.getByRole('button', { name: 'New space', exact: true }).count()) === 0) await page.getByRole('button', { name: 'Left sidebar' }).first().click()
      await page.getByRole('button', { name: 'New space', exact: true }).click({ timeout: 3000 })
    },
    after: (page) => page.keyboard.press('Escape'),
  },
]

async function walk(browserName, browser, _workspace, setup) {
  const failures = []
  for (const width of WIDTHS)
    for (const scheme of SCHEMES) {
      const shot = (name, page) => page.screenshot({ path: join(walkDir, `${name}-${width}-${scheme}-${browserName}.png`) })
      // First run: the intro, then Pick your AI.
      const first = await openPage(browser, setup.url, { width, height: 860, scheme, intro: true })
      await first.page.getByText(/press any key/i).first().waitFor({ timeout: 15000 }).catch(() => {})
      await shot('intro', first.page)
      await goPastIntro(first.page)
      await settle(first.page)
      await shot('setup', first.page)
      await first.close()
      failures.push(...first.errors.map((e) => `${browserName} setup @${width} ${scheme}: ${e}`))

      // A fresh main folder each time, so the chats the walk sends don't pile up into the next one's shots.
      const workspace = await start(`walk-${browserName}-${width}-${scheme}`, { setUp: true, memory: true })
      const { page, errors, close } = await openPage(browser, workspace.url, { width, height: 860, scheme })
      await page.locator('[data-composer] textarea').waitFor({ timeout: 20000 })
      await settle(page)
      await shot('home', page)
      await openSpace(page)
      for (const surface of SURFACES.filter((s) => !surfaces || surfaces.includes(s.name))) {
        const ok = await tryTo(surface.go(page))
        await settle(page)
        await page.waitForTimeout(250) // real-time: let a popup's fade and the late syntax highlighting land before the shot
        await shot(surface.name, page)
        if (!ok) console.log(`  (${browserName} ${surface.name} @${width} ${scheme}: couldn't fully open; shot taken anyway)`)
        await tryTo(surface.after?.(page) ?? Promise.resolve())
        await page.keyboard.press('Escape').catch(() => {})
      }
      await close()
      await workspace.close()
      failures.push(...errors.map((e) => `${browserName} @${width} ${scheme}: ${e}`))
      console.log(`walked ${browserName} @${width} ${scheme}`)
    }
  return failures
}

// ---------------------------------------------------------------------------------------------------------------------

// Shared browser lock on kothar-ci: waits while a timed perf run has the machine (scripts/ci-lock.mjs).
await browserLock()
const workspace = await start('workspace', { setUp: true })
const setup = await start('setup', { setUp: false })
const failures = []
try {
  for (const name of BROWSERS) {
    const browser = await playwright[name].launch()
    try {
      failures.push(...(walkDir ? await walk(name, browser, workspace, setup) : await smoke(name, browser, workspace, setup)))
    } finally {
      await browser.close()
    }
  }
} finally {
  await workspace.close()
  await setup.close()
  rmSync(scratch, { recursive: true, force: true })
}
if (failures.length) {
  console.error(`\n${failures.length} problem(s):\n` + [...new Set(failures)].map((f) => `  ${f}`).join('\n'))
  process.exit(1)
}
console.log(walkDir ? `\nScreenshots in ${walkDir}; no page errors.` : '\nAll smoke checks passed.')
process.exit(0)
