// Scrollbar check: every bar is out of sight at rest, shows only while the user scrolls its box, and moves nothing
// (packages/ui/src/scrollbars.ts), in Chromium, WebKit and Firefox with bars that take room, as on a Mac with a mouse.
//
// Runs the core with the fake engine and a throwaway main folder, then scrolls the chat, the sidebar, Settings and a
// code block by wheel, keys and a dragged thumb, reading the pixels where the bar is. It also follows a streaming reply
// and moves the view by itself (the ↓ button, another space), where no bar may show.
//
// Firefox draws bars that take room only with a display, so under Xvfb: without one it floats them, and their pixels
// aren't read. Playwright's WebKit always floats its own; the app's inset ones (scroll-inset) take room there.
//
//   npm run build -w @kothar/ui
//   xvfb-run -a node scripts/check-scrollbars.mjs [ui dist] [--browsers chromium,webkit,firefox] [--shots <dir>]
//     [--scheme light] [--shots-only]   (--shots-only: just pictures, to compare with a build that has no such rule)
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { browserLock } from './ci-lock.mjs'

const args = process.argv.slice(2)
const flag = (name) => args.includes(`--${name}`) && !!args.splice(args.indexOf(`--${name}`), 1)
const option = (name, fallback) => (args.includes(`--${name}`) ? args.splice(args.indexOf(`--${name}`), 2)[1] : fallback)
const shotsOnly = flag('shots-only')
const shots = option('shots')
const scheme = option('scheme', 'dark')
const browsers = option('browsers', 'chromium,webkit,firefox').split(',')
const root = resolve(import.meta.dirname, '..')
const dist = resolve(args[0] ?? join(root, 'packages/ui/dist'))
if (!existsSync(join(dist, 'index.html'))) {
  console.error(`No built window in ${dist}: run npm run build -w @kothar/ui, or pass the folder.`)
  process.exit(2)
}
if (shots) mkdirSync(shots, { recursive: true })
const playwright = createRequire(`${process.env.NODE_PATH ?? join(root, 'bench/node_modules')}/`)('playwright')
const load = (path) => import(pathToFileURL(join(root, path)).href)
const { seed } = await load('bench/perf/seed.ts')
const { startCore } = await load('packages/core/src/main.ts')
const { createFakeAdapter } = await load('packages/core/src/adapters/fake.ts')
const { seedNewInstall } = await load('packages/core/src/settings-file.ts')

const freePort = () =>
  new Promise((done, failed) => {
    const server = createServer()
    server.once('error', failed)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => done(port))
    })
  })

const reply = 'It keeps going, a line at a time, so the chat follows it down. '.repeat(60).split(/(?<= )/)
const script = [...reply.map((text) => ({ type: 'text.delta', text })), { type: 'text.completed', text: reply.join('') }]
async function start() {
  const garage = mkdtempSync(join(tmpdir(), 'kothar-scrollbars-'))
  // Enough spaces that the sidebar scrolls.
  seed(garage, Array.from({ length: 40 }, (_, i) => ({ id: `bars${String(i).padStart(4, '0')}`, name: i ? `Space ${i}` : 'Long chat', turns: i < 2 ? 40 : 0 })))
  // A line of code far wider than the chat, at its end.
  const code = Array.from({ length: 12 }, (_, i) => `const line${i} = [${Array.from({ length: 40 }, (_, n) => n * i).join(', ')}]`).join('\n')
  // Dated now, so its space is first in the sidebar.
  const at = new Date().toISOString()
  const log = [{ type: 'user.message', text: 'Show me some wide code' }, { type: 'turn.started' }, { type: 'text.completed', text: `Here it is.\n\n\`\`\`ts\n${code}\n\`\`\`` }, { type: 'turn.completed' }]
  writeFileSync(join(garage, 'chats/bars0000/log.jsonl'), log.map((l) => JSON.stringify({ at, ...l }) + '\n').join(''), { flag: 'a' })
  seedNewInstall(garage, 'allow-all')
  const file = join(garage, 'settings.json')
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), gitMode: 'folder', setup: { done: true }, extensions: { memory: { enabled: false } } }))
  const env = { PATH: process.env.PATH, HOME: garage, KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_ENGINE: 'fake', KOTHAR_TOKEN: 'sb', KOTHAR_PORT: String(await freePort()) }
  const core = await startCore({ env, home: garage, uiDir: dist, adapters: [createFakeAdapter(script, 12)], startProfile: 'allow-all' })
  return { url: core.uiUrl, close: async () => (await core.close(true), rmSync(garage, { recursive: true, force: true })) }
}

const CHAT = '[data-transcript-scroller]'
const SIDEBAR = 'nav[data-reorder]'
const failures = []

async function check(name) {
  const kothar = await start()
  const headed = name === 'firefox' && !!process.env.DISPLAY
  const browser = await playwright[name].launch({
    ...(name === 'chromium' && { ignoreDefaultArgs: ['--hide-scrollbars'] }),
    ...(name === 'firefox' && { headless: !headed, firefoxUserPrefs: { 'widget.gtk.overlay-scrollbars.enabled': false } }),
  })
  const fail = (what) => failures.push(`${name}: ${what}`)
  const expect = (ok, what) => (ok ? console.log(`  ✓ ${name}: ${what}`) : (console.log(`  ✗ ${name}: ${what}`), fail(what)))
  try {
    const context = await browser.newContext({ viewport: { width: 1100, height: 760 }, colorScheme: scheme })
    await context.addInitScript(() => {
      try {
        sessionStorage.setItem('kothar.intro.played', 'true')
        sessionStorage.setItem('kothar.inChat', 'true')
      } catch {
        // A sandboxed frame has no storage.
      }
      // Every box that got the mark, with when it came and went and when it last scrolled.
      window.marks = []
      window.scrolledAt = 0
      window.kindOf = (e) => (e.matches('[data-transcript-scroller]') ? 'chat' : e.matches('nav[data-reorder]') ? 'sidebar' : e.tagName === 'PRE' ? 'code' : e.closest('[role=dialog]') ? 'dialog' : e.className)
      addEventListener('scroll', () => (window.scrolledAt = performance.now()), { capture: true, passive: true })
      new MutationObserver((all) => {
        for (const { target } of all) window.marks.push({ box: window.kindOf(target), on: target.hasAttribute('data-scrolling'), at: performance.now(), sinceScroll: performance.now() - window.scrolledAt })
      }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-scrolling'] })
    })
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    await page.goto(`${kothar.url}/#token=sb`)
    await page.getByText('Long chat', { exact: true }).first().click({ timeout: 20000 })
    await page.locator('[data-feed-article]').first().waitFor()
    await page.waitForFunction((sel) => { const l = document.querySelector(sel); return l.scrollHeight - l.clientHeight - l.scrollTop <= 1 && !!document.querySelector('pre code span[class]') }, CHAT)
    await page.waitForTimeout(500)

    const shot = async (label) => shots && (await page.screenshot({ path: join(shots, `${label}-${scheme}-${name}.png`) }))
    const marked = () => page.evaluate(() => [...document.querySelectorAll('[data-scrolling]')].map(window.kindOf))
    const isMarked = async (what) => {
      const now = JSON.stringify(await marked())
      if (now !== JSON.stringify([what])) console.log(`    ${name}: marked ${now}; lately ${JSON.stringify((await marks()).slice(-4))}`)
      return now === JSON.stringify([what])
    }
    /** The bars that came since `clear`, not those there now: on a busy computer one can be gone again before it's asked. */
    const showed = async (what) => {
      const came = [...new Set((await marks()).filter((m) => m.on).map((m) => m.box))]
      if (came.join() !== what) console.log(`    ${name}: bars that came: ${JSON.stringify(came)}`)
      return came.join() === what
    }
    const gone = () => page.waitForFunction(() => !document.querySelector('[data-scrolling]'), null, { timeout: 4000 }).then(() => true, () => false)
    const clear = () => page.evaluate(() => void (window.marks = []))
    const marks = () => page.evaluate(() => window.marks)
    /** How wide the bar's room is (0: it floats), and how many colours are drawn there: 1 is nothing but the background. */
    const strip = async (sel) => {
      const at = await page.locator(sel).last().evaluate((el) => {
        const r = el.getBoundingClientRect()
        const both = getComputedStyle(el).scrollbarGutter.includes('both')
        const room = (el.offsetWidth - el.clientWidth - parseFloat(getComputedStyle(el).borderLeftWidth) - parseFloat(getComputedStyle(el).borderRightWidth)) / (both ? 2 : 1)
        return { room, x: r.right - room, y: r.top + 60, height: r.height - 120 }
      })
      if (at.room < 3) return { room: 0 }
      const png = await page.screenshot({ clip: { x: at.x + 1, y: at.y, width: at.room - 2, height: at.height } })
      const colours = await page.evaluate(async (data) => {
        const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob())
        const canvas = new OffscreenCanvas(image.width, image.height).getContext('2d')
        canvas.drawImage(image, 0, 0)
        const px = canvas.getImageData(0, 0, image.width, image.height).data
        const seen = new Set()
        // The middle column: the bar runs down it.
        for (let y = 0; y < image.height; y++) { const i = (y * image.width + (image.width >> 1)) * 4; seen.add([px[i] >> 2, px[i + 1] >> 2, px[i + 2] >> 2].join()) }
        return seen.size
      }, png.toString('base64'))
      return { room: at.room, colours }
    }
    const place = () => page.evaluate(([chat]) => [document.querySelector(`${chat} [role=feed]`), document.querySelector('[data-composer]'), document.querySelector('nav[data-reorder] [data-glide-row]')].map((e) => { const r = e?.getBoundingClientRect(); return r && [r.left, r.width] }).join(' | '), [CHAT])
    const over = async (sel) => {
      const b = await page.locator(sel).last().boundingBox()
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
    }
    const wheel = async (sel, dy = -240, dx = 0) => {
      await over(sel)
      for (let i = 0; i < 3; i++) await page.mouse.wheel(dx, dy / 3)
      await page.waitForTimeout(250)
    }
    /**
     * Scrolls, then reads which bars came and the pixels. A bar goes a second after the scroll, and a busy computer can
     * take that long over the picture: gone by its end, the picture says nothing, so again, a little further.
     */
    const seen = async (what, sel, dy) => {
      for (let tries = 1; ; tries++) {
        await gone()
        await clear()
        await wheel(sel, tries === 1 ? dy : Math.sign(dy) * 60)
        const drawn = await strip(sel)
        if (tries === 4 || (await marked()).length) return { alone: await showed(what), drawn }
      }
    }
    const bar = (s) => (s.room ? `, ${s.room}px of room` : ', floating here: pixels not read')

    await shot('chat-rest')
    if (shotsOnly) {
      await wheel(CHAT, -900)
      await shot('chat-scrolling')
      await wheel(SIDEBAR, 300)
      await shot('sidebar-scrolling')
    } else {
      const before = await place()
      const rest = await strip(CHAT)
      expect((await marked()).length === 0 && (await marks()).length === 0, 'opening a chat at its end shows no bar')
      expect(!rest.room || rest.colours === 1, `chat: nothing drawn at rest${bar(rest)}`)
      expect(await page.locator(CHAT).evaluate((e) => /rgba\(0, 0, 0, 0\) rgba\(0, 0, 0, 0\)|transparent transparent/.test(getComputedStyle(e).scrollbarColor)), 'chat: its bar is clear at rest')

      const { alone, drawn: on } = await seen('chat', CHAT, -900)
      await shot('chat-scrolling')
      expect(alone, 'chat: a wheel shows its bar alone')
      expect(!on.room || on.colours > 1, `chat: the bar is drawn${bar(on)}`)
      expect(before === (await place()), 'chat: nothing moved as it came')
      expect(await gone(), 'chat: the bar goes')
      const after = (await marks()).findLast((m) => !m.on)
      expect(after && after.sinceScroll > 950 && after.sinceScroll < 1700, `chat: about a second after the last scroll (${Math.round(after?.sinceScroll)} ms)`)
      const off = await strip(CHAT)
      expect(!off.room || off.colours === 1, 'chat: nothing drawn after')
      expect(before === (await place()), 'chat: nothing moved as it went')

      // In the margin beside the messages: nothing there takes the click or focus.
      const beside = await page.locator(CHAT).boundingBox()
      await page.mouse.click(beside.x + 24, beside.y + 200)
      await clear()
      await page.keyboard.press('PageUp')
      await page.waitForTimeout(200)
      expect(await showed('chat'), 'chat: PageUp after a click in it shows its bar')
      await gone()

      if (rest.room) {
        const thumb = await page.locator(CHAT).evaluate((l, room) => {
          const r = l.getBoundingClientRect()
          const length = Math.max(20, (l.clientHeight * l.clientHeight) / l.scrollHeight)
          return { x: r.right - room / 2, y: r.top + (l.scrollTop / (l.scrollHeight - l.clientHeight)) * (l.clientHeight - length) + length / 2 }
        }, rest.room)
        await wheel(CHAT, 1)
        await page.mouse.move(thumb.x, thumb.y)
        await page.mouse.down()
        for (let i = 1; i <= 5; i++) await page.mouse.move(thumb.x, thumb.y - 8 * i)
        const from = await page.locator(CHAT).evaluate((l) => l.scrollTop)
        await page.waitForTimeout(1800)
        expect(await isMarked('chat'), 'chat: a thumb held still for 1.8 s keeps its bar')
        for (let i = 6; i <= 10; i++) await page.mouse.move(thumb.x - 60, thumb.y - 8 * i)
        await page.waitForTimeout(300)
        expect((await page.locator(CHAT).evaluate((l) => l.scrollTop)) < from, 'chat: and still drags')
        await page.mouse.up()
        expect(await gone(), 'chat: let go of away from the bar, it goes')
        await wheel(CHAT, -100)
        await page.mouse.move(thumb.x, 300)
        await page.waitForTimeout(1800)
        expect(await isMarked('chat'), 'chat: the pointer resting on the bar keeps it')
        await page.mouse.move(thumb.x - 200, 300)
        expect(await gone(), 'chat: and moving off lets it go')
      }

      await clear()
      const down = page.getByRole('button', { name: 'Scroll to bottom' })
      if (await down.count()) {
        await down.click()
        await page.waitForTimeout(900)
        expect((await marks()).length === 0, 'the ↓ button shows no bar')
      } else console.log(`  - ${name}: no ↓ button found`)
      await page.getByText('Space 1', { exact: true }).first().click()
      await page.waitForTimeout(500)
      await page.getByText('Long chat', { exact: true }).first().click()
      await page.waitForTimeout(500)
      expect((await marks()).length === 0, 'going to another space and back shows no bar')

      await page.locator('[data-composer] textarea').fill('Write something long')
      await page.keyboard.press('Enter')
      await page.waitForFunction(() => document.body.innerText.includes('It keeps going'), null, { timeout: 10000 })
      const at = await page.locator(CHAT).evaluate((l) => l.scrollHeight)
      await page.locator('[data-composer] textarea').pressSequentially('typing the next one meanwhile ', { delay: 60 })
      await page.waitForFunction(([sel, was]) => document.querySelector(sel).scrollHeight > was + 100, [CHAT, at], { timeout: 15000 })
      await page.waitForTimeout(1500)
      expect((await marks()).length === 0, 'a chat following its reply, while the next message is typed, shows no bar')
      await page.locator('[data-composer] textarea').fill('')

      const side = await strip(SIDEBAR)
      expect(!side.room || side.colours === 1, `sidebar: nothing drawn at rest${bar(side)}`)
      const { alone: sideAlone, drawn: sideOn } = await seen('sidebar', SIDEBAR, 300)
      await shot('sidebar-scrolling')
      expect(sideAlone, 'sidebar: a wheel shows its bar alone')
      expect(!sideOn.room || sideOn.colours > 1, 'sidebar: the bar is drawn')
      expect(before === (await place()), 'sidebar: nothing moved')
      await gone()
      expect((await strip(SIDEBAR)).colours !== 2, 'sidebar: nothing drawn after')
    }

    // Wide code: back to its place, then sideways over it.
    await page.locator('[data-feed-article] pre, [data-item-kind] pre').filter({ hasText: 'const line11' }).first().evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await page.waitForTimeout(600)
    await shot('code-rest')
    const pre = page.locator('pre').filter({ hasText: 'const line11' }).first()
    const b = await pre.boundingBox()
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
    await page.waitForTimeout(300)
    await gone()
    await clear()
    for (let i = 0; i < 3; i++) await page.mouse.wheel(60, 0)
    await page.waitForTimeout(300)
    if (!shotsOnly) expect(await showed('code'), 'code: a sideways wheel shows its bar alone')
    await shot('code-scrolling')

    for (const [label, keys, sel] of [['settings', 'Control+,', '[role=dialog] .scroll-inset'], ['marketplace', 'Alt+Shift+X', '[role=dialog] .scroll-inset']]) {
      await page.locator('[data-composer] textarea').click()
      await page.keyboard.press(keys)
      await page.locator('[role=dialog]').first().waitFor({ timeout: 8000 })
      // Settings' first page fits the window until its More is open.
      await page.locator('[data-popup="settings"] [role="tabpanel"] details').evaluateAll((folds) => folds.forEach((fold) => (fold.open = true)))
      await page.waitForTimeout(1200)
      await page.mouse.move(5, 5)
      await shot(`${label}-rest`)
      // The box that has something to scroll.
      const box = await page.locator(sel).evaluateAll((all) => all.findLastIndex((e) => e.scrollHeight > e.clientHeight + 20))
      if (box < 0) console.log(`  - ${name}: ${label} has nothing to scroll here`)
      else {
        const target = `${sel} >> nth=${box}`
        if (!shotsOnly) expect((await strip(target)).colours === 1 || !(await strip(target)).room, `${label}: nothing drawn at rest`)
        if (shotsOnly) await wheel(target, 300)
        else {
          const { alone, drawn: s } = await seen('dialog', target, 300)
          expect(alone, `${label}: a wheel shows its bar alone`)
          expect(!s.room || s.colours > 1, `${label}: the bar is drawn${bar(s)}`)
        }
        await shot(`${label}-scrolling`)
      }
      await page.keyboard.press('Escape')
      await page.waitForTimeout(400)
    }

    if (!shotsOnly) {
      const color = (sel) => page.evaluate((s) => getComputedStyle(document.querySelector(s)).scrollbarColor, sel)
      const isClear = (c) => /rgba\(0, 0, 0, 0\) rgba|transparent transparent/.test(c)
      if (name === 'chromium') {
        await page.emulateMedia({ contrast: 'more' })
        expect(!isClear(await color(CHAT)), 'more contrast keeps bars in sight')
        await page.emulateMedia({ contrast: 'no-preference', forcedColors: 'active' })
        expect(!isClear(await color(CHAT)), 'forced colours keep bars in sight')
        await page.emulateMedia({ forcedColors: 'none' })
      }
      // A themed extension page: the kit alone, on a page of its own.
      const kit = await context.newPage()
      await kit.goto(`${kothar.url}/frame/kothar.js`)
      const source = await kit.evaluate(() => fetch('/frame/kothar.js').then((r) => r.text()))
      await kit.goto('about:blank')
      await kit.setContent('<style>:root{--k-border:#888}</style><div id="box" style="height:200px;overflow:auto"><div style="height:900px">inside</div></div><div style="height:2000px">page</div>')
      await kit.addScriptTag({ content: source })
      const kitColors = () => kit.evaluate(() => [document.documentElement, document.querySelector('#box')].map((e) => /136, 136, 136/.test(getComputedStyle(e).scrollbarColor)).join())
      expect((await kitColors()) === 'false,false', "an extension's page: bars clear at rest")
      await kit.mouse.move(100, 100)
      await kit.mouse.wheel(0, 50)
      await kit.waitForTimeout(250)
      expect((await kitColors()) === 'false,true', "an extension's page: the box scrolled shows its bar alone")
      await kit.mouse.move(100, 500)
      await kit.mouse.wheel(0, 50)
      await kit.waitForTimeout(250)
      expect((await kitColors()) === 'true,false', "an extension's page: its own scroll shows the page's bar alone")
      await kit.close()
    }
  } catch (error) {
    fail(String(error.message ?? error).split('\n').slice(0, 3).join(' '))
  } finally {
    await browser.close()
    await kothar.close()
  }
}

const lock = await browserLock()
await Promise.all(browsers.map(check))
await lock.release()
console.log(failures.length ? `\n${failures.length} failed:\n${failures.map((f) => `  ${f}`).join('\n')}` : '\nScrollbars: all fine.')
process.exit(failures.length ? 1 : 0)
