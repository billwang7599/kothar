// The message box and the chat over it on a phone, by touch (DESIGN.md → Touch), for phone/check.ts: one line at rest and
// two rows in use, the chat left over a keyboard, what a long message may take, the keyboard staying after Send and
// going when the transcript is pulled down, and the user's own messages as wide as they may be. The keyboard is a
// stand-in: neither headless browser has one, so the visual viewport is made to say it's up, as a phone's does.
import type { Page } from 'playwright'

type Expect = (ok: boolean, what: string) => void

/** Before the page loads: a visual viewport that `__keyboard(px)` makes shorter, as a phone's keyboard does. */
export const fakeKeyboard = () => {
  let px = 0
  const view = Object.defineProperties(new EventTarget(), {
    height: { get: () => innerHeight - px },
    width: { get: () => innerWidth },
    offsetTop: { value: 0 },
    offsetLeft: { value: 0 },
    scale: { value: 1 },
  })
  Object.defineProperty(window, 'visualViewport', { value: view, configurable: true })
  Object.assign(window, {
    __keyboard: (next: number) => {
      px = next
      view.dispatchEvent(new Event('resize'))
    },
  })
}

const settled = (page: Page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))

/** The parts' heights, how much of the chat shows between its own padding, and whether the newest row is in view. */
const measure = (page: Page) =>
  page.evaluate(() => {
    const box = document.querySelector('[data-composer] [data-hairline="outline"]')!.getBoundingClientRect()
    const list = document.querySelector<HTMLElement>('[data-transcript-scroller]')!
    const pad = getComputedStyle(list)
    return {
      box: Math.round(box.height),
      chat: Math.round(list.clientHeight - parseFloat(pad.paddingTop) - parseFloat(pad.paddingBottom)),
      fromEnd: Math.round(list.scrollHeight - list.clientHeight - list.scrollTop),
      inBox: document.activeElement?.matches('[data-composer] textarea') ?? false,
    }
  })

export async function checkComposer(page: Page, tag: string, expectThat: Expect, play: (script: string) => void) {
  const { width, height } = page.viewportSize()!
  const upright = height > width
  const keyboard = async (up: boolean) => {
    await page.evaluate((px) => (window as unknown as { __keyboard(px: number): void }).__keyboard(px), up ? (upright ? 344 : 200) : 0)
    await settled(page)
  }
  const box = page.locator('[data-composer] textarea')
  await box.blur()
  // Until the browser has reported it: a scroll still on its way as the keyboard opens reads as the user leaving the end.
  await page.locator('[data-transcript-scroller]').evaluate((el) => new Promise<void>((done) => {
    if (el.scrollHeight - el.clientHeight - el.scrollTop < 1) return done()
    el.addEventListener('scroll', () => done(), { once: true })
    el.scrollTop = el.scrollHeight
  }))
  await settled(page)
  const rest = await measure(page)
  expectThat(rest.box <= 48, `${tag}: at rest the message box is one line (${rest.box} px)`)
  const model = page.locator('[data-composer] button[aria-label="Model"], [data-composer] [role="combobox"]').first()
  expectThat(!(await model.isVisible()), `${tag}: at rest only + and Send show in the box`)

  await box.tap()
  await keyboard(true)
  await page.waitForFunction(() => {
    const list = document.querySelector('[data-transcript-scroller]')!
    return list.scrollHeight - list.clientHeight - list.scrollTop <= 1
  }, undefined, { timeout: 3000 }).catch(() => {})
  const typing = await measure(page)
  expectThat(await model.isVisible(), `${tag}: in use the box shows the model and permissions`)
  expectThat(typing.chat >= (upright ? 290 : 60), `${tag}: with the keyboard up ${typing.chat} px of chat show`)
  expectThat(typing.fromEnd <= 1, `${tag}: the newest message stays in view as the keyboard opens (${typing.fromEnd} px from the end)`)
  await box.fill(Array.from({ length: 16 }, (_, i) => `Line ${i + 1}`).join('\n'))
  await settled(page)
  const long = await measure(page)
  expectThat(long.chat >= (upright ? 160 : 30), `${tag}: a 16-line message leaves ${long.chat} px of chat over it`)

  play('reply')
  await box.fill('Sent with the keyboard up')
  await page.locator('[data-send-or-stop="send"]').tap()
  await page.getByRole('article').filter({ hasText: 'Sent with the keyboard up' }).waitFor()
  expectThat((await measure(page)).inBox, `${tag}: Send leaves the cursor in the box, so the keyboard stays`)

  // Approve, tapped with the cursor still in the box: the box shrinking as it lost focus moved the button from under it.
  play('command')
  await box.fill('Build it')
  await page.locator('[data-send]:enabled').tap()
  await page.getByRole('button', { name: 'Approve', exact: true }).last().tap()
  const built = await page.getByText('Built.').waitFor({ timeout: 8000 }).then(() => true, () => false)
  expectThat(built, `${tag}: Approve lands while the cursor is in the box`)

  // A finger pulls the transcript down to read back: the keyboard goes, as in Messages.
  await page.locator('[data-transcript-scroller]').evaluate((el) => {
    const touch = (type: string, clientY: number) => {
      const e = new Event(type, { bubbles: true, cancelable: true })
      el.dispatchEvent(Object.assign(e, { touches: [{ clientX: 100, clientY }] }))
    }
    touch('touchstart', 100)
    touch('touchmove', 140)
  })
  expectThat(!(await measure(page)).inBox, `${tag}: pulling the transcript down puts the keyboard away`)
  await keyboard(false)

  if (upright) {
    // One sentence in the user's bubble, its buttons under it, not beside it.
    const row = page.getByRole('article').filter({ hasText: 'Sent with the keyboard up' }).last().locator('[data-bubble-row]')
    const under = await row.evaluate((el) => {
      const bubble = el.querySelector('[data-find-text]')!.getBoundingClientRect()
      return [...el.querySelectorAll('button')].every((b) => b.getBoundingClientRect().top >= bubble.bottom)
    })
    expectThat(under, `${tag}: your message's Copy and ⋯ sit under it, leaving it the width`)
  }
  // Send stays greyed a moment after it's pressed (SendOrStop): the next check starts once it's ready again.
  await box.fill('Ready')
  await page.locator('[data-send]:enabled').waitFor()
  await box.fill('')
}
