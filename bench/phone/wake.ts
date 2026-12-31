// Kothar on a phone after the computer sleeps, wakes or restarts, in headless Chromium and WebKit: does the phone page
// come back by itself, how soon, still paired on the same address, with its unsent text kept, what arrived meanwhile
// shown, and nothing sent twice. Fails (exit 1) on any miss.
//
// The page is at https://mac.tail1234.ts.net/ as on a phone, its pairing seeded (cookie and key). Playwright stands in
// for Tailscale Serve: HTTP goes to a core in this process on a free loopback port, and each socket is piped to it with
// the phone's Origin, cookie and key. "Asleep" freezes every open pipe without closing it (as a sleeping computer
// leaves the phone's socket open and silent), stops reading it (so the core's pings go unanswered), refuses new
// sockets, and leaves GET /device unanswered. The app's own files are always served, as the phone's service worker
// would from its cache. Nothing real sleeps; no Tailscale, real engine or model is involved.
//
//   npm run build -w @kothar/ui && cd bench && node phone/wake.ts
//   node phone/wake.ts --only webkit
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, webkit, type BrowserContext, type BrowserType, type Page, type Route } from 'playwright'
import WebSocket from 'ws'
import { SEEDED_AT } from '../seeded-at.ts'
import { browserLock } from '../../scripts/ci-lock.mjs'

const REPO = new URL('../../', import.meta.url)
const url = (path: string) => new URL(path, REPO).href
const args = process.argv.slice(2)
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : undefined

const PUBLIC = 'https://mac.tail1234.ts.net'
const SPACE = { id: 'wakespace', name: 'Invoices' }
const TOKEN = 'wake-window-token'
const RECONNECTING = 'Reconnecting to Kothar'

const { startCore } = await import(url('packages/core/src/main.ts'))
const { createFakeAdapter } = await import(url('packages/core/src/adapters/fake.ts'))
const { sandboxingMachine } = await import(url('packages/core/src/adapters/test-machine.ts'))
const { seedNewInstall } = await import(url('packages/core/src/settings-file.ts'))
const { openRemoteAccess } = await import(url('packages/core/src/remote-access.ts'))
// Where it was before request-access.ts, for an older checkout.
const { DEVICE_COOKIE } = await import(url('packages/core/src/request-access.ts')).catch(() => import(url('packages/core/src/server.ts')))
const { DEVICE_PROTOCOL } = await import(url('packages/core/src/shared.ts'))

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })

/** A main folder with one space, phone access on at PUBLIC, and one phone paired: its two halves. */
function seed() {
  const garage = mkdtempSync(join(tmpdir(), 'kothar-wake-'))
  mkdirSync(join(garage, 'work'), { recursive: true })
  const dir = join(garage, 'chats', SPACE.id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'chat.json'), JSON.stringify({ id: SPACE.id, name: SPACE.name, folders: [], files: [], engine: 'fake', archived: false, createdAt: SEEDED_AT, order: 0 }))
  writeFileSync(join(dir, 'log.jsonl'), '')
  seedNewInstall(garage, 'always-ask')
  const settings = JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8'))
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ ...settings, gitMode: 'folder', setup: { done: true } }))
  const access = openRemoteAccess({ garage, app: '0.6.0', name: 'mac' })
  access.setPublicOrigin(PUBLIC, true)
  const phone = access.redeemPhone(access.createPairingCode().code, 'iPhone')
  if ('error' in phone) throw new Error(phone.error)
  return { garage, read: phone.read as string, key: phone.key as string }
}

// The core's hold on the computer (keep-awake.ts), counted instead of really keeping anything awake.
const awake = { held: 0 }
const countedHold = () => {
  awake.held++
  return () => void awake.held--
}

async function startKothar(garage: string, port: number) {
  const env = { PATH: process.env.PATH, HOME: garage, KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_ENGINE: 'fake', KOTHAR_TOKEN: TOKEN, KOTHAR_PORT: String(port) }
  const reply = (text: string) => [...text.split(/(?<= )/).map((w) => ({ type: 'text.delta', text: w })), { type: 'text.completed', text }]
  return startCore({
    env,
    home: garage,
    uiDir: new URL('packages/ui/dist', REPO).pathname,
    machine: sandboxingMachine,
    adapters: [createFakeAdapter(() => reply('Noted while you were away.'), 5)],
    startProfile: 'always-ask',
    keepAwake: countedHold,
  })
}

/** Each chat's sent messages with this text, by chat id: where the phone's sends land, and how often. */
function sentWith(garage: string, text: string) {
  const found: Record<string, number> = {}
  for (const id of readdirSync(join(garage, 'chats'))) {
    const log = join(garage, 'chats', id, 'log.jsonl')
    if (!existsSync(log)) continue
    const count = readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .filter((e) => e.type === 'user.message' && e.text === text).length
    if (count) found[id] = count
  }
  return found
}
const userMessages = (garage: string, text: string) => Object.values(sentWith(garage, text)).reduce((a, b) => a + b, 0)

const failures: string[] = []
const expectThat = (ok: boolean, what: string) => {
  if (!ok) failures.push(what)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`

/** Tailscale Serve, as Playwright: HTTP and sockets to the core, and a switch that makes the computer sleep. */
async function serveAsTailscale(context: BrowserContext, port: () => number, halves: { read: string; key: string }) {
  let asleep = false
  const pipes: { frozen: boolean; core: WebSocket; phoneSent: string[] }[] = []
  const held: Route[] = []
  await context.route(`${PUBLIC}/**`, async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (asleep && path === '/device') return void held.push(route)
    try {
      // Playwright's WebKit leaves the context's cookies off routed requests; the phone's browser sends its own.
      const headers = await request.allHeaders()
      if (!headers.cookie) headers.cookie = `${DEVICE_COOKIE}=${halves.read}`
      const response = await route.fetch({ url: `http://127.0.0.1:${port()}${path}${new URL(request.url()).search}`, headers })
      await route.fulfill({ response })
    } catch {
      // The core is down: Serve answers 502.
      await route.fulfill({ status: 502, body: '' }).catch(() => {})
    }
  })
  await context.routeWebSocket(`${PUBLIC.replace('https', 'wss')}/**`, (ws) => {
    if (asleep) return ws.close({ code: 1011, reason: 'unreachable' })
    const core = new WebSocket(`ws://127.0.0.1:${port()}/`, [DEVICE_PROTOCOL, halves.key], { origin: PUBLIC, headers: { cookie: `${DEVICE_COOKIE}=${halves.read}` } })
    const pipe = { frozen: false, core, phoneSent: [] as string[] }
    pipes.push(pipe)
    const waiting: string[] = []
    core.on('open', () => waiting.splice(0).forEach((m) => core.send(m)))
    core.on('message', (data) => pipe.frozen || ws.send(String(data)))
    core.on('close', () => pipe.frozen || ws.close({ code: 1011, reason: 'gone' }))
    core.on('error', () => pipe.frozen || ws.close({ code: 1011, reason: 'gone' }))
    ws.onMessage((m) => {
      if (pipe.frozen) return
      pipe.phoneSent.push(String(m))
      if (core.readyState === WebSocket.OPEN) core.send(String(m))
      else waiting.push(String(m))
    })
    ws.onClose(() => pipe.frozen || core.close())
  })
  return {
    pipes,
    sleep() {
      asleep = true
      for (const pipe of pipes) {
        pipe.frozen = true
        // Stops reading, so its pings go unanswered, as a sleeping computer's phone socket's would.
        ;(pipe.core as unknown as { _socket?: { pause(): void } })._socket?.pause()
      }
    },
    wake() {
      asleep = false
      // What the phone asked while the computer slept never gets an answer.
      held.splice(0).forEach((route) => void route.abort('timedout').catch(() => {}))
    },
    live: () => pipes.filter((p) => !p.frozen && p.core.readyState === WebSocket.OPEN).length,
  }
}

const connected = (page: Page) =>
  page.locator('[data-composer] textarea').evaluate((el, words) => !(el as HTMLTextAreaElement).placeholder.startsWith(words), RECONNECTING)
async function until(check: () => Promise<boolean>, limitMs: number) {
  const start = Date.now()
  while (Date.now() - start < limitMs) {
    if (await check().catch(() => false)) return Date.now() - start
    await sleep(100)
  }
  return undefined
}
/** Types into the message box, again if the window drew it afresh meanwhile (its first draws after the snapshot). */
async function typeIn(page: Page, text: string) {
  const box = page.locator('[data-composer] textarea')
  for (let i = 0; i < 20; i++) {
    await box.fill(text)
    await sleep(300)
    if ((await box.inputValue()) === text) return
  }
  throw new Error(`the message box won't keep "${text}"`)
}
/** Taps Send once the chat takes touches. */
async function send(page: Page) {
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLElement>('[data-hover-shield]')].every((el) => getComputedStyle(el).pointerEvents === 'none'), null, { timeout: 20_000 })
  await page.locator('[data-send-or-stop="send"]').click({ timeout: 20_000 })
}
/** Makes the page hidden or shown, as a phone switching apps does. */
const setHidden = (page: Page, hidden: boolean) =>
  page.evaluate((hidden) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') })
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)

/** A window on the computer itself sends into the space while the phone is away. */
async function sendFromComputer(port: number, chatId: string, text: string) {
  const window = new WebSocket(`ws://127.0.0.1:${port}/?token=${TOKEN}`, { origin: `http://127.0.0.1:${port}` })
  await new Promise((resolve, reject) => (window.once('open', resolve), window.once('error', reject)))
  window.send(JSON.stringify({ type: 'chat.send', chatId, text }))
  await sleep(1500)
  window.close()
}

async function run(engine: BrowserType, name: string) {
  const { garage, read, key } = seed()
  let port = await freePort()
  let kothar = await startKothar(garage, port)
  const browser = await engine.launch()
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block' })
  // On a phone Return adds a line and Send sends (bench/phone/check.ts).
  await context.addCookies([{ name: DEVICE_COOKIE, value: read, url: `${PUBLIC}/`, secure: true, httpOnly: true, sameSite: 'Strict' }])
  await context.addInitScript((key) => localStorage.setItem('kothar.device', key), key)
  const net = await serveAsTailscale(context, () => port, { read, key })
  // In a chat, as a reload there opens; a launch opens Home.
  await context.addInitScript(() => sessionStorage.setItem('kothar.inChat', 'true'))
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => /ResizeObserver loop/.test(String(e)) || errors.push(String(e)))
  const box = page.locator('[data-composer] textarea')
  try {
    await page.goto(`${PUBLIC}/`)
    await box.waitFor({ timeout: 20_000 })
    expectThat((await until(() => connected(page), 10_000)) !== undefined, `${name}: the paired phone opens the app`)
    expectThat(awake.held === 1, `${name}: the computer is kept awake while the phone is connected (${awake.held})`)

    // Nothing may lie over the chat for a tap (the intro, the hover shield: chat.tsx holdHover).
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLElement>('[data-hover-shield]')].every((el) => getComputedStyle(el).pointerEvents === 'none'), null, { timeout: 20_000 })
    // The chat the phone shows: where its first message lands.
    await typeIn(page, 'hello from the phone')
    await send(page)
    await until(async () => userMessages(garage, 'hello from the phone') > 0, 10_000)
    const shownChat = Object.keys(sentWith(garage, 'hello from the phone'))[0]
    expectThat(!!shownChat, `${name}: the phone can send (${shownChat ?? 'nothing landed'})`)
    await sleep(2000)

    // 1. In front the whole time; the computer sleeps 70 s (past the core's cut of a silent socket), with a message
    //    sent on the computer meanwhile, and text typed on the phone.
    net.sleep()
    const sleptAt = Date.now()
    const noticed = await until(async () => !(await connected(page)), 45_000)
    expectThat(noticed !== undefined, `${name} in front: notices the computer is gone (after ${noticed === undefined ? 'never' : seconds(noticed)})`)
    await typeIn(page, 'typed while it slept')
    // The core's pings go unanswered: it cuts the socket (within two of its 30 s rounds) and lets go after its grace.
    const letGo = await until(async () => awake.held === 0, 100_000 - (Date.now() - sleptAt))
    expectThat(letGo !== undefined, `${name} in front: the computer is let go once the phone stops answering (${letGo === undefined ? 'never' : `${seconds(Date.now() - sleptAt)} after it slept`})`)
    net.wake()
    await sendFromComputer(port, shownChat ?? SPACE.id, 'sent on the computer meanwhile')
    const back = await until(() => connected(page), 40_000)
    expectThat(back !== undefined, `${name} in front: reconnects by itself ${back === undefined ? 'never' : `${seconds(back)} after waking`}`)
    expectThat(page.url() === `${PUBLIC}/`, `${name} in front: same address (${page.url()})`)
    expectThat((await box.inputValue()) === 'typed while it slept', `${name} in front: the unsent text is kept`)
    const shown = await until(async () => (await page.textContent('body'))!.includes('sent on the computer meanwhile'), 10_000)
    expectThat(shown !== undefined, `${name} in front: what arrived meanwhile is shown`)
    await send(page)
    await until(async () => userMessages(garage, 'typed while it slept') > 0, 10_000)
    await sleep(1000)
    expectThat(userMessages(garage, 'typed while it slept') === 1, `${name} in front: sent once (${userMessages(garage, 'typed while it slept')})`)

    // 2. In the background while it sleeps 40 s: nothing is asked while hidden, and it's back soon after it's shown.
    await until(() => connected(page), 10_000)
    await setHidden(page, true)
    net.sleep()
    const pipesBefore = net.pipes.length
    const pingsBefore = net.pipes.at(-1)!.phoneSent.filter((m) => m.includes('access.ping')).length
    await sleep(40_000)
    const asked = net.pipes.at(-1)!.phoneSent.filter((m) => m.includes('access.ping')).length - pingsBefore
    expectThat(asked === 0 && net.pipes.length === pipesBefore, `${name} hidden: asks nothing and opens nothing while hidden (${asked} asks)`)
    net.wake()
    await sleep(2000)
    const shownAt = Date.now()
    await setHidden(page, false)
    const backHidden = await until(() => connected(page), 30_000)
    expectThat(backHidden !== undefined, `${name} hidden: reconnects ${backHidden === undefined ? 'never' : `${seconds(Date.now() - shownAt)} after it's shown`}`)

    // 3. Kothar quit and opened again on the same main folder and port while the page is in front.
    await kothar.close(true)
    const downAt = Date.now()
    await sleep(3000)
    kothar = await startKothar(garage, port)
    const restarted = await until(() => connected(page), 30_000)
    expectThat(awake.held === 1, `${name} restart: the new core holds the computer awake for the phone (${awake.held})`)
    expectThat(restarted !== undefined, `${name} restart: reconnects by itself, still paired (${restarted === undefined ? 'never' : `${seconds(Date.now() - downAt - 3000)} after Kothar is back`})`)

    // 4. Opened fresh while the computer is out of reach: says so, then shows the app by itself once it's back.
    net.sleep()
    const fresh = await context.newPage()
    await fresh.goto(`${PUBLIC}/`)
    const said = await until(async () => (await fresh.textContent('body'))!.includes('Can’t reach your computer'), 20_000)
    expectThat(said !== undefined, `${name} fresh: says it can't reach the computer (after ${said === undefined ? 'never' : seconds(said)})`)
    net.wake()
    const appeared = await until(async () => (await fresh.locator('[data-composer] textarea').count()) > 0 && (await connected(fresh)), 30_000)
    expectThat(appeared !== undefined, `${name} fresh: shows the app by itself once it's awake (${appeared === undefined ? 'never' : `${seconds(appeared)} after waking`})`)
    await fresh.close()
    void port
  } catch (e) {
    expectThat(false, `${name}: ${String(e).split('\n')[0]}`)
    if (process.env.WAKE_SHOT) await page.screenshot({ path: `${process.env.WAKE_SHOT}-${name}.png` }).catch(() => {})
  }
  if (errors.length) expectThat(false, `${name}: page errors: ${errors.slice(0, 3).join(' | ')}`)
  net.pipes.forEach((p) => p.core.terminate())
  await browser.close()
  await kothar.close(true)
  rmSync(garage, { recursive: true, force: true })
  port = 0
}

const lock = await browserLock()
try {
  for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]] as const) {
    if (only && only !== name) continue
    await run(engine, name)
  }
} finally {
  await lock.release()
}
console.log(failures.length ? `\n${failures.length} failed` : '\nAll wake checks passed')
process.exit(failures.length ? 1 : 0)
