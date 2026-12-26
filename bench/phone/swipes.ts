// Swiping between the chat and the sidebars, for check.ts. In Chromium the finger is a real one (CDP touch input, which
// the browser scrolls with too); WebKit has no such input here, so there the page gets touch events made by hand.
import type { Page } from 'playwright'

type Point = [number, number]
type Drag = { hold?: () => Promise<unknown>; ms?: number }

async function finger(page: Page, name: string) {
  if (name !== 'chromium') {
    const send = (type: string, [x, y]: Point) =>
      page.evaluate(
        ([type, x, y]) => {
          const w = window as unknown as { __at?: Element }
          if (type === 'touchstart') w.__at = document.elementFromPoint(x, y)!
          const e = new Event(type, { bubbles: true, cancelable: true })
          const at = { identifier: 1, clientX: x, clientY: y }
          Object.defineProperties(e, { changedTouches: { value: [at] }, touches: { value: type === 'touchend' ? [] : [at] } })
          w.__at!.dispatchEvent(e)
        },
        [type, x, y] as const,
      )
    let last: Point = [0, 0]
    return { down: (p: Point) => send('touchstart', (last = p)), move: (p: Point) => send('touchmove', (last = p)), up: () => send('touchend', last) }
  }
  const cdp = await page.context().newCDPSession(page)
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', p?: Point) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p[0], y: p[1], id: 1 }] : [] })
  return { down: (p: Point) => send('touchStart', p), move: (p: Point) => send('touchMove', p), up: () => send('touchEnd') }
}

export async function swipePass(page: Page, name: string, { width, height }: { width: number; height: number }, expectThat: (ok: boolean, what: string) => void, shot: (step: string) => unknown) {
  const touch = await finger(page, name)
  const drag = async (from: Point, to: Point, { hold, ms = 160 }: Drag = {}) => {
    await touch.down(from)
    const steps = 10
    for (let i = 1; i <= steps; i++) {
      await touch.move([from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps])
      await page.waitForTimeout(ms / steps)
    }
    if (hold) await hold()
    await touch.up()
  }
  const sheet = (side: string) => page.locator(`[data-sheet][data-state="open"][aria-label="${side} sidebar"]`)
  const left = sheet('Left')
  const right = sheet('Right')
  // At rest: landed, its own styles back, and nothing still leaving.
  const rest = () => page.waitForFunction(() => !document.querySelector('[data-swiped], [data-sheet][data-state="closed"]') && ![...document.querySelectorAll('[data-sheet]')].some((el) => el.getAnimations().length), undefined, { timeout: 5000 })
  const [near, far] = [Math.round(width * 0.25), Math.round(width * 0.85)]
  // The chat has come to rest at its end first, or the place picked moves from under the finger.
  await page.locator('[data-transcript-scroller]').evaluate(async (el) => {
    for (let same = 0, looks = 0, last = ''; same < 6 && looks < 60; looks++) {
      const now = `${el.scrollTop} ${el.scrollHeight}`
      same = now === last ? same + 1 : 0
      last = now
      await new Promise((r) => setTimeout(r, 80))
    }
  })
  // A height where both ends of the swipe are on plain text or space, not on code or a table that scrolls sideways.
  const place = () => page.evaluate(
    ([near, far]) => {
      const wide = 'pre, table, .code-block, [data-table-scroll], [data-edge-fade]'
      const plain = (x: number, y: number) => {
        const el = document.elementFromPoint(x, y)
        return !!el?.closest('[data-transcript-scroller]') && !el.closest(`${wide}, button`)
      }
      // Well clear of wide content: the browser gives a finger just beside it to it.
      const clear = (x: number, y: number) => plain(x, y) && [-16, 16].every((by) => !document.elementFromPoint(x, y + by)?.closest(wide))
      for (let y = 70; y < innerHeight; y += 4) if (clear(near!, y) && clear(far!, y) && clear((near! + far!) / 2, y)) return y
      return 0
    },
    [near, far],
  )
  const y = await place()
  expectThat(y > 0, 'there is a place to swipe from')
  const at = (l: typeof left) => l.evaluate((el) => Math.round(el.getBoundingClientRect().left))

  let held = 0
  let wide = 0
  await drag([near, y], [far, y + 6], { hold: async () => ([held, wide] = [await at(left), await left.evaluate((el) => el.getBoundingClientRect().width)]) })
  await rest()
  expectThat((await left.count()) === 1 && (await at(left)) === 0, 'swiping right in a chat opens the list')
  // It stops once it's all in, as a tablet's narrower list is well before the finger lifts.
  const under = Math.min(0, Math.round(far - near - wide))
  expectThat(Math.abs(held - under) <= (far - near) / 10 + 8, `the list follows the finger (${held} px, finger ${under})`)
  expectThat(await page.evaluate(() => !document.activeElement?.matches(':focus-visible') || !!(document.activeElement as HTMLElement).dataset.quietFocus?.length || 'quietFocus' in (document.activeElement as HTMLElement).dataset), 'no focus ring on the list opened by a finger')
  await shot('swipe-1-list')
  await drag([far, y], [near, y])
  await rest()
  expectThat((await left.count()) === 0, 'swiping left on the list goes back to the chat')

  await drag([far, y], [near, y], { hold: () => Promise.resolve(shot('swipe-2-right-held')) })
  await rest()
  expectThat((await right.count()) === 1, 'swiping left in a chat opens the right sidebar')
  await drag([near, y], [far, y])
  await rest()
  expectThat((await right.count()) === 0, 'swiping right on it closes it')

  // Short and slow: back where it was. Then turned round midway.
  await drag([near, y], [near + 60, y], { hold: () => page.waitForTimeout(200) })
  await rest()
  expectThat((await left.count()) === 0, 'a short drag goes back')
  await touch.down([near, y])
  for (const x of [near + 30, far - 40, far, far - 60, near + 60, near + 20]) {
    await touch.move([x, y])
    await page.waitForTimeout(30)
  }
  await touch.up()
  await rest()
  expectThat((await left.count()) === 0, 'turned round midway, it goes back')
  await drag([4, y], [far, y])
  await rest()
  expectThat((await left.count()) === 0, "a swipe from the screen's edge is the browser's")

  // Up and down only scrolls; the middle of the transcript has both ways to go.
  const scroller = page.locator('[data-transcript-scroller]')
  await scroller.evaluate((el) => (el.scrollTop = (el.scrollHeight - el.clientHeight) / 2))
  await page.waitForTimeout(300)
  // A tall screen may show the whole chat: then there's nothing to scroll.
  const scrolls = await scroller.evaluate((el) => el.scrollHeight - el.clientHeight > 80)
  const top = await scroller.evaluate((el) => el.scrollTop)
  await drag([width / 2, height * 0.5], [width / 2 + 30, height * 0.25])
  await page.waitForTimeout(300)
  expectThat((await page.locator('[data-sheet]').count()) === 0, 'a mostly vertical drag opens nothing')
  if (name === 'chromium' && scrolls) expectThat((await scroller.evaluate((el) => el.scrollTop)) > top + 20, 'and scrolls the chat')

  // Wide code scrolls under the finger, and never opens a sidebar, even at its end.
  const code = page.locator('.code-block pre').last()
  await code.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await page.waitForTimeout(300)
  const box = (await code.boundingBox())!
  const cy = box.y + box.height / 2
  for (const [from, to] of [[far - 20, near], [near, far - 20]] as const) {
    await drag([from, cy], [to, cy])
    await page.waitForTimeout(400)
    if (to === near && name === 'chromium') expectThat((await code.evaluate((el) => el.scrollLeft)) > 20, 'wide code scrolls sideways')
  }
  expectThat((await page.locator('[data-sheet]').count()) === 0, 'swiping over wide code opens nothing')

  // The button still works right after a swipe, and closes with its own motion.
  await page.locator('[data-chat-header] :is([data-back], [aria-label="Left sidebar"])').tap()
  await left.waitFor()
  await rest()
  expectThat((await at(left)) === 0, 'the ‹ still opens the list after a swipe')
  const spaces = await left.locator('[data-chat-id]').evaluateAll((all) => all.map((el) => ({ name: (el as HTMLElement).innerText.trim().split('\n')[0]!, box: el.getBoundingClientRect().toJSON() as DOMRect })))
  const title = async () => (await page.locator('[data-chat-header]').innerText()).split('\n')[0]!.trim()
  const start = await title()
  const pair = [spaces.find((s) => s.name === start)!, spaces.at(-1)!]
  await drag([far, y], [near, y])
  await rest()

  // The first tap after a swipe opens the space it hit, while the list still slides in and once it's there: a browser may
  // take it for one that stops a fling, and send no click. An even number of them, so it ends where it began.
  let now = start
  const missed: number[] = []
  const waits = [0, 60, 120, 180, 250, 350, 500, 900]
  for (const wait of waits) {
    // A chat with nothing in it has the strip under its header.
    const from = (await place()) || 75
    let opens = false
    await drag([near, from], [far, from], { ms: 200, hold: async () => (opens = (await left.count()) === 1) })
    if (!opens) expectThat(false, `the swipe before a tap opens the list, in ${now}`)
    await page.waitForTimeout(wait)
    const { name: to, box } = pair.find((s) => s.name !== now)!
    await touch.down([box.x + box.width * 0.4, box.y + box.height / 2])
    await page.waitForTimeout(50)
    await touch.up()
    const went = await page.waitForFunction((to) => document.querySelector('[data-chat-header]')?.textContent?.includes(to), to, { timeout: 1500 }).then(() => true, () => false)
    if (went) now = to
    else missed.push(wait)
    if (await left.count()) await drag([far, from], [near, from])
    await rest()
  }
  expectThat(!missed.length, `the first tap after a swipe opens the space it hit${missed.length ? `; missed ${missed.join(', ')} ms after` : ''}`)
}
