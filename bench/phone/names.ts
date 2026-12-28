// Small screens, for check.ts (--part names): controls that don't fit, and a list scrolled before it's searched.
import type { Page } from 'playwright'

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
