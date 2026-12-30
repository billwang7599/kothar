// The on-screen keyboard, for check.ts: Playwright has none, so the page's visual viewport is a stand-in the check
// shrinks as iOS does (the window keeps its full height, the keyboard is drawn over it). keyboardPass opens every
// screen with something to type in, puts each field at the bottom of what shows, focuses it with the keyboard up, and
// expects the field and its first results above the keyboard, then everything back where it was once it's down.
import type { Locator, Page } from 'playwright'

/** Runs before the page's own code: window.visualViewport is ours, and __keyboard(px, pan) raises and lowers it. */
export const FAKE_KEYBOARD = () => {
  const real = window.visualViewport!
  const now = { keyboard: 0, pan: 0 }
  class FakeViewport extends EventTarget {
    get height() {
      return window.innerHeight - now.keyboard
    }
    get width() {
      return real.width
    }
    get offsetTop() {
      return now.pan
    }
    get pageTop() {
      return now.pan
    }
    offsetLeft = 0
    pageLeft = 0
    scale = 1
  }
  const view = new FakeViewport()
  real.addEventListener('resize', () => view.dispatchEvent(new Event('resize')))
  Object.defineProperty(window, 'visualViewport', { value: view, configurable: true })
  Object.assign(window, {
    __keyboard(px: number, pan = 0) {
      Object.assign(now, { keyboard: px, pan })
      view.dispatchEvent(new Event('resize'))
      view.dispatchEvent(new Event('scroll'))
    },
  })
}

/** How tall the keyboard is there: an iPhone's or iPad's with its bar over the keys. */
export const keyboardPx = ({ width, height }: { width: number; height: number }) => (Math.min(width, height) >= 600 ? 420 : width > height ? 200 : 336)

const raise = async (page: Page, px: number, pan = 0) => {
  await page.evaluate(([px, pan]) => (window as unknown as { __keyboard(px: number, pan: number): void }).__keyboard(px!, pan!), [px, pan])
  // A few frames: the inset is written on the event, and what follows it (a menu's place, the field) a frame or two on.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))))))
}

const FIELDS = 'input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]):not([type=color]), textarea, [contenteditable=true]'

export type Seen = { screen: string; field: string; state: 'fine' | 'its end is under the keyboard' | 'partly hidden' | 'hidden'; rows?: string; back: boolean }

/** Every field showing in `scope`, one at a time: at the pane's bottom, focused, the keyboard up, measured, down again. */
export async function probe(page: Page, screen: string, scope: Locator, keyboard: number): Promise<Seen[]> {
  const count = await scope.evaluate((root, FIELDS) => {
    document.querySelectorAll('[data-probe]').forEach((el) => el.removeAttribute('data-probe'))
    let n = 0
    for (const el of root.querySelectorAll<HTMLElement>(FIELDS)) {
      const b = el.getBoundingClientRect()
      if (!b.width || !b.height || !el.checkVisibility({ visibilityProperty: true }) || (el as HTMLInputElement).disabled || el.closest('[inert]')) continue
      el.dataset.probe = String(n++)
    }
    return n
  }, FIELDS)
  const seen: Seen[] = []
  let again = -1
  for (let i = 0; i < count; i++) {
    const field = page.locator(`[data-probe="${i}"]`)
    if (!(await field.count())) continue
    const before = await field.evaluate((el: HTMLElement) => {
      el.scrollIntoView({ block: 'end' })
      el.focus({ preventScroll: true })
      const layer = el.closest('[role=dialog], [role=listbox], [data-radix-popper-content-wrapper]') ?? document.getElementById('root')!
      const b = layer.getBoundingClientRect()
      return [b.top, b.height, document.activeElement === el ? 1 : 0]
    })
    if (!before[2]) throw new Error(`field ${i} doesn't take focus: ${await field.evaluate((el) => el.outerHTML.slice(0, 200))}`)
    await raise(page, keyboard)
    const r = await field.evaluate((el: HTMLElement, keyboard) => {
      const b = el.getBoundingClientRect()
      const cut = (el: Element) => {
        let [top, bottom] = [0, innerHeight - keyboard]
        for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
          const st = getComputedStyle(p)
          if (st.overflowY !== 'visible' && st.display !== 'contents') {
            const c = p.getBoundingClientRect()
            top = Math.max(top, c.top)
            // Less what the ↓ button's fade hides at the chat's end.
            const fade = p.matches('[data-jump-lane]') && st.maskImage !== 'none' ? parseFloat(st.getPropertyValue('--jump-lane')) + 20 : 0
            bottom = Math.min(bottom, c.bottom - fade)
          }
          if (st.position === 'fixed') break
        }
        const b = el.getBoundingClientRect()
        return Math.min(b.bottom, bottom) - Math.max(b.top, top)
      }
      // Nothing lies over either end of it (a floating button).
      const covered = [b.left + 12, b.right - 12].some((x) => {
        const top = document.elementFromPoint(x, b.top + Math.min(b.height, 44) / 2)
        return top && !el.parentElement!.contains(top) && !top.contains(el)
      })
      const shows = covered ? Math.min(cut(el), 20) : cut(el)
      const layer = el.closest('[role=dialog], [data-radix-popper-content-wrapper]')
      // The layer ends above the keyboard, so what's in it can be scrolled to; one that fills the window, by its padding.
      const inside = !layer || layer.getBoundingClientRect().bottom - parseFloat(getComputedStyle(layer).paddingBottom) <= innerHeight - keyboard + 1 || layer.matches('[data-sheet]')
      const rows = layer ? [...layer.querySelectorAll('[role=option], [role=menuitem]')].filter((r) => r.getBoundingClientRect().height > 0) : []
      const name = el.getAttribute('aria-label') || (el as HTMLInputElement).placeholder || (el as HTMLInputElement).labels?.[0]?.textContent || el.tagName
      return { inside, name: name.trim().replace(/\s+/g, ' ').slice(0, 50), part: shows / Math.min(b.height, 44), rows: rows.length, rowsSeen: rows.filter((r) => cut(r) >= Math.min(r.getBoundingClientRect().height, 40) - 1).length }
    }, keyboard)
    await raise(page, 0)
    const after = await field.evaluate((el) => {
      const layer = el.closest('[role=dialog], [role=listbox], [data-radix-popper-content-wrapper]') ?? document.getElementById('root')!
      const b = layer.getBoundingClientRect()
      return [b.top, b.height]
    })
    // A field in a scrolling pane may rest elsewhere in it once shown; its layer, never.
    const back = Math.abs(before[0]! - after[0]!) < 1.5 && Math.abs(before[1]! - after[1]!) < 1.5
    // Results that came in meanwhile change the layer's height too: a second look tells them from a layer that stays put.
    if (!back && again !== i) {
      again = i--
      continue
    }
    seen.push({
      screen,
      field: r.name,
      state: r.part >= 0.97 ? (r.inside ? 'fine' : 'its end is under the keyboard') : r.part > 0.1 ? 'partly hidden' : 'hidden',
      ...(r.rows && { rows: `${r.rowsSeen} of ${r.rows}` }),
      back,
    })
  }
  return seen
}

/**
 * The ↓ button and its fade are gone while a question's own answer has the cursor, and back once that field is taken
 * away with the cursor in it: another option picked. Clicked by script, as a tap focuses no button on an iPhone. Safari
 * sends no focusout then. Returns what's wrong, if anything.
 */
async function jumpBack(page: Page, px: number) {
  const other = page.locator('[data-question] input').last()
  if (!(await other.count())) await page.locator('[data-label="Other"]').last().click()
  await other.focus()
  await raise(page, px)
  // Up from the end, so the button is due.
  const shows = (want: boolean) =>
    page
      .waitForFunction(
        (want) => {
          const list = document.querySelector<HTMLElement>('[data-transcript-scroller]')!
          list.scrollTop = 0
          const lane = list.nextElementSibling?.querySelector(':scope > .bottom-full')
          return list.hasAttribute('data-jump-lane') && !!lane && (getComputedStyle(list).maskImage !== 'none') === want && (getComputedStyle(lane).display !== 'none') === want
        },
        want,
        { polling: 'raf', timeout: 4000 },
      )
      .then(() => true, () => false)
  const hidden = await shows(false)
  await page.locator('[data-label="Euro"]').last().evaluate((el: HTMLElement) => el.click())
  await other.waitFor({ state: 'detached' })
  const back = await shows(true)
  await raise(page, 0)
  return !hidden ? 'the ↓ button covers the field being typed in' : back ? '' : 'the ↓ button stays hidden after its field is taken away'
}

const quietly = <T>(p: Promise<T>) => p.catch(() => undefined)

/**
 * Opens each screen that takes typing, over a chat with messages, and probes its fields. `script` picks the fake
 * engine's next reply. A screen that doesn't open is reported by name, never skipped silently.
 */
export async function keyboardPass(page: Page, size: { width: number; height: number }, script: (name: string) => void, shot: (step: string) => unknown) {
  const px = keyboardPx(size)
  const seen: Seen[] = []
  const missed: string[] = []
  const mod = 'Control'
  const closeAll = async () => {
    for (let i = 0; i < 6; i++) {
      if (!(await page.locator('[role=dialog], [role=alertdialog], [role=menu], [role=listbox]').count())) break
      await page.keyboard.press('Escape')
      await page.waitForTimeout(150)
    }
  }
  const at = async (screen: string, open: () => Promise<unknown>, scope: () => Locator, opts: { keep?: boolean; shot?: string; maybe?: boolean } = {}) => {
    try {
      await open()
      const layer = scope().last()
      await layer.waitFor({ timeout: 4000 })
      // Past its way in, and its results all there: the same height for a few looks in a row.
      await page.waitForTimeout(700)
      await layer.evaluate(async (el) => {
        for (let same = 0, looks = 0, last = -1; same < 5 && looks < 60; looks++) {
          const { height } = el.getBoundingClientRect()
          same = height === last ? same + 1 : 0
          last = height
          await new Promise((r) => setTimeout(r, 80))
        }
      })
      const found = await probe(page, screen, layer, px)
      if (!found.length && !opts.maybe) missed.push(`${screen}: no field in it`)
      seen.push(...found)
      if (opts.shot) {
        await quietly(layer.locator('input, textarea').first().evaluate((el: HTMLElement) => el.focus({ preventScroll: true })))
        await raise(page, px)
        await shot(opts.shot)
        await raise(page, 0)
      }
    } catch (e) {
      missed.push(`${screen}: ${String(e).split('\n')[0]}`)
      await shot(`missed-${missed.length}`)
    }
    if (!opts.keep) await closeAll()
  }
  const popup = () => page.locator('[data-popup]')
  const dialog = () => page.locator('[role=dialog]')
  const box = page.locator('[data-composer] textarea')
  const root = () => page.locator('#root')

  await at('Chat: message box', async () => {}, root, { shot: 'kb-chat' })
  await at('Search (⌘O)', () => page.keyboard.press(`${mod}+o`).then(() => page.keyboard.type('e')), dialog, { shot: 'kb-search' })
  await at('Command palette (⌘P)', () => page.keyboard.press(`${mod}+p`), dialog, { shot: 'kb-commands' })
  await at('Actions (⌘K)', () => page.keyboard.press(`${mod}+k`), dialog, { shot: 'kb-actions', maybe: true })
  await at('Find in chat', () => page.keyboard.press(`${mod}+f`), () => page.locator('[data-find-bar]'), { shot: 'kb-find' })
  await page.keyboard.press('Escape')
  await at('Model menu', () => box.click().then(() => page.locator('[data-composer] button').filter({ hasText: 'fake-small', visible: true }).first().click()), () => page.locator('[role=listbox], [role=menu]').last(), { shot: 'kb-model', maybe: true })
  await box.fill('/')
  await box.press('End')
  await raise(page, px)
  const tray = await page.locator('[data-slash-tray]').evaluate((el) => el.getBoundingClientRect().top).catch(() => undefined)
  if (tray === undefined) missed.push('/ skills: no tray')
  else seen.push({ screen: '/ skills tray', field: 'Skills', state: tray >= -1 ? 'fine' : 'partly hidden', back: true })
  await shot('kb-slash')
  await raise(page, 0)
  await box.fill('')
  // A question's own answer, in the card at the transcript's end.
  script('question')
  await box.fill('Ask me')
  await page.locator('[data-send-or-stop="send"]').click()
  await at('Question: other answer', () => page.locator('[data-label="Other"]').last().click(), () => page.locator('[data-transcript-scroller]'), { shot: 'kb-question' })
  const back = await jumpBack(page, px).catch((e) => String(e).split('\n')[0]!)
  if (back) missed.push(`Question: ${back}`)
  await quietly(page.getByRole('button', { name: 'Skip', exact: true }).last().click({ timeout: 2000 }))
  await page.waitForTimeout(500)

  await at('New space', () => page.keyboard.press('Alt+Shift+N'), dialog, { shot: 'kb-new-space' })
  await at('Inbox', () => page.keyboard.press(`${mod}+Shift+E`), () => page.locator('[data-inbox-view]'), { maybe: true })
  if (await page.locator('[data-inbox-view]').count()) await page.keyboard.press(`${mod}+Shift+E`) // back to the chat

  // Settings: its search, then every page's fields, with the pages' add forms open.
  await at('Settings', () => page.keyboard.press(`${mod}+,`), popup, { keep: true, shot: 'kb-settings' })
  // A narrow window's pages are in one menu, a wider one's in a list of tabs.
  const menu = page.locator('[data-popup] [role=combobox]').first()
  const listed = (await page.locator('[data-popup] [role=tab]').count()) > 1
  if (!listed) await menu.click()
  const names = await page.locator(listed ? '[data-popup] [role=tab]' : '[role=listbox] [role=option]').allInnerTexts()
  if (!listed) await page.keyboard.press('Escape')
  if (names.length < 5) missed.push(`Settings: only ${names.length} pages found`)
  for (const text of names) {
    const name = text.trim().split('\n')[0]!
    // Opened afresh for each page, as a form left open on one stays over the next.
    await closeAll()
    await page.keyboard.press(`${mod}+,`)
    await quietly(popup().waitFor({ timeout: 3000 }))
    if (listed) await quietly(page.locator('[data-popup] [role=tab]').filter({ hasText: name }).first().click({ timeout: 2000 }))
    else {
      await quietly(menu.click({ timeout: 2000 }))
      await quietly(page.getByRole('option', { name, exact: true }).first().click({ timeout: 2000 }))
    }
    await page.waitForTimeout(250)
    // Folded sections first (each may hold more), then the add forms.
    for (const more of await page.locator('[data-popup] [role=tabpanel] details:not([open]) > summary').elementHandles()) await quietly(more.click({ timeout: 600 }))
    for (const fold of await page.locator('[data-popup] [role=tabpanel] button[aria-expanded=false]:not([aria-haspopup])').all()) await quietly(fold.click({ timeout: 600 }))
    for (const more of await page.locator('[data-popup] [role=tabpanel] button').filter({ hasText: /^(Add|New|Connect)/ }).all()) await quietly(more.click({ timeout: 600 }))
    await page.waitForTimeout(150)
    const extra = await page.locator('[role=dialog]').count()
    // A menu one of them opened keeps the focus from every field: away with it. Closing, it hands the focus back to its
    // button just after it's gone, so wait for that too, or it takes the focus from the field probed next.
    const menus = page.locator('[role=menu], [role=listbox]')
    if (await menus.count()) {
      await page.keyboard.press('Escape')
      await quietly(page.waitForFunction(() => !document.querySelector('[role=menu], [role=listbox]'), undefined, { timeout: 3000 }))
      await page.evaluate(() => new Promise<void>((done) => setTimeout(done, 0)))
    }
    const panel = extra > 1 ? page.locator('[role=dialog]').last() : page.locator('[data-popup] [role=tabpanel]:visible').last()
    if (await panel.count()) {
      const found = await probe(page, `Settings → ${name}${extra > 1 ? ' (dialog)' : ''}`, panel, px).catch((e): Seen[] => (missed.push(`Settings → ${name}: ${String(e).split('\n')[0]}`), []))
      seen.push(...found)
      if (found.length && ['Agents', 'Permissions'].includes(name)) {
        await panel.locator('[data-probe]').last().evaluate((el: HTMLElement) => (el.scrollIntoView({ block: 'end' }), el.focus({ preventScroll: true })))
        await raise(page, px)
        await shot(`kb-settings-${name.toLowerCase()}`)
        await raise(page, 0)
      }
    }
  }
  await closeAll()
  await at('Marketplace', () => page.keyboard.press('Alt+Shift+X'), popup, { shot: 'kb-marketplace' })

  // The list: its own fields, and a rename in place.
  await quietly(page.locator('[data-chat-header] :is([data-back], [aria-label="Left sidebar"])').click({ timeout: 2000 }))
  await page.waitForTimeout(400)
  const list = () => page.locator('[data-sheet]')
  await at('Spaces list: rename', async () => {
    await page.locator('button[aria-label="More for Recipes"]').first().click()
    await page.getByRole('option', { name: /^Rename/ }).or(page.getByRole('menuitem', { name: /^Rename/ })).first().click()
  }, list, { shot: 'kb-rename' })
  await closeAll()
  // The right sidebar's panels.
  await at('Right sidebar', () => page.keyboard.press(`${mod}+]`), () => page.locator('aside[aria-label="Right sidebar"]'), { shot: 'kb-right', maybe: true })
  await closeAll()
  // The page pans under a focused field (iOS): everything stays in what's left showing.
  await page.keyboard.press(`${mod}+o`)
  await quietly(dialog().waitFor({ timeout: 3000 }))
  await raise(page, px, 60)
  const panned = await dialog().last().evaluate((el, px) => {
    const b = el.getBoundingClientRect()
    return b.top >= 60 && b.bottom <= innerHeight - px + 60 + 1
  }, px)
  await raise(page, 0)
  await closeAll()
  return { seen, missed, panned }
}
