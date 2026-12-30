// Screenshots of Kothar by touch at phone and tablet sizes, light and dark, for looking at (not a pass/fail check:
// phone/check.ts is that). Each size gets: the space list, a chat with long replies, code, a table, a diff and tool
// rows (top and further down), the composer with the keyboard up (the window made shorter, as a visual viewport is),
// an approval, Settings → Appearance, the Inbox, the composer's ⋯ menu, and the pairing screen.
// The core runs in this process with the fake engine and a throwaway main folder; no real engine or model is called.
// WebKit here is Playwright's build, not Safari on an iPhone or iPad.
//
//   npm run build -w @kothar/ui && cd bench && node phone/shots.ts --out <folder>
//   node phone/shots.ts --out <folder> --only chromium --sizes 390x844,1180x820 --schemes light
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { chromium, webkit, type BrowserType, type Page } from 'playwright'
import { browserLock } from '../../scripts/ci-lock.mjs'

const REPO = new URL('../../', import.meta.url)
const DIST = new URL('packages/ui/dist/', REPO).pathname
const args = process.argv.slice(2)
const option = (name: string) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined)
const out = option('out') ?? 'phone-shots'
const only = option('only')
const SIZES = (option('sizes') ?? '390x844,360x800,844x390,744x1133,820x1180,1180x820,1366x1024')
  .split(',')
  .map((s) => s.split('x').map(Number) as [number, number])
const SCHEMES = (option('schemes') ?? 'light,dark').split(',') as ('light' | 'dark')[]
const MOUSE = args.includes('--mouse')
mkdirSync(out, { recursive: true })

const SPACE = { id: 'shotspace', name: 'Invoices and the new currency formatter' }
const OTHER = { id: 'shotother', name: 'Recipes' }
const SUB = { id: 'shotsub', name: 'Check rounding in every table' }
const WIDE = 'export function renderInvoiceTable(rows: InvoiceRow[], options: { currency: string; locale: string; showTax: boolean }) { return rows }'

const words = (text: string) => text.split(/(?<= )/).map((w) => ({ type: 'text.delta', text: w }))
const reply = (text: string) => [...words(text), { type: 'text.completed', text }]
const SCRIPTS: Record<string, () => object[]> = {
  reply: () => reply('Done.'),
  command: () => [
    { type: 'tool.started', toolId: 'c1', name: 'Bash', kind: 'shell', summary: 'npm run build', input: { command: 'npm run build' } },
    { type: 'permission', toolId: 'c1', name: 'Bash', kind: 'shell', summary: 'npm run build', command: 'npm run build', input: { command: 'npm run build' }, output: 'built' },
    ...reply('Built.'),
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

const LONG = `I went through every place an amount is shown. Most of them build the string by hand, so the currency and the
separators depend on whoever wrote that screen. Here is what changes:

## What changes

1. **One formatter** in \`src/money.ts\`, built on \`Intl.NumberFormat\`, cached per locale and currency.
2. The invoice table, the totals row and the PDF export all call it.
3. Rounding happens once, at the end, so a column of rounded lines still adds up to the total shown.

Run it with \`npm test\`:

\`\`\`
npm test -- src/invoices/render-table.test.ts --coverage --reporter=verbose
\`\`\`

Here is the table code:

\`\`\`ts
${WIDE}
\`\`\`

| File | Lines | Added | Removed | Owner | Status | Notes |
|---|---|---|---|---|---|---|
| src/invoices/render-table.ts | 412 | 38 | 12 | frontend | changed | uses the new formatter everywhere |
| src/money.ts | 64 | 64 | 0 | frontend | new | one cached Intl.NumberFormat per locale |

> The PDF export still rounds per line. I left it alone, since changing it moves totals on invoices already sent.

That's everything. The tests pass, and the totals on the three sample invoices are unchanged.`

async function startKothar() {
  const garage = mkdtempSync(join(tmpdir(), 'kothar-shots-'))
  mkdirSync(join(garage, 'work'), { recursive: true })
  let n = 0
  const at = () => new Date(Date.parse('2026-12-01T00:00:00.000Z') + ++n * 1000).toISOString()
  const lines = ['-  const total = rows.reduce((a, r) => a + round(r.amount), 0)', '+  const total = round(rows.reduce((a, r) => a + r.amount, 0))', '   return format(total, options)', '-  return `$${total.toFixed(2)}`', '+  return money(total, options.currency, options.locale)']
  const diffs = [{ path: 'src/invoices/render-table.ts', hunks: [{ oldStart: 40, newStart: 40, lines }], added: 2, removed: 2 }]
  ;[SPACE, OTHER].forEach((space, i) => {
    const dir = join(garage, 'chats', space.id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'chat.json'), JSON.stringify({ id: space.id, name: space.name, folders: [], files: [], engine: 'fake', archived: false, createdAt: at(), order: i }))
    const log = [
      { at: at(), type: 'user.message', text: 'Can you make every amount use the reader’s currency? The invoice table, the totals and the PDF all format money differently right now.' },
      { at: at(), type: 'turn.started' },
      { at: at(), type: 'tool.started', toolId: 's1', name: 'Bash', kind: 'shell', summary: 'rg -n "toFixed\\(2\\)" src', input: { command: 'rg -n "toFixed\\(2\\)" src' } },
      { at: at(), type: 'tool.completed', toolId: 's1', output: 'src/invoices/render-table.ts:44\nsrc/pdf/export.ts:91', isError: false },
      { at: at(), type: 'tool.started', toolId: 'r1', name: 'Read', kind: 'read', summary: 'src/invoices/render-table.ts', path: 'src/invoices/render-table.ts', input: { file_path: 'src/invoices/render-table.ts' } },
      { at: at(), type: 'tool.completed', toolId: 'r1', output: '…', isError: false },
      { at: at(), type: 'tool.started', toolId: 'e1', name: 'Edit', kind: 'edit', summary: diffs[0]!.path, path: diffs[0]!.path, input: { file_path: diffs[0]!.path }, diffs },
      { at: at(), type: 'tool.completed', toolId: 'e1', output: 'Edited', isError: false, diffs },
      { at: at(), type: 'text.completed', text: LONG },
      { at: at(), type: 'turn.completed' },
      { at: at(), type: 'user.message', text: 'Show me the table code again.' },
      { at: at(), type: 'turn.started' },
      { at: at(), type: 'text.completed', text: `Here it is:\n\n\`\`\`ts\n${WIDE}\n\`\`\`` },
      { at: at(), type: 'turn.completed' },
    ]
    writeFileSync(join(dir, 'log.jsonl'), log.map((e) => JSON.stringify(e) + '\n').join(''))
  })
  const sub = join(garage, 'chats', SUB.id)
  mkdirSync(sub, { recursive: true })
  writeFileSync(join(sub, 'chat.json'), JSON.stringify({ id: SUB.id, name: SUB.name, folders: [], files: [], engine: 'fake', archived: false, createdAt: at(), parentId: SPACE.id, worker: true }))
  writeFileSync(join(sub, 'log.jsonl'), '')
  const url = (path: string) => new URL(path, REPO).href
  const { startCore } = await import(url('packages/core/src/main.ts'))
  const { createFakeAdapter } = await import(url('packages/core/src/adapters/fake.ts'))
  const { sandboxingMachine } = await import(url('packages/core/src/adapters/test-machine.ts'))
  const { seedNewInstall } = await import(url('packages/core/src/settings-file.ts'))
  seedNewInstall(garage, 'always-ask')
  const settings = JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8'))
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ ...settings, gitMode: 'folder', setup: { done: true } }))
  const port = await freePort()
  const env = { PATH: process.env.PATH, HOME: garage, KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_ENGINE: 'fake', KOTHAR_TOKEN: 'shots', KOTHAR_PORT: String(port) }
  const script = () => {
    const name = next.script
    next.script = 'reply'
    return SCRIPTS[name]!()
  }
  const kothar = await startCore({ env, home: garage, uiDir: DIST, machine: sandboxingMachine, adapters: [createFakeAdapter(script, 15, { kotharMcp: true })], startProfile: 'always-ask' })
  return {
    url: `${kothar.uiUrl}/#token=shots`,
    close: async () => {
      await kothar.close(true)
      rmSync(garage, { recursive: true, force: true })
    },
  }
}

const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.json': 'application/json' }

/** The pairing screen: the built app served at an https address that isn't this computer, with GET /device saying 401. */
async function pairing(page: Page, file: (step: string) => string) {
  await page.route('https://phone.test/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/device') return route.fulfill({ status: 401, body: '' })
    const name = path === '/' ? 'index.html' : path.slice(1)
    try {
      return route.fulfill({ status: 200, contentType: TYPES[extname(name)] ?? 'application/octet-stream', body: readFileSync(join(DIST, name)) })
    } catch {
      return route.fulfill({ status: 404, body: '' })
    }
  })
  await page.goto('https://phone.test/')
  await page.locator('input').first().waitFor({ timeout: 15_000 }).catch(() => {})
  await page.waitForTimeout(500)
  await page.screenshot({ path: file('9-pairing') })
}

async function run(engine: BrowserType, name: string, [width, height]: [number, number], scheme: 'light' | 'dark') {
  const kothar = await startKothar()
  const browser = await engine.launch()
  const touch = !MOUSE
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch && name === 'chromium' ? true : undefined, deviceScaleFactor: 2, colorScheme: scheme })
  // Dark: the app follows the system scheme unless Settings picks one.
  // In a chat, as a reload there opens; a launch opens Home.
  await context.addInitScript(() => sessionStorage.setItem('kothar.inChat', 'true'))
  const page = await context.newPage()
  const tag = `${name}-${width}x${height}-${scheme}${MOUSE ? '-mouse' : ''}`
  const file = (step: string) => join(out, `${tag}-${step}.png`)
  const phone = touch && Math.min(width, height) < 600
  const tap = (sel: ReturnType<Page['locator']>) => (touch ? sel.tap() : sel.click())
  try {
    await page.goto(kothar.url)
    await page.locator('[data-composer] textarea').waitFor()
    await page.waitForTimeout(2500)
    // Open the long space.
    if (phone) {
      const back = page.locator('button[aria-label="Spaces"]')
      await back.waitFor()
      await tap(back)
      await page.locator('[role="dialog"][aria-label="Left sidebar"]').waitFor()
      await page.waitForTimeout(400)
      await page.screenshot({ path: file('1-list') })
    }
    const row = page.locator(`[data-chat-id="${SPACE.id}"]`).first()
    if (await row.isVisible().catch(() => false)) await tap(row)
    else {
      await tap(page.locator('button[aria-label="Left sidebar"]').first())
      await page.waitForTimeout(400)
      if (!phone) await page.screenshot({ path: file('1-list') })
      await tap(page.locator(`[data-chat-id="${SPACE.id}"]`).first())
    }
    await page.waitForTimeout(800)
    // The top of the long reply, then further down.
    await page.locator('[data-chat-header]').getByText(SPACE.name).first().waitFor()
    await page.evaluate(() => {
      const s = document.querySelector('[data-transcript-scroller]')
      if (s) s.scrollTop = 0
    })
    await page.waitForTimeout(500)
    if (!phone) await page.screenshot({ path: file('1-list') }).catch(() => {})
    await page.screenshot({ path: file('2-chat-top') })
    await page.locator('table').first().scrollIntoViewIfNeeded()
    await page.waitForTimeout(500)
    await page.screenshot({ path: file('3-chat-mid') })
    // An approval.
    const box = page.locator('[data-composer] textarea')
    next.script = 'command'
    await box.fill('Build it')
    await tap(page.locator('[data-send-or-stop="send"]'))
    const approve = page.getByRole('button', { name: 'Approve', exact: true }).last()
    await approve.waitFor()
    await page.waitForTimeout(500)
    await page.screenshot({ path: file('4-approval') })
    await tap(approve)
    await page.getByText('Built.').waitFor()
    // The composer's ⋯ menu (a wide box shows its items as buttons instead: then the model menu).
    const more = page.locator('[data-composer-more]')
    await tap((await more.isVisible()) ? more : page.locator('[data-composer] button').filter({ hasText: 'fake-small' }).first())
    await page.locator('[role="menu"], [role="listbox"]').first().waitFor()
    await page.waitForTimeout(300)
    await page.screenshot({ path: file('5-menu') })
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    // The keyboard up: a phone's keyboard takes about 40% of the height; the window is made that much shorter.
    await box.fill('A message typed on the phone, long enough to wrap onto a second line of the box')
    await box.focus()
    await page.setViewportSize({ width, height: Math.round(height * (width < height ? 0.58 : 0.45)) })
    await page.waitForTimeout(500)
    await page.screenshot({ path: file('6-keyboard') })
    await page.setViewportSize({ width, height })
    await box.fill('')
    await box.blur()
    await page.waitForTimeout(300)
    // Settings → Appearance.
    await page.keyboard.press('Escape')
    await page.evaluate(() => {
      location.hash = location.hash.replace(/&?settings[^&]*/, '')
    })
    const settings = page.getByRole('button', { name: 'Settings', exact: true }).last()
    if (!(await settings.isVisible().catch(() => false))) {
      await tap(page.locator('button[aria-label="Spaces"], button[aria-label="Left sidebar"]').first())
      await page.waitForTimeout(400)
    }
    await tap(page.getByRole('button', { name: 'Settings', exact: true }).last())
    await page.locator('[data-popup]').waitFor()
    await page.waitForTimeout(400)
    await page.screenshot({ path: file('7-settings') })
    const appearance = page.locator('[data-popup]').getByRole('button', { name: /^Appearance/ }).or(page.locator('[data-popup]').getByRole('link', { name: /^Appearance/ })).or(page.locator('[data-popup]').getByRole('tab', { name: /^Appearance/ })).first()
    if (await appearance.isVisible().catch(() => false)) {
      await tap(appearance)
      await page.waitForTimeout(400)
      await page.screenshot({ path: file('7b-appearance') })
    }
    await tap(page.locator('[data-popup] button[aria-label="Close Settings"]'))
    await page.locator('[data-popup]').waitFor({ state: 'detached' })
    // The Inbox.
    const inbox = page.getByRole('button', { name: /^Inbox/ }).first()
    if (!(await inbox.isVisible().catch(() => false))) {
      await tap(page.locator('button[aria-label="Spaces"], button[aria-label="Left sidebar"]').first())
      await page.waitForTimeout(400)
    }
    await tap(page.getByRole('button', { name: /^Inbox/ }).first())
    await page.locator('[data-inbox-view]').waitFor()
    await page.waitForTimeout(400)
    await page.screenshot({ path: file('8-inbox') })
    const wide = await page.evaluate(() => document.scrollingElement!.scrollWidth > innerWidth + 1)
    if (wide) console.log(`${tag}: THE PAGE SCROLLS SIDEWAYS`)
  } catch (e) {
    console.log(`${tag}: ${String(e).split('\n')[0]}`)
    await page.screenshot({ path: file('error') }).catch(() => {})
  }
  await kothar.close()
  if (touch && scheme === 'light') {
    const pairPage = await context.newPage()
    await pairing(pairPage, file).catch((e) => console.log(`${tag} pairing: ${String(e).split('\n')[0]}`))
  }
  await browser.close()
  console.log(`${tag} done`)
}

const lock = await browserLock()
try {
  for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]] as const) {
    if (only ? only !== name : name !== 'chromium') continue
    for (const size of SIZES) for (const scheme of SCHEMES) await run(engine, name, size, scheme)
  }
} finally {
  await lock.release()
}
process.exit(0)
