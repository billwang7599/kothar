// Kothar on a phone, by touch: the window at 390×844, 360×800 and 844×390 (on its side) with touch emulated, in
// headless Chromium and WebKit. Opens a space from the list and goes back, sends, stops a running reply, approves a
// command, approves a plan, opens Settings and the Inbox, and checks that the page never scrolls sideways, reading text
// is 16 px and no text is under 12, the main controls take a 44 px finger, no control's finger area covers a neighbour
// (fairFingers), every control on every screen takes 44 px with none overlapping (sizes.ts), code blocks' buttons never sit on the code, and popups fill the window with only their ✕. Fails
// (exit 1) on any miss.
// The core runs in this process with the fake engine and a throwaway main folder; no real engine or model is called.
// WebKit here is Playwright's build, not Safari on an iPhone: it catches layout and event differences, nothing more.
//
//   npm run build -w @kothar/ui && cd bench && node phone/check.ts
//   node phone/check.ts --shots <folder>     also saves a screenshot of each step
//   node phone/check.ts --only chromium      one browser
//   node phone/check.ts --size 390           one window width, so the sizes can run side by side
//   node phone/check.ts --part keyboard      one part: main, keyboard, swipe, sizes, pictures, returns or names
//   node phone/check.ts --part returns --returns 30   goes back to each chat 30 times rather than 5
//   node phone/check.ts --part sizes --dark         the sizes part's screenshots in the dark
//   node phone/check.ts --part sizes --text 22      the sizes part at that Font size
//   node phone/check.ts --part sizes --sizes-out <file>   also writes every control's size, as JSON
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, webkit, type BrowserType, type Locator, type Page } from 'playwright'
import { browserLock } from '../../scripts/ci-lock.mjs'
import { checkComposer } from './composer.ts'
import { FAKE_KEYBOARD, keyboardPass } from './keyboard.ts'
import { picturesPass, png } from './pictures.ts'
import { chatNames, marketNames, NAMES_SIZES, NAMES_SPACE, namesMessages, namesQuestion, seedNames, settingsNames } from './names.ts'
import { returnsPass, seedReturns, withoutToken } from './returns.ts'
import { atRest, SIZES_GROUPS, sizesPass, smallIcon, tooSmall, type SizesGroup } from './sizes.ts'
import { swipePass } from './swipes.ts'

const REPO = new URL('../../', import.meta.url)
const args = process.argv.slice(2)
const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : undefined
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : undefined
const width = args.includes('--size') ? Number(args[args.indexOf('--size') + 1]) : undefined
const part = args.includes('--part') ? args[args.indexOf('--part') + 1] : undefined
const returns = args.includes('--returns') ? Number(args[args.indexOf('--returns') + 1]) : 5
const dark = args.includes('--dark')
const textSize = args.includes('--text') ? args[args.indexOf('--text') + 1] : undefined
const sizesOut = args.includes('--sizes-out') ? args[args.indexOf('--sizes-out') + 1] : undefined
if (shots) mkdirSync(shots, { recursive: true })

const SPACE = { id: 'phonespace', name: 'Invoices' }
const OTHER = { id: 'phoneother', name: 'Recipes' }
const PICTURES = { id: 'phonepictures', name: 'Charts' }
const WIDE = 'export function renderInvoiceTable(rows: InvoiceRow[], options: { currency: string; locale: string; showTax: boolean }) { return rows }'
const SUB = { id: 'phonesub', name: 'Check rounding' }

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
  question: () => [
    { type: 'question', toolId: 'q1', questions: [{ question: 'Which currency first?', header: 'Currency', options: [{ label: 'Euro', description: 'Most readers' }, { label: 'Dollar', description: 'The old default' }], multiSelect: false }] },
    ...reply('Going with that.'),
  ],
  plan: () => [
    { type: 'kothar', toolId: 'p1', tool: 'submit_plan', input: { goal: 'Format every amount with the reader’s currency.', files: ['src/invoices.ts'], steps: ['Add the formatter', 'Use it in the table', 'Test it'], risks: [], tests: 'npm test' } },
    { type: 'text.completed', text: 'Plan handed in.' },
  ],
  names: namesQuestion,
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

/** accounts: two on the engine, one with its usage limits known, so the header shows the ring and the account's button.
 *  pictures: one more space, whose replies end with a picture. returns: two more, ending with what grows as it loads.
 *  names: one more, whose name is one long word, on an engine that steers. */
async function startKothar({ accounts = false, pictures = false, returns = false, names = false } = {}) {
  const garage = mkdtempSync(join(tmpdir(), 'kothar-phone-'))
  mkdirSync(join(garage, 'work'), { recursive: true })
  if (accounts) {
    mkdirSync(join(garage, 'accounts/fake/default'), { recursive: true })
    mkdirSync(join(garage, 'accounts/fake/second'), { recursive: true })
    writeFileSync(join(garage, 'accounts/fake.json'), JSON.stringify({ active: 'default', accounts: [{ id: 'second', kind: 'login', label: 'second@fake.test' }] }))
    writeFileSync(join(garage, 'accounts/fake/default/usage.json'), JSON.stringify({ at: new Date().toISOString(), windows: [{ kind: 'short', usedFraction: 0.4, resetsAt: new Date(Date.now() + 3 * 3_600_000).toISOString() }] }))
  }
  const at = (n: number) => new Date(Date.parse('2026-12-01T00:00:00.000Z') + n * 1000).toISOString()
  ;[SPACE, OTHER].forEach((space, i) => {
    const dir = join(garage, 'chats', space.id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'chat.json'), JSON.stringify({ id: space.id, name: space.name, folders: [], files: [], engine: 'fake', archived: false, createdAt: at(0), order: i }))
    const text = `Run it with \`npm test\`:\n\n\`\`\`\nnpm test -- src/invoices/render-table.test.ts --coverage --reporter=verbose\n\`\`\`\n\nHere is the table code:\n\n\`\`\`ts\n${WIDE}\n\`\`\`\n\n| File | Lines | Added | Removed | Owner | Status | Notes |\n|---|---|---|---|---|---|---|\n| src/invoices/render-table.ts | 412 | 38 | 12 | frontend | changed | uses the new formatter everywhere |`
    const log = [
      { at: at(1), type: 'user.message', text: 'Show me the table code.' },
      { at: at(2), type: 'turn.started' },
      { at: at(3), type: 'text.completed', text },
      { at: at(4), type: 'turn.completed' },
    ]
    writeFileSync(join(dir, 'log.jsonl'), log.map((e) => JSON.stringify(e) + '\n').join(''))
  })
  if (pictures) {
    const dir = join(garage, 'chats', PICTURES.id)
    mkdirSync(dir, { recursive: true })
    const picture = join(garage, 'work', 'chart.png')
    writeFileSync(picture, png(600, 560))
    // A tool result's pictures, over the first reply: one smaller than its thumbnail, one wider than it's tall.
    const thumbs = ([[16, 16], [200, 100]] as const).map(([w, h]) => {
      const path = join(garage, 'work', `thumb-${w}.png`)
      writeFileSync(path, png(w, h))
      return { path, mimeType: 'image/png' }
    })
    writeFileSync(join(dir, 'chat.json'), JSON.stringify({ id: PICTURES.id, name: PICTURES.name, folders: [join(garage, 'work')], files: [], engine: 'fake', archived: false, createdAt: at(0), order: 2 }))
    const log = [1, 2].flatMap((n) => [
      { at: at(n * 4), type: 'user.message', text: 'How did it go?' },
      { at: at(n * 4 + 1), type: 'turn.started' },
      ...(n === 1
        ? [
            { at: at(n * 4 + 1), type: 'tool.started', toolId: 'look', name: 'Look', kind: 'other', summary: 'Look at the page', input: {} },
            { at: at(n * 4 + 1), type: 'tool.completed', toolId: 'look', output: 'Two pictures', isError: false, images: thumbs },
          ]
        : []),
      { at: at(n * 4 + 2), type: 'text.completed', text: `${'It went well, and there is more to say about it. '.repeat(12)}\n\n![Chart](${picture})\n\nThat is all of it.` },
      { at: at(n * 4 + 3), type: 'turn.completed' },
    ])
    writeFileSync(join(dir, 'log.jsonl'), log.map((e) => JSON.stringify(e) + '\n').join(''))
  }
  if (returns) seedReturns(garage, at)
  if (names) seedNames(garage, at)
  // A finished subagent under the first space, so its row has the fold toggle beside its ⋯.
  const sub = join(garage, 'chats', SUB.id)
  mkdirSync(sub, { recursive: true })
  writeFileSync(join(sub, 'chat.json'), JSON.stringify({ id: SUB.id, name: SUB.name, folders: [], files: [], engine: 'fake', archived: false, createdAt: at(5), parentId: SPACE.id, worker: true }))
  writeFileSync(join(sub, 'log.jsonl'), '')
  const url = (path: string) => new URL(path, REPO).href
  const { startCore } = await import(url('packages/core/src/main.ts'))
  const { createFakeAdapter } = await import(url('packages/core/src/adapters/fake.ts'))
  // Fake engines start no process, so this machine claims a sandbox anywhere: Always ask works on a Linux box with no bwrap.
  const { sandboxingMachine } = await import(url('packages/core/src/adapters/test-machine.ts'))
  const { seedNewInstall } = await import(url('packages/core/src/settings-file.ts'))
  seedNewInstall(garage, 'always-ask')
  const settings = JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8'))
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ ...settings, gitMode: 'folder', setup: { done: true } }))
  const env = { PATH: process.env.PATH, HOME: garage, KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_ENGINE: 'fake', KOTHAR_TOKEN: 'phone' }
  const script = () => {
    const name = next.script
    next.script = 'reply'
    return SCRIPTS[name]!()
  }
  const start = async () => startCore({ env: { ...env, KOTHAR_PORT: String(await freePort()) }, home: garage, uiDir: new URL('packages/ui/dist', REPO).pathname, machine: sandboxingMachine, adapters: [createFakeAdapter(script, 15, { kotharMcp: true, steering: names })], startProfile: 'always-ask' })
  // Several start at once, here and in other runs: one may take the port just found free.
  const again = (error: unknown) => (String(error).includes('is in use') ? start() : Promise.reject(error))
  const kothar = await start().catch(again).catch(again)
  return {
    url: `${kothar.uiUrl}/#token=phone`,
    close: async () => {
      await kothar.close(true)
      rmSync(garage, { recursive: true, force: true })
    },
  }
}

/** What opens the list from a chat: a phone's ‹, an upright tablet's sidebar button. */
const LIST_BUTTON = '[data-chat-header] :is([data-back], [aria-label="Left sidebar"])'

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

/**
 * Whether a finger anywhere in a 44 px square around the control's centre lands on it: a tap at every point of a 2 px
 * grid over the square (21 × 21, its outer px left to rounding, as fairFingers allows), skipping its left half when
 * skipLeft and any point off the screen. Returns how many points it took, and what took the others, by name and count.
 */
const takesFinger = (page: Page, target: string | Locator, skipLeft = false) =>
  (typeof target === 'string' ? page.locator(target) : target).first().evaluate((el, skipLeft) => {
    const b = el.getBoundingClientRect()
    const [x, y] = [b.x + b.width / 2, b.y + b.height / 2]
    const others = new Map<string, number>()
    let taken = 0
    let points = 0
    for (let dx = -20; dx <= 20; dx += 2)
      for (let dy = -20; dy <= 20; dy += 2) {
        if ((skipLeft && dx < 0) || x + dx < 0 || y + dy < 0 || x + dx >= innerWidth || y + dy >= innerHeight) continue
        points++
        const at = document.elementFromPoint(x + dx, y + dy)
        if (at && (at === el || el.contains(at))) taken++
        else {
          const what = at ? (at.closest('button, a, [role], input, textarea')?.getAttribute('aria-label') ?? `${at.tagName}.${String(at.className).slice(0, 30)}`) : 'nothing'
          others.set(what, (others.get(what) ?? 0) + 1)
        }
      }
    return { taken, points, others: [...others].map(([what, n]) => `${what} (${n})`).join(', ') }
  }, skipLeft)

/**
 * Waits until nothing lies over the chat for a scroll (the desktop's hover shield, chat.tsx holdHover), so the checks
 * see the controls themselves: under it every control would be skipped, and a check would pass on nothing.
 */
const shieldDown = (page: Page) =>
  page.waitForFunction(() => [...document.querySelectorAll<HTMLElement>('[data-hover-shield]')].every((el) => getComputedStyle(el).pointerEvents === 'none'), null, { timeout: 5000 })

/** Expects the control to take a 44 px finger, naming what a tap hits instead when it doesn't. */
const fingerCheck = async (page: Page, target: string | Locator, label: string, skipLeft = false) => {
  await shieldDown(page)
  const { taken, points, others } = await takesFinger(page, target, skipLeft)
  expectThat(taken === points, `${label}: ${taken} of ${points} points${others ? `; the rest hit ${others}` : ''}`)
}

/**
 * A finger lands on the nearest control. For every pair of controls on screen whose finger areas meet (the box, or the
 * 44 px touch-hit square around it), each point where they meet goes to the control nearer it (within a px), or to
 * neither: a tap on any visible part of a button hits that button, and neighbours share the space between them.
 * Returns what misses, as "taker | neighbour".
 */
const fairFingers = async (page: Page) => {
  await shieldDown(page)
  return page.evaluate(() => {
    const CTRL = 'button, a[href], [role=button], [role=tab], [role=menuitem], [role=menuitemcheckbox], [role=switch], [role=checkbox], [role=option], input, select, textarea, summary'
    const owner = (n: Element | null) => n?.closest(CTRL) ?? null
    const name = (el: Element) => (el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.tagName).replace(/\s+/g, ' ').trim().slice(0, 32)
    type Box = { left: number; top: number; right: number; bottom: number }
    // What a control can show in: the window, cut by every scrolling or clipping pane around it (a row scrolled under
    // the header), up to the first fixed layer (#root, a popup), which only the window clips. html and body sit outside
    // that: they're 0 px tall here, and their overflow is the window's, so counting them would leave nothing on screen.
    const clipOf = (el: Element): Box => {
      const r = { left: 0, top: 0, right: innerWidth, bottom: innerHeight }
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const st = getComputedStyle(p)
        if (st.display !== 'contents' && (st.overflowX !== 'visible' || st.overflowY !== 'visible')) {
          const c = p.getBoundingClientRect()
          r.left = Math.max(r.left, c.left)
          r.top = Math.max(r.top, c.top)
          r.right = Math.min(r.right, c.right)
          r.bottom = Math.min(r.bottom, c.bottom)
        }
        if (st.position === 'fixed') break
      }
      return r
    }
    const cut = (b: Box, c: Box): Box => ({ left: Math.max(b.left, c.left), top: Math.max(b.top, c.top), right: Math.min(b.right, c.right), bottom: Math.min(b.bottom, c.bottom) })
    const fingerArea = (el: Element, b: DOMRect): Box => {
      const a = getComputedStyle(el, '::after')
      if (a.content === 'none' || a.position !== 'absolute') return b
      // The square is centred on the control (touch-hit's inset is min(0px, 50% - 22px), which a browser may hand back
      // unresolved); its used width and height always come back in px.
      const [w, h] = [Math.max(b.width, parseFloat(a.width) || 0), Math.max(b.height, parseFloat(a.height) || 0)]
      const [cx, cy] = [b.left + b.width / 2, b.top + b.height / 2]
      return { left: cx - w / 2, top: cy - h / 2, right: cx + w / 2, bottom: cy + h / 2 }
    }
    const shown: { el: Element; b: Box; f: Box }[] = []
    for (const el of document.querySelectorAll(CTRL)) {
      if (el.closest('[aria-hidden=true], [inert]')) continue
      const st = getComputedStyle(el)
      if (st.visibility === 'hidden' || Number(st.opacity) === 0 || st.pointerEvents === 'none') continue
      // Both the box and its finger square count only where they show: a tap under the header is the header's.
      const clip = clipOf(el)
      const whole = el.getBoundingClientRect()
      const b = cut(whole, clip)
      if (b.right - b.left < 2 || b.bottom - b.top < 2) continue
      // Under a layer at its own centre (a menu, the list over the chat): not on screen for a finger. A neighbour's
      // square over its centre is what's being looked for, so that one stays.
      const top = owner(document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2))
      if (top !== el && !(top && el.contains(top))) {
        const layer = !el.closest('[role=dialog]') && top?.closest('[role=dialog]')
        if (!top || layer || top.contains(el)) continue
      }
      shown.push({ el, b, f: cut(fingerArea(el, whole), clip) })
    }
    // A screen with a control or two to compare, or the check measured nothing and would pass on it.
    if (shown.length < 2) return [`only ${shown.length} control on screen to compare`]
    const dist = (x: number, y: number, b: Box) => Math.hypot(Math.max(b.left - x, 0, x - b.right), Math.max(b.top - y, 0, y - b.bottom))
    const misses: string[] = []
    for (let i = 0; i < shown.length; i++)
      for (let j = i + 1; j < shown.length; j++) {
        const [A, B] = [shown[i]!, shown[j]!]
        if (A.el.contains(B.el) || B.el.contains(A.el)) continue
        // The jump to the latest output floats over the transcript, which scrolls under it by design: whatever passes
        // beneath it (a code block's Copy in a short window on its side) is a neighbour only for that moment.
        if ([A, B].some((c) => c.el.getAttribute('aria-label')?.startsWith('Scroll to'))) continue
        const l = Math.max(A.f.left, B.f.left, 0), r = Math.min(A.f.right, B.f.right, innerWidth)
        const t = Math.max(A.f.top, B.f.top, 0), btm = Math.min(A.f.bottom, B.f.bottom, innerHeight)
        if (r - l < 1 || btm - t < 1) continue
        for (let x = l + 0.5; x < r; x += Math.max(1, (r - l) / 12))
          for (let y = t + 0.5; y < btm; y += Math.max(1, (btm - t) / 6)) {
            const o = owner(document.elementFromPoint(x, y))
            const onA = !!o && (o === A.el || A.el.contains(o)), onB = !!o && (o === B.el || B.el.contains(o))
            const [dA, dB] = [dist(x, y, A.b), dist(x, y, B.b)]
            if ((onA && dB + 1 < dA) || (onB && dA + 1 < dB)) {
              misses.push(onA ? `${name(A.el)} | ${name(B.el)}` : `${name(B.el)} | ${name(A.el)}`)
              x = r
              break
            }
          }
      }
    return [...new Set(misses)]
  })
}

/** Shown text under 12 px, as "size: text", from the elements that hold the text themselves. */
const smallText = (page: Page) =>
  page.evaluate(() => {
    const out = new Set<string>()
    for (const el of document.querySelectorAll<HTMLElement>('#root *')) {
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())
      if (!own || !el.offsetParent || el.closest('[aria-hidden=true]')) continue
      const st = getComputedStyle(el)
      const px = parseFloat(st.fontSize)
      if (px < 11.9 && st.visibility !== 'hidden' && Number(st.opacity) > 0) out.add(`${px.toFixed(1)}: ${el.textContent!.trim().slice(0, 24)}`)
    }
    return [...out]
  })

/** Code blocks whose corner buttons sit over their code (a touch screen shows them all the time). */
const buttonsOnCode = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = []
    for (const block of document.querySelectorAll('.code-block')) {
      const pre = block.querySelector('pre')!.getBoundingClientRect()
      for (const button of block.querySelectorAll(':scope > button')) {
        const b = button.getBoundingClientRect()
        if (getComputedStyle(button).opacity !== '0' && b.bottom > pre.top + 1 && b.top < pre.bottom) out.push(button.getAttribute('aria-label') ?? '?')
      }
    }
    return out
  })

/** A popup on a phone: fills the window, no resize corner, no Expand, no key hints, and its ✕ takes a finger. */
async function popupFills(page: Page, tag: string, title: string) {
  const box = page.locator('[data-popup]')
  await box.waitFor()
  await atRest(page)
  const r = await box.evaluate((el) => {
    const b = el.getBoundingClientRect()
    return { fills: b.left <= 0.5 && b.top <= 0.5 && b.right >= innerWidth - 0.5 && b.bottom >= innerHeight - 0.5, corner: !!el.querySelector('[aria-label^="Resize"]'), grow: !!el.querySelector('[aria-label^="Maximise"], [aria-label^="Restore"]'), keys: [...el.querySelectorAll('kbd')].filter((k) => (k as HTMLElement).offsetParent).length }
  })
  expectThat(r.fills, `${tag}: ${title} fills the window`)
  expectThat(!r.corner && !r.grow, `${tag}: ${title} has no resize corner and no Expand`)
  expectThat(r.keys === 0, `${tag}: ${title} shows no key hints (${r.keys})`)
  await fingerCheck(page, `[data-popup] button[aria-label="Close ${title}"]`, `${tag}: ${title}'s ✕ takes a 44 px finger`)
  const fair = await fairFingers(page)
  expectThat(!fair.length, `${tag}: no finger area covers a neighbour in ${title} ${fair.join('; ')}`)
}

/** A launch opens Home's own screen; these checks are about a chat, so they start as a reload in one does. */
const IN_CHAT = `if (window === window.top) sessionStorage.setItem('kothar.inChat', 'true')`

/** The Inbox is a view, not a popup: it has the whole window as a chat does, with the list button in its header. */
async function inboxFills(page: Page, tag: string) {
  const view = page.locator('[data-inbox-view]')
  await view.locator('[data-inbox]').waitFor()
  await atRest(page)
  const r = await view.evaluate((el) => {
    const b = el.getBoundingClientRect()
    return { fills: b.left <= 0.5 && b.top <= 0.5 && b.right >= innerWidth - 0.5 && b.bottom >= innerHeight - 0.5, popup: !!document.querySelector('[data-popup]'), chat: !!document.querySelector<HTMLElement>('[data-chat-header]')?.offsetParent }
  })
  expectThat(r.fills && !r.popup && !r.chat, `${tag}: the Inbox fills the main area in the chat's place ${JSON.stringify(r)}`)
  await fingerCheck(page, '[data-inbox-header] [data-back]', `${tag}: the Inbox's list button takes a 44 px finger`)
  const fair = await fairFingers(page)
  expectThat(!fair.length, `${tag}: no finger area covers a neighbour in the Inbox ${fair.join('; ')}`)
}

async function run(engine: BrowserType, name: string, size: { width: number; height: number }, url: string) {
  const browser = await engine.launch()
  const context = await browser.newContext({ viewport: size, hasTouch: true, isMobile: name === 'chromium' ? true : undefined, deviceScaleFactor: 2 })
  await context.addInitScript(IN_CHAT)
  const page = await context.newPage()
  await page.addInitScript(FAKE_KEYBOARD)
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
    await fingerCheck(page, 'button[aria-label="Spaces"]', `${tag}: ‹ Spaces takes a 44 px finger`)
    await back.tap()
    const sheet = page.locator('[role="dialog"][aria-label="Left sidebar"]')
    await sheet.waitFor()
    // It slides open, however long a busy machine takes over it: full width all the way, so only its place says it's in.
    await atRest(page)
    const fills = await sheet.evaluate((el) => {
      const { left, right } = el.getBoundingClientRect()
      return Math.round(left) <= 0 && Math.round(right) >= innerWidth - 1
    })
    expectThat(fills, `${tag}: the list fills the window`)
    const row = page.locator(`[data-chat-id="${SPACE.id}"]`)
    expectThat(((await row.boundingBox())?.height ?? 0) >= 43, `${tag}: a space's row is 44 px tall`)
    expectThat(!(await sheet.locator('button[aria-label="Left sidebar"]').count()), `${tag}: the list has no sidebar toggle over it`)
    const listFair = await fairFingers(page)
    expectThat(!listFair.length, `${tag}: no finger area covers a neighbour in the list ${listFair.join('; ')}`)
    await shot('1-list')
    await row.tap()
    await sheet.waitFor({ state: 'detached' })
    expectThat(await page.locator('[data-chat-header]').getByText(SPACE.name).isVisible(), `${tag}: opening a space closes the list and shows it`)
    expectThat((await sideways(page)) === '', `${tag}: wide code and a wide table scroll inside, not the page ${await sideways(page)}`)
    // Text a finger's reader can read: reading text 16 px (DESIGN.md → Touch), and no shown text under 12.
    const reading = await page.getByText('Here is the table code').first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
    expectThat(reading >= 16, `${tag}: a reply's text is 16 px (${reading})`)
    const tiny = await smallText(page)
    expectThat(!tiny.length, `${tag}: no text under 12 px ${tiny.join('; ')}`)
    const onCode = await buttonsOnCode(page)
    expectThat(!onCode.length, `${tag}: code blocks' buttons sit beside the code, not on it ${onCode.join(', ')}`)
    for (const [what, where] of [['a user message', 'button[aria-label="Copy message"]'], ['code', '.code-block'], ['a reply\'s bar', '[data-reply-bar]']] as const) {
      // In the middle of the transcript, so the jump-to-bottom button doesn't float over it in a short window.
      await page.locator(where).last().evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await page.waitForTimeout(200)
      const fair = await fairFingers(page)
      expectThat(!fair.length, `${tag}: no finger area covers a neighbour around ${what} ${fair.join('; ')}`)
    }
    // Copy lines up with the reply's text at the column's left edge; the 10 px of its square past that edge lie in the
    // pane's side padding, which the row clips (content-visibility), so only that side isn't held.
    await fingerCheck(page, page.locator('[data-reply-bar] button[aria-label="Copy reply"]').last(), `${tag}: a reply's Copy takes a 44 px finger (but at the screen's side)`, true)
    await shot('2-space')
    // Back again, and to the other space.
    await back.tap()
    await sheet.waitFor()
    await page.locator(`[data-chat-id="${OTHER.id}"]`).tap()
    await sheet.waitFor({ state: 'detached' })
    expectThat(await page.locator('[data-chat-header]').getByText(OTHER.name).isVisible(), `${tag}: back to the list and into another space`)

    await checkComposer(page, tag, expectThat, (script) => (next.script = script))

    // Send: the box is 16 px (no iOS zoom), Return adds a line, Send sends.
    expectThat((await box.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))) >= 16, `${tag}: the message box is at least 16 px, so iOS doesn't zoom in`)
    await box.tap()
    await box.fill('Hello from a phone')
    await page.keyboard.press('Enter')
    expectThat((await box.inputValue()) === 'Hello from a phone\n', `${tag}: Return on a touch keyboard adds a line`)
    await fingerCheck(page, '[data-send-or-stop]', `${tag}: Send takes a 44 px finger`)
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
    await page.getByText('Built.').nth(1).waitFor()
    expectThat(true, `${tag}: Approve lets the command run`)

    // A photo, from Attach files… in the composer's ⋯ (a phone's box is too narrow for the paperclip beside it), or the
    // paperclip itself on a phone on its side.
    const more = page.locator('[data-composer-more]')
    const narrow = await more.isVisible()
    const chooser = page.waitForEvent('filechooser', { timeout: 5_000 })
    if (narrow) {
      await more.tap()
      await page.getByRole('menuitem', { name: /Attach files/ }).tap()
    } else await page.locator('[data-composer] button[aria-label="Attach files"]').tap()
    const picker = await chooser
    // A 1×1 PNG, as the photo library would hand one over.
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
    await picker.setFiles({ name: 'photo.png', mimeType: 'image/png', buffer: png })
    await page.locator('[data-composer] img[alt="photo.png"]').waitFor()
    expectThat(true, `${tag}: a photo attaches from the ⋯ menu`)
    await shot('5-photo')
    await page.locator('[data-composer] button[aria-label="Remove photo.png"]').first().tap()

    // A plan, from Plan first in the composer's ⋯, or its mode menu on a phone on its side.
    if (narrow) {
      await more.tap()
      await page.getByRole('menuitemcheckbox', { name: /Plan first/ }).tap()
    } else {
      await page.locator('[data-composer] button[aria-label="Mode for your next message"]').tap()
      await page.locator('[role=menu] [role^=menuitem], [role=listbox] [role=option]').filter({ hasText: 'Plan first' }).first().tap()
    }
    if (await page.getByRole('menu').isVisible().catch(() => false)) await page.keyboard.press('Escape')
    next.script = 'plan'
    await box.fill('Plan the currencies')
    await page.locator('[data-send-or-stop="send"]').tap()
    const planApprove = page.locator('[data-note-view]').last().getByRole('button', { name: 'Approve', exact: true })
    await planApprove.waitFor()
    await planApprove.scrollIntoViewIfNeeded()
    await fingerCheck(page, planApprove, `${tag}: the plan's Approve takes a 44 px finger`)
    const planFair = await fairFingers(page)
    expectThat(!planFair.length, `${tag}: no finger area covers a neighbour on the plan ${planFair.join('; ')}`)
    await shot('6-plan')
    await planApprove.tap()
    await planApprove.waitFor({ state: 'detached', timeout: 10_000 })
    expectThat(true, `${tag}: a plan is approved by touch`)

    // A question: its choices show no number keys on a touch screen.
    next.script = 'question'
    await box.fill('Ask me')
    await page.locator('[data-send-or-stop="send"]').tap()
    const euro = page.getByRole('radio', { name: /Euro/ }).or(page.getByRole('button', { name: /Euro/ })).last()
    await euro.waitFor()
    expectThat(!(await euro.locator('kbd').count()), `${tag}: a question's choices show no number keys`)
    await shot('7-question')

    // Settings, from the list: a popup fills the window.
    await back.tap()
    await sheet.waitFor()
    await page.getByRole('button', { name: 'Settings', exact: true }).last().tap()
    await popupFills(page, tag, 'Settings')
    await shot('8-settings')
    await page.locator('[data-popup] button[aria-label="Close Settings"]').tap()
    await page.locator('[data-popup]').waitFor({ state: 'detached' })
    if (!(await sheet.isVisible())) {
      await back.tap()
      await sheet.waitFor()
    }
    await sheet.getByRole('button', { name: /^Inbox/ }).first().tap()
    await inboxFills(page, tag)
    await shot('9-inbox')
    // Its header's list button goes back to the list, and a space there to its chat.
    await page.locator('[data-inbox-header] [data-back]').tap()
    await sheet.waitFor()
    await sheet.locator('button[data-chat-id]').first().tap()
    await page.locator('[data-inbox-view]').waitFor({ state: 'detached' })
    await box.waitFor()
    expectThat((await sideways(page)) === '', `${tag}: nothing scrolls sideways at the end ${await sideways(page)}`)
  } catch (e) {
    expectThat(false, `${tag}: ${String(e).split('\n')[0]}`)
    await shot('error')
  }
  if (errors.length) expectThat(false, `${tag}: page errors: ${errors.slice(0, 3).join(' | ')}`)
  await browser.close()
}

/** Every field above the on-screen keyboard (keyboard.ts), with the visual viewport stood in for. */
async function keyboardRun(engine: BrowserType, name: string, size: { width: number; height: number }, url: string) {
  const browser = await engine.launch()
  const context = await browser.newContext({ viewport: size, hasTouch: true, isMobile: name === 'chromium' ? true : undefined, deviceScaleFactor: 2 })
  await context.addInitScript(IN_CHAT)
  const page = await context.newPage()
  await page.addInitScript(FAKE_KEYBOARD)
  page.setDefaultTimeout(8000)
  const tag = `${name} ${size.width}×${size.height} keyboard`
  try {
    await page.goto(url)
    await page.locator('[data-composer] textarea').waitFor()
    await page.waitForFunction(() => !document.querySelector('[data-setup-screen]'), undefined, { timeout: 20_000 })
    await page.locator(LIST_BUTTON).tap()
    await page.locator(`[data-chat-id="${SPACE.id}"]`).tap()
    await page.locator('[data-sheet]').waitFor({ state: 'detached' })
    const { seen, missed, panned } = await keyboardPass(page, size, (script) => (next.script = script), (step) => (shots ? page.screenshot({ path: join(shots, `${name}-${size.width}-${step}.png`) }) : undefined))
    for (const s of seen) expectThat(s.state === 'fine' && s.back && !s.rows?.startsWith('0 '), `${tag}: ${s.screen}, ${s.field}: ${s.state}${s.rows ? `, ${s.rows} rows` : ''}${s.back ? '' : ', and not back in place after'}`)
    for (const m of missed) expectThat(false, `${tag}: ${m}`)
    expectThat(panned, `${tag}: search stays in what shows when the page pans`)
  } catch (e) {
    expectThat(false, `${tag}: ${String(e).split('\n')[0]}`)
  }
  await browser.close()
}

/** Swipes between the chat and the sidebars (swipes.ts), in a space whose reply has wide code. */
async function swipeRun(engine: BrowserType, name: string, size: { width: number; height: number }, url: string) {
  const browser = await engine.launch()
  const context = await browser.newContext({ viewport: size, hasTouch: true, isMobile: name === 'chromium' ? true : undefined, deviceScaleFactor: 2 })
  await context.addInitScript(IN_CHAT)
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  const tag = `${name} ${size.width}×${size.height} swipe`
  const shot = (step: string) => (shots ? page.screenshot({ path: join(shots, `${name}-${size.width}-${step}.png`) }) : undefined)
  try {
    await page.goto(url)
    await page.locator('[data-composer] textarea').waitFor()
    await page.waitForFunction(() => !document.querySelector('[data-setup-screen]'), undefined, { timeout: 20_000 })
    await page.locator(LIST_BUTTON).tap()
    await page.locator(`[data-chat-id="${SPACE.id}"]`).tap()
    await page.locator('[data-sheet]').waitFor({ state: 'detached' })
    await page.getByText('Here is the table code').first().waitFor()
    await swipePass(page, name, size, (ok, what) => expectThat(ok, `${tag}: ${what}`), shot)
  } catch (e) {
    expectThat(false, `${tag}: ${String(e).split('\n')[0]}`)
    await shot('swipe-error')
  }
  await browser.close()
}

/** Going back to a chat with a picture (pictures.ts), or one ending with what grows as it loads (returns.ts): at its newest message each time. */
async function picturesRun(engine: BrowserType, name: string, size: { width: number; height: number }, kind: 'pictures' | 'returns' = 'pictures', paired = false) {
  const kothar = await startKothar({ [kind]: true })
  const address = paired ? await withoutToken(kothar.url) : undefined
  const browser = await engine.launch()
  const context = await browser.newContext({ viewport: size, hasTouch: true, isMobile: name === 'chromium' ? true : undefined, deviceScaleFactor: 2 })
  await context.addInitScript(IN_CHAT)
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  const tag = `${name} ${size.width}×${size.height} ${kind}${paired ? ', no token in the address' : ''}`
  try {
    await page.goto(address?.url ?? kothar.url)
    await page.locator('[data-composer] textarea').waitFor()
    await page.waitForFunction(() => !document.querySelector('[data-setup-screen]'), undefined, { timeout: 20_000 })
    const open = async (id: string) => {
      await page.locator(LIST_BUTTON).tap()
      await page.locator(`[data-chat-id="${id}"]`).tap()
      await page.locator('[data-sheet]').waitFor({ state: 'detached' })
    }
    const expect = (ok: boolean, what: string) => expectThat(ok, `${tag}: ${what}`)
    if (kind === 'returns') await returnsPass(page, open, OTHER.id, returns, expect)
    else await picturesPass(page, open, { pictures: PICTURES.id, other: OTHER.id }, expect)
  } catch (e) {
    expectThat(false, `${tag}: ${String(e).split('\n')[0]}`)
  }
  await browser.close()
  address?.close()
  await kothar.close()
}

/** Every control on every screen (sizes.ts): a finger's 44 px, none over a neighbour, no icon too small to read. */
async function sizesRun(engine: BrowserType, name: string, size: { width: number; height: number }, group: SizesGroup) {
  const kothar = await startKothar({ accounts: true })
  const browser = await engine.launch()
  const context = await browser.newContext({ viewport: size, hasTouch: true, isMobile: name === 'chromium' ? true : undefined, deviceScaleFactor: 2, colorScheme: dark ? 'dark' : 'light' })
  await context.addInitScript(IN_CHAT)
  const page = await context.newPage()
  await page.addInitScript(FAKE_KEYBOARD)
  if (textSize) await page.addInitScript((px) => localStorage.setItem('kothar.fontSize', px), textSize)
  page.setDefaultTimeout(8000)
  const tag = `${name} ${size.width}×${size.height} sizes, ${group}`
  try {
    // Four of these load at once, on a machine that may be busy.
    await page.goto(kothar.url, { timeout: 30_000 })
    await page.locator('[data-composer] textarea').waitFor({ timeout: 30_000 })
    await page.waitForFunction(() => !document.querySelector('[data-setup-screen]'), undefined, { timeout: 20_000 })
    await page.locator(LIST_BUTTON).tap()
    await page.locator(`[data-chat-id="${SPACE.id}"]`).tap()
    await page.locator('[data-sheet]').waitFor({ state: 'detached' })
    const { seen, missed } = await sizesPass(page, group, size, (script) => (next.script = script), (step) => (shots ? page.screenshot({ path: join(shots, `${name}-${size.width}${dark ? '-dark' : ''}${textSize ? `-text${textSize}` : ''}-${step}.png`) }) : undefined))
    if (sizesOut) writeFileSync(sizesOut.replace('.json', `-${name}-${size.width}-${group}.json`), JSON.stringify(seen))
    const line = (c: (typeof seen)[number]) => `${c.screen}: ${c.name} (${c.box.join('×')}, icon ${c.icon}, finger ${c.tap.join('×')})`
    for (const m of missed) expectThat(false, `${tag}: ${m}`)
    if (Math.min(size.width, size.height) < 600) {
      const low = seen.filter((c) => c.menuRow && c.box[1] < 51)
      expectThat(!low.length, `${tag}: a menu's rows are 52 px on a phone${low.map((c) => `\n       ${line(c)}`).join('')}`)
    }
    expectThat(seen.length > (group === 'menus' ? 5 : 30), `${tag}: measured ${seen.length} controls`)
    for (const [what, bad] of [['a finger under 44 px', seen.filter(tooSmall)], ['an icon too small', seen.filter(smallIcon)]] as const) expectThat(!bad.length, `${tag}: ${bad.length} with ${what}${bad.map((c) => `\n       ${line(c)}`).join('')}`)
    const over = seen.filter((c) => c.overlaps.length)
    expectThat(!over.length, `${tag}: ${over.length} whose finger area meets a neighbour's${over.map((c) => `\n       ${line(c)} | ${c.overlaps.slice(0, 3).join(', ')}`).join('')}`)
  } catch (e) {
    expectThat(false, `${tag}: ${String(e).split('\n')[0]}`)
  }
  await browser.close()
  await kothar.close()
}

/** Long names, labels and lists on small screens (names.ts). */
async function namesRun(engine: BrowserType, name: string, size: { width: number; height: number }) {
  const kothar = await startKothar({ names: true })
  const browser = await engine.launch()
  const context = await browser.newContext({ viewport: size, hasTouch: true, isMobile: true, deviceScaleFactor: 2, colorScheme: dark ? 'dark' : 'light' })
  await context.addInitScript(IN_CHAT)
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  const tag = `${name} ${size.width}×${size.height} names`
  const shot = (step: string) => (shots ? page.screenshot({ path: join(shots, `${name}-${size.width}${dark ? '-dark' : ''}-${step}.png`) }) : undefined)
  const expect = (ok: boolean, what: string) => expectThat(ok, `${tag}: ${what}`)
  const part = async (what: string, go: () => Promise<void>) => {
    try {
      await go()
    } catch (e) {
      expect(false, `${what}: ${String(e).split('\n').slice(0, 3).join(' ')}`)
      await shot(`names-${what}-error`)
      // Whatever it left open stays out of the next part's way.
      await page.reload()
      await page.locator('[data-composer] textarea').waitFor({ timeout: 30_000 })
    }
  }
  try {
    await namesMessages(page)
    await page.goto(kothar.url, { timeout: 30_000 })
    await page.locator('[data-composer] textarea').waitFor({ timeout: 30_000 })
    await page.waitForFunction(() => !document.querySelector('[data-setup-screen]'), undefined, { timeout: 20_000 })
    await part('market', () => marketNames(page, expect, shot))
    await part('settings', () => settingsNames(page, expect, shot))
    await part('chat', async () => {
      await page.locator(LIST_BUTTON).tap()
      await page.locator(`[data-chat-id="${NAMES_SPACE.id}"]`).tap()
      await page.locator('[data-sheet]').waitFor({ state: 'detached' })
      await chatNames(page, (script) => (next.script = script), expect, shot)
    })
  } catch (e) {
    expect(false, String(e).split('\n')[0]!)
  }
  await browser.close()
  await kothar.close()
}

const lock = await browserLock()
try {
  for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]] as const) {
    if (only && only !== name) continue
    if (!part || part === 'names') for (const size of NAMES_SIZES.filter((s) => !width || width === s.width)) await namesRun(engine, name, size)
    if (part === 'names') continue
    // A phone upright, a small one, and one on its side (wider than 600 px, still a phone); an upright iPad for the
    // keyboard and the swipes, whose sidebars open over the chat there too.
    for (const size of [{ width: 390, height: 844 }, { width: 360, height: 800 }, { width: 844, height: 390 }, { width: 820, height: 1180 }]) {
      if (width && width !== size.width) continue
      const kothar = await startKothar()
      try {
        if ((!part || part === 'main') && size.width !== 820) await run(engine, name, size, kothar.url)
        if (!part || part === 'keyboard') await keyboardRun(engine, name, size, kothar.url)
        if (!part || part === 'sizes') await Promise.all(SIZES_GROUPS.map((group) => sizesRun(engine, name, size, group)))
        if ((!part || part === 'pictures') && size.width !== 820) await picturesRun(engine, name, size)
        if ((!part || part === 'returns') && size.width === 390) for (const paired of [false, true]) await picturesRun(engine, name, size, 'returns', paired)
        if (!part || part === 'swipe') await swipeRun(engine, name, size, kothar.url)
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
