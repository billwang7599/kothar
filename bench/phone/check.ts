// Kothar on a phone, by touch: the window at 390×844 and 360×800 with touch emulated, in headless Chromium and WebKit.
// Opens a space from the list and goes back, sends, stops a running reply, approves a command, approves a plan, and
// checks that the page never scrolls sideways and the main controls take a 44 px finger. Fails (exit 1) on any miss.
// The core runs in this process with the fake engine and a throwaway main folder; no real engine or model is called.
// WebKit here is Playwright's build, not Safari on an iPhone: it catches layout and event differences, nothing more.
//
//   npm run build -w @kothar/ui && cd bench && node phone/check.ts
//   node phone/check.ts --shots <folder>     also saves a screenshot of each step
//   node phone/check.ts --only chromium      one browser
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, webkit, type BrowserType, type Page } from 'playwright'
import { browserLock } from '../../scripts/ci-lock.mjs'

const REPO = new URL('../../', import.meta.url)
const args = process.argv.slice(2)
const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : undefined
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : undefined
if (shots) mkdirSync(shots, { recursive: true })

// What the phone's index.html says (PHONE-CONNECT adds it there); put in here so this check doesn't depend on it.
const VIEWPORT = 'width=device-width, initial-scale=1, viewport-fit=cover'
const SPACE = { id: 'phonespace', name: 'Invoices' }
const OTHER = { id: 'phoneother', name: 'Recipes' }
const WIDE = 'export function renderInvoiceTable(rows: InvoiceRow[], options: { currency: string; locale: string; showTax: boolean }) { return rows }'

const words = (text: string) => text.split(/(?<= )/).map((w) => ({ type: 'text.delta', text: w }))
const reply = (text: string) => [...words(text), { type: 'text.completed', text }]
const SCRIPTS: Record<string, () => object[]> = {
  reply: () => reply('Done.'),
  slow: () => reply('A long reply that streams slowly, so there is time to stop it. '.repeat(80)),
  command: () => [
    { type: 'tool.started', toolId: 'c1', name: 'Bash', kind: 'shell', summary: 'npm run build', input: { command: 'npm run build' } },
    { type: 'permission', toolId: 'c1', name: 'Bash', kind: 'shell', summary: 'npm run build', command: 'npm run build', input: { command: 'npm run build' }, output: 'built' },
    ...reply('Built.'),
  ],
  plan: () => [
    { type: 'kothar', toolId: 'p1', tool: 'submit_plan', input: { goal: 'Format every amount with the reader’s currency.', files: ['src/invoices.ts'], steps: ['Add the formatter', 'Use it in the table', 'Test it'], risks: [], tests: 'npm test' } },
    { type: 'text.completed', text: 'Plan handed in.' },
  ],
}
const next = { script: 'reply' }

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })

async function startKothar() {
  const garage = mkdtempSync(join(tmpdir(), 'kothar-phone-'))
  mkdirSync(join(garage, 'work'), { recursive: true })
  const at = (n: number) => new Date(Date.parse('2026-12-01T00:00:00.000Z') + n * 1000).toISOString()
  ;[SPACE, OTHER].forEach((space, i) => {
    const dir = join(garage, 'chats', space.id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'chat.json'), JSON.stringify({ id: space.id, name: space.name, folders: [], files: [], engine: 'fake', archived: false, createdAt: at(0), order: i }))
    const text = `Here is the table code:\n\n\`\`\`ts\n${WIDE}\n\`\`\`\n\n| File | Lines | Added | Removed | Owner | Status | Notes |\n|---|---|---|---|---|---|---|\n| src/invoices/render-table.ts | 412 | 38 | 12 | frontend | changed | uses the new formatter everywhere |`
    const log = [
      { at: at(1), type: 'user.message', text: 'Show me the table code.' },
      { at: at(2), type: 'turn.started' },
      { at: at(3), type: 'text.completed', text },
      { at: at(4), type: 'turn.completed' },
    ]
    writeFileSync(join(dir, 'log.jsonl'), log.map((e) => JSON.stringify(e) + '\n').join(''))
  })
  const url = (path: string) => new URL(path, REPO).href
  const { startCore } = await import(url('packages/core/src/main.ts'))
  const { createFakeAdapter } = await import(url('packages/core/src/adapters/fake.ts'))
  // Fake engines start no process, so this machine claims a sandbox anywhere: Always ask works on a Linux box with no bwrap.
  const { sandboxingMachine } = await import(url('packages/core/src/adapters/test-machine.ts'))
  const { seedNewInstall } = await import(url('packages/core/src/chat-store.ts'))
  seedNewInstall(garage, 'always-ask')
  const settings = JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8'))
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ ...settings, gitMode: 'folder', setup: { done: true } }))
  const port = await freePort()
  const env = { PATH: process.env.PATH, HOME: garage, KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_ENGINE: 'fake', KOTHAR_TOKEN: 'phone', KOTHAR_PORT: String(port) }
  const script = () => {
    const name = next.script
    next.script = 'reply'
    return SCRIPTS[name]!()
  }
  const kothar = await startCore({ env, home: garage, uiDir: new URL('packages/ui/dist', REPO).pathname, machine: sandboxingMachine, adapters: [createFakeAdapter(script, 15, { kotharMcp: true })], startProfile: 'always-ask' })
  return {
    url: `${kothar.uiUrl}/#token=phone`,
    close: async () => {
      await kothar.close(true)
      rmSync(garage, { recursive: true, force: true })
    },
  }
}

const failures: string[] = []
const expectThat = (ok: boolean, what: string) => {
  if (!ok) failures.push(what)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
}

/** Nothing on the page scrolls sideways: the page itself, and no pane but code, tables and diffs (which scroll inside). */
const sideways = (page: Page) =>
  page.evaluate(() => {
    const s = document.scrollingElement!
    if (s.scrollWidth > s.clientWidth + 1) return `the page (${s.scrollWidth} > ${s.clientWidth})`
    const root = document.getElementById('root')!.getBoundingClientRect()
    if (root.right > innerWidth + 1) return `#root ends at ${Math.round(root.right)} past ${innerWidth}`
    // A pane that scrolls sideways itself: only code blocks, tables and diffs may (they scroll inside the column).
    for (const el of document.querySelectorAll<HTMLElement>('#root *')) {
      if (!/auto|scroll/.test(getComputedStyle(el).overflowX) || el.scrollWidth <= el.clientWidth + 1) continue
      if (el.closest('pre, table, .code-block, [data-diff], .cm-editor, [data-table-scroll]') || el.querySelector(':scope > table')) continue
      if (el.clientWidth < innerWidth / 2) continue
      return `${el.tagName}.${String(el.className).slice(0, 60)} ${el.scrollWidth} > ${el.clientWidth}`
    }
    return ''
  })

/** Whether a finger 20 px below the control's centre, still inside a 44 px square around it, lands on it. */
const takesFinger = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((el) => {
    const b = el.getBoundingClientRect()
    const x = b.x + b.width / 2
    for (const dy of [-19, 19]) {
      const at = document.elementFromPoint(x, b.y + b.height / 2 + dy)
      if (!at || !(at === el || el.contains(at))) return false
    }
    return true
  })

async function run(engine: BrowserType, name: string, size: { width: number; height: number }, url: string) {
  const browser = await engine.launch()
  const context = await browser.newContext({ viewport: size, hasTouch: true, isMobile: name === 'chromium' ? true : undefined, deviceScaleFactor: 2 })
  await context.addInitScript((content: string) => {
    const add = () => {
      if (document.querySelector('meta[name=viewport]')) return
      const meta = document.createElement('meta')
      meta.name = 'viewport'
      meta.content = content
      document.head.append(meta)
    }
    if (document.head) add()
    else document.addEventListener('DOMContentLoaded', add)
  }, VIEWPORT)
  const page = await context.newPage()
  const errors: string[] = []
  // WebKit reports a ResizeObserver that settles over two frames as an error; it's harmless and not Kothar's.
  page.on('pageerror', (e) => /ResizeObserver loop/.test(String(e)) || errors.push(String(e)))
  const tag = `${name} ${size.width}×${size.height}`
  const shot = (step: string) => (shots ? page.screenshot({ path: join(shots, `${name}-${size.width}-${step}.png`) }) : undefined)
  try {
    await page.goto(url)
    const box = page.locator('[data-composer] textarea')
    await box.waitFor()
    // The launch intro plays over the window first and hands off by itself: wait until the header takes touches.
    await page.waitForFunction(() => {
      const el = document.querySelector('button[aria-label="Spaces"]')
      if (!el) return false
      const b = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
    }, undefined, { timeout: 20_000 })
    expectThat((await sideways(page)) === '', `${tag}: nothing scrolls sideways at launch ${await sideways(page)}`)
    // The list: from the chat header's ‹, over the whole window.
    const back = page.locator('button[aria-label="Spaces"]')
    expectThat(await back.isVisible(), `${tag}: the chat header has a ‹ back to Spaces`)
    expectThat(await takesFinger(page, 'button[aria-label="Spaces"]'), `${tag}: ‹ Spaces takes a 44 px finger`)
    await back.tap()
    const sheet = page.locator('[role="dialog"][aria-label="Left sidebar"]')
    await sheet.waitFor()
    await page.waitForTimeout(400)
    const fills = await sheet.evaluate((el) => Math.round(el.getBoundingClientRect().width) >= innerWidth - 1)
    expectThat(fills, `${tag}: the list fills the window`)
    const row = page.locator(`[data-chat-id="${SPACE.id}"]`)
    expectThat(((await row.boundingBox())?.height ?? 0) >= 43, `${tag}: a space's row is 44 px tall`)
    await shot('1-list')
    await row.tap()
    await sheet.waitFor({ state: 'detached' })
    expectThat(await page.locator('[data-chat-header]').getByText(SPACE.name).isVisible(), `${tag}: opening a space closes the list and shows it`)
    expectThat((await sideways(page)) === '', `${tag}: wide code and a wide table scroll inside, not the page ${await sideways(page)}`)
    await shot('2-space')
    // Back again, and to the other space.
    await back.tap()
    await sheet.waitFor()
    await page.locator(`[data-chat-id="${OTHER.id}"]`).tap()
    await sheet.waitFor({ state: 'detached' })
    expectThat(await page.locator('[data-chat-header]').getByText(OTHER.name).isVisible(), `${tag}: back to the list and into another space`)

    // Send: the box is 16 px (no iOS zoom), Return adds a line, Send sends.
    expectThat((await box.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))) >= 16, `${tag}: the message box is at least 16 px, so iOS doesn't zoom in`)
    await box.tap()
    await box.fill('Hello from a phone')
    await page.keyboard.press('Enter')
    expectThat((await box.inputValue()) === 'Hello from a phone\n', `${tag}: Return on a touch keyboard adds a line`)
    expectThat(await takesFinger(page, '[data-send-or-stop]'), `${tag}: Send takes a 44 px finger`)
    await page.locator('[data-send-or-stop="send"]').tap()
    await page.getByRole('article').filter({ hasText: 'Hello from a phone' }).waitFor()
    expectThat((await box.inputValue()) === '', `${tag}: Send sends and empties the box`)
    await page.locator('[data-send-or-stop="send"]').waitFor()

    // Stop a running reply.
    next.script = 'slow'
    await box.fill('Write a long one')
    await page.locator('[data-send-or-stop="send"]').tap()
    const stop = page.locator('[data-send-or-stop="stop"]')
    await stop.waitFor()
    await page.waitForTimeout(1200)
    await stop.tap()
    await page.locator('[data-send-or-stop="send"]').waitFor({ timeout: 10_000 })
    expectThat(true, `${tag}: Stop stops a running reply`)
    await shot('3-stopped')

    // Approve a command.
    next.script = 'command'
    await box.fill('Build it')
    await page.locator('[data-send-or-stop="send"]').tap()
    const approve = page.getByRole('button', { name: 'Approve', exact: true }).last()
    await approve.waitFor()
    expectThat(((await approve.boundingBox())?.height ?? 0) >= 43, `${tag}: Approve is 44 px tall`)
    await shot('4-approve')
    await approve.tap()
    await page.getByText('Built.').waitFor()
    expectThat(true, `${tag}: Approve lets the command run`)

    // A photo, from Attach files… in the composer's ⋯ (a phone's box is too narrow for the paperclip beside it).
    const chooser = page.waitForEvent('filechooser', { timeout: 5_000 })
    await page.locator('[data-composer-more]').tap()
    await page.getByRole('menuitem', { name: /Attach files/ }).tap()
    const picker = await chooser
    // A 1×1 PNG, as the photo library would hand one over.
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
    await picker.setFiles({ name: 'photo.png', mimeType: 'image/png', buffer: png })
    await page.locator('[data-composer] img[alt="photo.png"]').waitFor()
    expectThat(true, `${tag}: a photo attaches from the ⋯ menu`)
    await shot('5-photo')
    await page.locator('[data-composer] button[aria-label="Remove photo.png"]').first().tap()

    // A plan, from Plan first in the composer's ⋯.
    await page.locator('[data-composer-more]').tap()
    await page.getByRole('menuitemcheckbox', { name: /Plan first/ }).tap()
    if (await page.getByRole('menu').isVisible().catch(() => false)) await page.keyboard.press('Escape')
    next.script = 'plan'
    await box.fill('Plan the currencies')
    await page.locator('[data-send-or-stop="send"]').tap()
    const planApprove = page.locator('[data-note-view]').last().getByRole('button', { name: 'Approve', exact: true })
    await planApprove.waitFor()
    await shot('6-plan')
    await planApprove.tap()
    await planApprove.waitFor({ state: 'detached', timeout: 10_000 })
    expectThat(true, `${tag}: a plan is approved by touch`)
    expectThat((await sideways(page)) === '', `${tag}: nothing scrolls sideways at the end ${await sideways(page)}`)
  } catch (e) {
    expectThat(false, `${tag}: ${String(e).split('\n')[0]}`)
    await shot('error')
  }
  if (errors.length) expectThat(false, `${tag}: page errors: ${errors.slice(0, 3).join(' | ')}`)
  await browser.close()
}

const lock = await browserLock()
try {
  for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]] as const) {
    if (only && only !== name) continue
    for (const size of [{ width: 390, height: 844 }, { width: 360, height: 800 }]) {
      const kothar = await startKothar()
      try {
        await run(engine, name, size, kothar.url)
      } finally {
        await kothar.close()
      }
    }
  }
} finally {
  await lock.release()
}
console.log(failures.length ? `\n${failures.length} failed` : '\nAll phone checks passed')
process.exit(failures.length ? 1 : 0)
