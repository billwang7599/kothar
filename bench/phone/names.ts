// Small screens with the names people really have, for check.ts (--part names): one word longer than the screen, long
// labels, a list scrolled before it's searched. Everything must stay in its card, be readable, and take a finger.
import type { Locator, Page } from 'playwright'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const NAMES_SIZES = [{ width: 320, height: 568 }, { width: 375, height: 667 }, { width: 390, height: 844 }, { width: 844, height: 390 }]

type Expect = (ok: boolean, what: string) => void
type Shot = (step: string) => unknown

const frames = (page: Page) => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))

/** Enough of a catalog for the list to be far taller than a phone, so no network is asked. */
const ENTRIES = Array.from({ length: 30 }, (_, i) => ({ id: `names-${i}`, kind: 'extension', name: i ? `Extension ${i}` : 'Git viewer', author: 'Ana', description: 'Looks at the changes in a folder, one file at a time', repo: `ana/names-${i}`, latest: { tag: 'v1.0.0', version: '1.0.0' } }))

/** The core's messages on their way to the page, with a catalog of our own. */
export async function namesMessages(page: Page) {
  await page.routeWebSocket(/.*/, (socket) => {
    const core = socket.connectToServer()
    core.onMessage((data) => {
      const message = JSON.parse(String(data))
      if (message.type === 'marketplace.catalog') return socket.send(JSON.stringify({ type: 'marketplace.catalog', entries: ENTRIES, checkedAt: Date.now() }))
      socket.send(data)
    })
    socket.onMessage((data) => core.send(data))
  })
}

/** The Marketplace: its categories, its search box, and a search made with the list scrolled down. */
export async function marketNames(page: Page, expect: Expect, shot: Shot) {
  await page.keyboard.press('Alt+Shift+X')
  const market = page.locator('[data-popup]')
  const list = market.locator('#market-list, [role="listbox"]').first()
  await market.getByRole('option').nth(20).waitFor()
  await page.evaluate(() => document.fonts.ready)
  await frames(page)
  const group = await market.getByRole('group', { name: 'Category' }).evaluate((el) => {
    const cut = [...el.children].some((tab) => tab.getBoundingClientRect().right > Math.min(innerWidth, el.getBoundingClientRect().right) + 1)
    return { cut, hinted: getComputedStyle(el).maskImage.includes('gradient') && el.scrollWidth > el.clientWidth, right: el.getBoundingClientRect().right <= innerWidth }
  })
  expect(group.right && (!group.cut || group.hinted), `the Marketplace's categories fit, or fade out where they scroll ${JSON.stringify(group)}`)
  const field = market.getByRole('searchbox')
  const hint = await field.evaluate((el: HTMLInputElement) => {
    const style = getComputedStyle(el)
    const context = document.createElement('canvas').getContext('2d')!
    context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
    return { needs: Math.round(context.measureText(el.placeholder).width), has: el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) }
  })
  expect(hint.needs <= hint.has, `the Marketplace's search box shows its whole hint (${hint.needs} of ${hint.has} px)`)
  await shot('names-market')
  // With the pointer over its last rows, then back at the search box, as with a mouse (or a tap, in WebKit here).
  const toEnd = async () => {
    const top = await list.evaluate((el) => (el.scrollTop = el.scrollHeight) && el.scrollTop)
    await frames(page)
    const [rows, search] = [(await list.boundingBox())!, (await field.boundingBox())!]
    await page.mouse.move(rows.x + 60, rows.y + rows.height - 40)
    await frames(page)
    await page.mouse.move(search.x + 20, search.y + 10)
    return top
  }
  const showsTop = async (what: string) => {
    // The list may only grow shorter once its row highlight has faded (hover-glide.tsx).
    await page.waitForFunction((el) => { const rows = el!.querySelectorAll('[role=option]'); const last = rows[rows.length - 1]; return !last || el!.scrollHeight <= Math.max(el!.clientHeight, last.getBoundingClientRect().bottom - el!.getBoundingClientRect().top + el!.scrollTop + 40) }, await list.elementHandle(), { timeout: 3000 }).catch(() => expect(false, `${what}, with no empty room under it`))
    await frames(page)
    const at = await list.evaluate((el) => {
      const row = el.querySelector('[role=option]')?.getBoundingClientRect()
      const box = el.getBoundingClientRect()
      return { top: el.scrollTop, row: row && Math.round(row.top - box.top), tall: Math.round(box.height) }
    })
    expect(at.top === 0 && (at.row === undefined || (at.row >= 0 && at.row < at.tall)), `${what} ${JSON.stringify(at)}`)
  }
  expect((await toEnd()) > 300, 'the Marketplace list scrolls')
  await frames(page)
  await field.fill('git')
  await market.getByRole('option').nth(20).waitFor({ state: 'detached' })
  await showsTop('a search made after scrolling shows its first match')
  await shot('names-market-search')
  await field.fill('')
  await market.getByRole('option').nth(20).waitFor()
  await toEnd()
  await frames(page)
  await field.fill('zzzz')
  await market.getByText(/Nothing matches/).first().waitFor()
  const said = await market.getByText(/Nothing matches/).first().boundingBox()
  expect(!!said && said.y > 0 && said.y + said.height < page.viewportSize()!.height, `Nothing matches is in sight after scrolling (${said && Math.round(said.y)})`)
  // Arrows still bring the picked row into sight.
  await field.fill('')
  await market.getByRole('option').nth(20).waitFor()
  for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowDown')
  await frames(page)
  const picked = await list.evaluate((el) => {
    const row = el.querySelector('[aria-selected=true]')!.getBoundingClientRect()
    const box = el.getBoundingClientRect()
    return row.top >= box.top - 1 && row.bottom <= box.bottom + 1 && el.scrollTop > 0
  })
  expect(picked, 'arrow keys still scroll the picked item into sight')
  await toEnd()
  await market.getByRole('button', { name: 'Themes', exact: true }).tap()
  await showsTop('another category starts at its top')
  await page.keyboard.press('Escape')
  await market.waitFor({ state: 'detached' })
}

// ---- chat

const TOKEN = 'payments_platform_staging__list_customer_subscription_invoices_with_line_items'
export const NAMES_SPACE = { id: 'phonenames', name: TOKEN }
const REPORT = 'Check: design philosophy research for a desktop app that drives coding agents'
const WIDE = `export function ${TOKEN}(rows: InvoiceRow[], options: { currency: string; locale: string; showTax: boolean }) { return rows }`

export const namesQuestion = () => [
  { type: 'question', toolId: 'n1', questions: [
    { question: `Which currency first when ${TOKEN} returns more than one?`, header: TOKEN, options: [{ label: TOKEN, description: `Because of ${TOKEN}` }, { label: 'Dollar', description: 'The old default' }], multiSelect: true },
    { question: 'When?', header: 'Release timing', options: [{ label: 'Now', description: '' }, { label: 'Later', description: '' }], multiSelect: false },
  ] },
  { type: 'text.completed', text: 'Going with that.' },
]

/** A space whose name is one long word, with wide code, a wide table and a subagent's report that ended early. */
export function seedNames(garage: string, at: (n: number) => string) {
  const dir = join(garage, 'chats', NAMES_SPACE.id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'chat.json'), JSON.stringify({ ...NAMES_SPACE, folders: [], files: [], engine: 'fake', archived: false, createdAt: at(0), order: 9 }))
  const log = [
    { type: 'user.message', text: `Why does ${TOKEN} fail?` },
    { type: 'turn.started' },
    { type: 'text.completed', text: `The code:\n\n\`\`\`ts\n${WIDE}\n\`\`\`\n\n| File | Lines | Owner | Notes |\n|---|---|---|---|\n| src/invoices/render-table.ts | 412 | frontend | uses the new formatter everywhere it can |\n` },
    { type: 'turn.completed' },
    { type: 'worker.report', chatId: 'phonegone', name: REPORT, text: 'All of it is fine.', error: 'Interrupted' },
    { type: 'turn.started' },
    { type: 'text.completed', text: 'Stopped it.' },
    { type: 'turn.completed' },
  ]
  writeFileSync(join(dir, 'log.jsonl'), log.map((e, i) => JSON.stringify({ at: at(i + 1), ...e }) + '\n').join(''))
}

/** Text in a card that runs past the card's or the screen's side, or out of a button; cut with … is fine. */
const runsOut = (card: Locator) =>
  card.evaluate((root) => {
    const out: string[] = []
    const edge = root.getBoundingClientRect()
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const own = node.parentElement!
      if (!node.textContent!.trim() || !own.checkVisibility({ visibilityProperty: true }) || own.closest('.sr-only, textarea')) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      const text = range.getBoundingClientRect()
      let box = { left: Math.max(0, edge.left), right: Math.min(innerWidth, edge.right) }
      const button = own.closest('button')
      if (button) box = { left: Math.max(box.left, button.getBoundingClientRect().left), right: Math.min(box.right, button.getBoundingClientRect().right) }
      let cut = false
      for (let p: HTMLElement | null = own; p && root.contains(p); p = p.parentElement) cut ||= getComputedStyle(p).textOverflow === 'ellipsis'
      const by = Math.max(text.right - box.right, box.left - text.left)
      if (!cut && by > 1) out.push(`${Math.round(by)} px: ${node.textContent!.trim().slice(0, 40)}`)
    }
    return out
  })

/** The chat: its header, a subagent's report, a question, and messages waiting their turn. */
export async function chatNames(page: Page, script: (name: string) => void, expect: Expect, shot: Shot) {
  const width = page.viewportSize()!.width
  const inSight = (el: Locator) => el.evaluate((e) => e.scrollIntoView({ block: 'center' }))
  const name = await page.locator('[data-chat-header] [data-chat-name]').evaluate((el) => ({ needs: el.scrollWidth, has: el.clientWidth, right: el.getBoundingClientRect().right }))
  expect(name.needs <= name.has + 1 && name.right <= width, `a one-word name wraps, then ends in … (${JSON.stringify(name)})`)
  const wide = await page.evaluate(() => [document.scrollingElement!.scrollWidth, ...[...document.querySelectorAll('.code-block, .markdown table')].map((el) => Math.round(el.getBoundingClientRect().right))])
  expect(wide.length > 2 && wide.every((right) => right <= width), `wide code and a wide table scroll in their own box (${wide.join(', ')})`)

  const report = page.locator('section[aria-label^="Report from subagent"]').first()
  await inSight(report)
  await frames(page)
  const card = await report.evaluate((el) => {
    const box = (e: Element) => e.getBoundingClientRect()
    const more = box(el.querySelector('[data-message-menu], button[aria-haspopup]')!)
    const shown = box(el.querySelector('[data-report-name]')!)
    return { over: Math.round(more.right - box(el).right + 1), name: Math.round(shown.width / (parseFloat(getComputedStyle(el.querySelector('[data-report-name]')!).fontSize) * 0.5)) }
  })
  expect(card.over <= 0, `a report's ⋯ is inside its card (${card.over} px past its edge)`)
  expect(card.name >= 16, `a report's name keeps 16 letters' room (${card.name})`)
  const cut = await runsOut(report)
  expect(!cut.length, `a report stays in its card ${cut.join('; ')}`)
  await shot('names-report')

  const box = page.locator('[data-composer] textarea')
  const send = async (text: string, reply: string) => {
    script(reply)
    await box.fill(text)
    await page.locator('[data-send]:enabled').tap()
  }
  await send('Ask me', 'names')
  const question = page.locator('[data-question]').last()
  await question.waitFor()
  await inSight(question)
  await frames(page)
  const out = await runsOut(question)
  expect(!out.length, `a question stays in its card ${out.join('; ')}`)
  const small = await question.locator('[data-label]').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height)).filter((h) => h < 44))
  expect(!small.length, `a question's answers are 44 px tall ${small.join(', ')}`)
  await shot('names-question')
  await question.getByRole('button', { name: 'Skip', exact: true }).tap()
  await page.getByText('Going with that.').last().waitFor()

  await send('Write a long one', 'slow')
  await page.locator('[data-send-or-stop="stop"]').waitFor()
  const waiting = ['A second message, waiting its turn, long enough to be cut', 'Short one', `Look at ${TOKEN}`]
  for (const text of waiting) await send(text, 'reply')
  const rows = page.getByRole('list', { name: 'Queued messages' })
  await rows.locator('li').nth(waiting.length - 1).waitFor()
  await rows.getByText(waiting[2]!).waitFor({ state: 'attached' })
  await frames(page)
  // What of its words shows: all of them, or 150 px at least.
  for (const text of waiting) {
    const shown = await rows.getByText(text, { exact: true }).evaluate((el) => ({ px: Math.round(el.getBoundingClientRect().width), whole: el.scrollWidth <= el.clientWidth + 1 }))
    expect(shown.whole ? shown.px > 20 : shown.px >= 150, `a waiting message shows its words: ${text.slice(0, 16)}… (${shown.px} px${shown.whole ? ', whole' : ''})`)
  }
  const past = await runsOut(rows)
  expect(!past.length, `waiting messages stay in their rows ${past.join('; ')}`)
  await shot('names-queued')
  await rows.getByRole('button', { name: /^Edit / }).first().tap()
  const edit = page.locator('[data-edit-box]')
  await edit.waitFor()
  await frames(page)
  const inEdit = await runsOut(edit)
  expect(!inEdit.length, `Cancel and Save hold their words ${inEdit.join('; ')}`)
  await shot('names-edit')
  await edit.getByRole('button', { name: 'Cancel', exact: true }).tap()
  await page.locator('[data-stop]').first().tap()
}

// ---- Settings

/** Settings: the rule text's explanation, and shortcut names beside their keys. */
export async function settingsNames(page: Page, expect: Expect, shot: Shot) {
  await page.keyboard.press('Control+,')
  const popup = page.locator('[data-popup="settings"]')
  await popup.waitFor()
  const open = async (name: string) => {
    const pick = popup.getByRole('combobox', { name: 'Page' })
    if (await pick.isVisible()) {
      await pick.tap()
      await page.getByRole('option').filter({ hasText: new RegExp(`^✓?${name}✓?$`) }).tap()
      return
    }
    // The pages under More, shut at first.
    const more = popup.locator('[data-settings-nav] button[aria-expanded="false"]')
    if (await more.count()) await more.tap()
    await popup.getByRole('tab', { name, exact: true }).tap()
  }
  await open('Memory')
  const fold = popup.locator('details').filter({ hasText: 'Edit what counts as a rule' }).last()
  await fold.evaluate((el: HTMLDetailsElement) => (el.open = true))
  const words = await fold.evaluate((el) => {
    const field = el.querySelector('textarea')!
    const text = field.parentElement!.querySelector('.text-muted')!
    text.scrollIntoView({ block: 'center' })
    return { text: Math.round(text.getBoundingClientRect().width), field: Math.round(field.getBoundingClientRect().width) }
  })
  expect(words.text > words.field * 0.7, `the rule text's explanation has the page's width (${words.text} of ${words.field} px)`)
  await shot('names-memory')
  await open('Shortcuts')
  await popup.locator('[data-action]').first().waitFor()
  const narrow = await popup.locator('[data-action]').evaluateAll((rows) =>
    rows.flatMap((row) => {
      const name = row.querySelector('span')!
      const range = document.createRange()
      range.selectNodeContents(name)
      const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size
      const past = [...row.querySelectorAll('button')].some((b) => b.getBoundingClientRect().right > row.getBoundingClientRect().right + 9)
      return lines > 2 || past ? [`${name.textContent} (${lines} lines${past ? ', keys past the edge' : ''})`] : []
    }),
  )
  expect(!narrow.length, `a shortcut's name takes two lines at most ${narrow.join('; ')}`)
  await popup.locator('[data-action]').nth(6).evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await shot('names-shortcuts')
  await page.keyboard.press('Escape')
}
