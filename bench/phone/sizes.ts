// How big every control is for a finger, for check.ts (--part sizes): opens every screen a phone shows and measures each
// control there: the box it draws, its icon, and the area a finger lands on it (its touch-hit square, less what a pane
// clips off it). DESIGN.md → Touch: that area is at least 44 × 44, no two areas overlap, and an icon that is the
// whole button is at least 18 px. Words inside running text (links, file names) are left out, as WCAG's target-size rule does.
import type { Locator, Page } from 'playwright'
import { keyboardPx } from './keyboard.ts'

export type Sized = {
  screen: string
  name: string
  /** What it draws, and its icon (0 without one), in px. */
  box: [number, number]
  icon: number
  /** Only an icon, no words. */
  iconOnly: boolean
  /** Where a finger lands on it. */
  tap: [number, number]
  /** A row of a menu a button opened. */
  menuRow: boolean
  /** Neighbours whose finger area meets this one's. */
  overlaps: string[]
}

/** Measures what shows now, keeping each control's best look over several scroll positions (window.__sized). */
const measure = (page: Page) =>
  page.evaluate(() => {
    type Box = { left: number; top: number; right: number; bottom: number }
    type Entry = { name: string; box: [number, number]; icon: number; iconOnly: boolean; tap: [number, number]; menuRow: boolean; overlaps: Set<string> }
    const store = ((window as unknown as { __sized?: Map<Element, Entry> }).__sized ??= new Map())
    const CTRL = 'button, a[href], [role=button], [role=tab], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=switch], [role=checkbox], [role=radio], [role=option], [role=combobox], [role=slider], input:not([type=hidden]), select, textarea, summary'
    const name = (el: Element) => (el.getAttribute('aria-label') || (el as HTMLElement).innerText || (el as HTMLInputElement).placeholder || el.tagName).replace(/\s+/g, ' ').trim().slice(0, 48)
    const clipOf = (el: Element): Box => {
      const r = { left: 0, top: 0, right: innerWidth, bottom: innerHeight }
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const st = getComputedStyle(p)
        if (st.display !== 'contents' && (st.overflowX !== 'visible' || st.overflowY !== 'visible' || st.contentVisibility === 'auto')) {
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
    const scrollerOf = (el: Element) => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement)
        if (/auto|scroll/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight + 4) return p.getBoundingClientRect()
    }
    const cut = (b: Box, c: Box): Box => ({ left: Math.max(b.left, c.left), top: Math.max(b.top, c.top), right: Math.min(b.right, c.right), bottom: Math.min(b.bottom, c.bottom) })
    const layers = [...document.querySelectorAll('[role=dialog], [role=alertdialog], [role=menu], [role=listbox], [data-radix-popper-content-wrapper]')].filter((l) => l.getBoundingClientRect().height)
    const topLayer = layers.at(-1)?.closest('[role=dialog], [role=alertdialog], [data-radix-popper-content-wrapper]') ?? layers.at(-1)
    const shown: { el: Element; f: Box; b: Box }[] = []
    for (const el of (topLayer ?? document).querySelectorAll(CTRL)) {
      if (el.closest('[aria-hidden=true], [inert]') || (el.matches('a[href], button') && el.closest('p, li, td, h1, h2, h3, h4') && getComputedStyle(el).display === 'inline')) continue
      // A control a label or a row's own button stands for (a checkbox drawn inside it) is that control's.
      if (el.parentElement?.closest('button, [role=menuitem], [role=option]')) continue
      const st = getComputedStyle(el)
      if (st.visibility === 'hidden' || st.pointerEvents === 'none' && !(el as HTMLButtonElement).disabled || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
      const clip = clipOf(el)
      // An input inside a label takes a finger anywhere on the label.
      // A slider takes one anywhere along its track.
      const label = el.matches('input') ? el.closest('label') : el.matches('[role=slider]') ? el.parentElement : null
      const whole = (label ?? el).getBoundingClientRect()
      const own = el.getBoundingClientRect()
      const b = cut(whole, clip)
      if (b.right - b.left < 2 || b.bottom - b.top < 2 || own.width < 2) continue
      const [cx, cy] = [(b.left + b.right) / 2, (b.top + b.bottom) / 2]
      const top = document.elementFromPoint(cx, cy)
      if (!(el as HTMLButtonElement).disabled && top && !el.contains(top) && !label?.contains(top) && !top.contains(el)) continue
      const after = getComputedStyle(el, '::after')
      let f: Box = whole
      if (after.content !== 'none' && after.position === 'absolute') {
        const [w, h] = [Math.max(whole.width, parseFloat(after.width) || 0), Math.max(whole.height, parseFloat(after.height) || 0)]
        const [mx, my] = [whole.left + whole.width / 2, whole.top + whole.height / 2]
        // Where it says it is (the ⓘ's sits higher), or around the centre when the browser hands min() back unresolved.
        const px = (v: string) => (/^-?[\d.]+px$/.test(v) ? parseFloat(v) : undefined)
        const [x, y] = [px(after.left), px(after.top)]
        const left = x === undefined ? mx - w / 2 : Math.min(whole.left, whole.left + parseFloat(st.borderLeftWidth) + x)
        const top = y === undefined ? my - h / 2 : Math.min(whole.top, whole.top + parseFloat(st.borderTopWidth) + y)
        f = { left, top, right: left + w, bottom: top + h }
      }
      // Part of the way out of a pane that scrolls: it's whole once scrolled to, so it's measured then.
      const scroller = scrollerOf(el)
      if (scroller && (f.top < scroller.top - 1 || f.bottom > scroller.bottom + 1)) continue
      shown.push({ el, b, f: cut(f, clip) })
      const svgs = [...el.querySelectorAll('svg')].map((s) => s.getBoundingClientRect().width)
      const drawn = parseFloat(getComputedStyle(el, '::before').width)
      const icon = svgs.length ? Math.max(...svgs) : el.matches('[data-composer-more]') ? drawn || 0 : 0
      const words = ((el as HTMLElement).innerText ?? '').replace(/\s/g, '').length > 2
      const tap: [number, number] = [Math.round(shown.at(-1)!.f.right - shown.at(-1)!.f.left), Math.round(shown.at(-1)!.f.bottom - shown.at(-1)!.f.top)]
      const was = store.get(el)
      const best = was && Math.min(...was.tap) >= Math.min(...tap) ? was.tap : tap
      store.set(el, { name: name(el), box: [Math.round(own.width), Math.round(own.height)], icon: Math.round(icon * 10) / 10, iconOnly: !words && el.matches('button, a, summary, [role=button]'), tap: best, menuRow: el.matches('[data-menu] [role^=menuitem], [data-side] [role=option]'), overlaps: was?.overlaps ?? new Set() })
    }
    for (let i = 0; i < shown.length; i++)
      for (let j = i + 1; j < shown.length; j++) {
        const [A, B] = [shown[i]!, shown[j]!]
        if (A.el.contains(B.el) || B.el.contains(A.el)) continue
        // What floats over a scrolling list meets whatever passes under it.
        if ([A, B].some((c) => c.el.getAttribute('aria-label')?.startsWith('Scroll to'))) continue
        const w = Math.min(A.f.right, B.f.right) - Math.max(A.f.left, B.f.left)
        const h = Math.min(A.f.bottom, B.f.bottom) - Math.max(A.f.top, B.f.top)
        if (w <= 1 || h <= 1) continue
        // One drawn wholly on the other (a row's ⋯ on the row) is the row's own; it only has to be on top.
        const on = (a: Box, b: Box) => a.left >= b.left - 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1
        if (on(A.b, B.b) || on(B.b, A.b)) continue
        store.get(A.el)!.overlaps.add(`${name(B.el)} (${Math.round(w)}×${Math.round(h)})`)
        store.get(B.el)!.overlaps.add(`${name(A.el)} (${Math.round(w)}×${Math.round(h)})`)
      }
  })

/** Every control in what's open now, its longest pane scrolled through. */
export async function sizesOn(page: Page, screen: string): Promise<Sized[]> {
  await page.evaluate(() => delete (window as unknown as { __sized?: unknown }).__sized)
  await measure(page)
  for (let step = 0; step < 14; step++) {
    const moved = await page.evaluate((first) => {
      const layers = [...document.querySelectorAll('[role=dialog], [role=alertdialog], [role=menu], [role=listbox]')].filter((l) => l.getBoundingClientRect().height)
      const root = layers.at(-1) ?? document.getElementById('root')!
      const panes = [root, ...root.querySelectorAll<HTMLElement>('*')].filter((p): p is HTMLElement => /auto|scroll/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight + 4 && p.clientHeight > 80 && !p.matches('textarea'))
      const pane = panes.sort((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth)[0]
      if (!pane) return false
      const was = pane.scrollTop
      pane.scrollTop = first ? 0 : was + pane.clientHeight * 0.6
      return first || pane.scrollTop > was + 1
    }, step === 0)
    if (!moved) break
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    await measure(page)
  }
  const found = await page.evaluate(() => {
    const store = (window as unknown as { __sized: Map<Element, { name: string; box: [number, number]; icon: number; iconOnly: boolean; tap: [number, number]; menuRow: boolean; overlaps: Set<string> }> }).__sized
    return [...store.values()].map((e) => ({ ...e, overlaps: [...e.overlaps] }))
  })
  // The same control many times over (a menu's rows, a reply's Copy) is one line, at its smallest.
  const seen = new Map<string, Sized>()
  for (const e of found) {
    const key = `${e.name}|${e.box}|${e.icon}`
    const was = seen.get(key)
    if (!was || Math.min(...e.tap) < Math.min(...was.tap) || e.overlaps.length > was.overlaps.length) seen.set(key, { screen, ...e })
  }
  return [...seen.values()]
}

let waits = 0
/**
 * What's open has landed: no sheet sliding in or out (one that's in has dropped its transform, controls.tsx SHEET_IN), no
 * animation running, nothing still loading, and every layer the same size, place and contents for 20 frames. Never a fixed
 * time: on a busy machine a slide can start later than any time picked here.
 */
export const atRest = (page: Page) =>
  page.waitForFunction(
    (wait) => {
      const w = window as unknown as { __rest?: { wait: number; last: string; same: number } }
      if (w.__rest?.wait !== wait) w.__rest = { wait, last: '', same: 0 }
      const moving =
        [...document.querySelectorAll('[data-sheet]')].some((sheet) => sheet.getAttribute('data-state') !== 'open' || getComputedStyle(sheet).transform !== 'none') ||
        !!document.querySelector('[data-loading], [data-tool-frame-loading]') ||
        // One that follows the scrolling (the header's rule) counts as running for good.
        document.getAnimations().some((a) => a.timeline === document.timeline && a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity)
      const now = [document.getElementById('root')!, ...document.querySelectorAll('[role=dialog], [role=alertdialog], [role=menu], [role=listbox], [data-find-bar]')]
        .map((layer) => {
          const { left, top, width, height } = layer.getBoundingClientRect()
          return [left, top, width, height, getComputedStyle(layer).opacity, layer.querySelectorAll('*').length].join(' ')
        })
        .join('|')
      w.__rest.same = !moving && now === w.__rest.last ? w.__rest.same + 1 : 0
      w.__rest.last = now
      return w.__rest.same >= 20
    },
    ++waits,
    { polling: 'raf' },
  )

const quietly = <T>(p: Promise<T>) => p.catch(() => undefined)

/** The screens in four parts, each with a Kothar of its own, so they run side by side. */
export const SIZES_GROUPS = ['chat', 'menus', 'over', 'settings'] as const
export type SizesGroup = (typeof SIZES_GROUPS)[number]

/** Opens a part's screens by the ways check.ts knows and measures each. A screen that doesn't open is named, never skipped silently. */
export async function sizesPass(page: Page, group: SizesGroup, size: { width: number; height: number }, script: (name: string) => void, shot: (step: string) => unknown) {
  const seen: Sized[] = []
  const missed: string[] = []
  const box = page.locator('[data-composer] textarea')
  const closeAll = async () => {
    for (let i = 0; i < 6; i++) {
      if (!(await page.locator('[role=dialog], [role=alertdialog], [role=menu], [role=listbox]').count())) break
      await page.keyboard.press('Escape')
      await atRest(page)
    }
  }
  const at = async (screen: string, open: () => Promise<unknown>, layer?: () => Locator, keep = false) => {
    try {
      await open()
      await layer?.().last().waitFor({ timeout: 4000 })
      await atRest(page)
      await shot(`sizes-${screen.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`)
      seen.push(...(await sizesOn(page, screen)))
    } catch (e) {
      missed.push(`${screen}: ${String(e).split('\n')[0]}`)
      await shot(`sizes-missed-${missed.length}`)
    }
    if (!keep) await closeAll()
  }
  const send = async (text: string, reply: string) => {
    script(reply)
    await box.fill(text)
    await page.locator('[data-send]:enabled').tap()
  }
  const toEnd = () => page.locator('[data-transcript-scroller]').evaluate((el) => void (el.scrollTop = el.scrollHeight))
  const popup = () => page.locator('[data-popup]')
  const dialog = () => page.locator('[role=dialog]')
  const menu = () => page.locator('[role=menu], [role=listbox], [role=dialog]')
  const LIST = '[data-chat-header] :is([data-back], [aria-label="Left sidebar"])'

  if (group === 'chat') {
    await at('Chat', () => box.blur())
    await at('Message box, focused', () => box.tap())
    await at('Message box, a draft', () => box.fill('A message typed on the phone, long enough to wrap onto a second line'))
    await box.fill('')
    await at('Model menu', () => box.tap().then(() => page.locator('[data-composer] button').filter({ hasText: 'fake-small', visible: true }).first().tap()), menu)
    await at('Permissions menu', () => box.tap().then(() => page.locator('[data-composer] button[aria-label*="ermission" i]').first().tap()), menu)
    const more = page.locator('[data-composer-more]')
    if (await more.isVisible()) await at('Message box, + menu', () => more.tap(), menu)
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
    await at('Message box, files', async () => {
      await page.locator('[data-composer] input[type=file]').setInputFiles([
        { name: 'photo.png', mimeType: 'image/png', buffer: png },
        { name: 'invoices-2026.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b\n1,2\n') },
      ])
      await page.locator('[data-composer] img[alt="photo.png"]').waitFor()
    })
    for (const remove of await page.locator('[data-composer] button[aria-label^="Remove "]').all()) await quietly(remove.tap({ timeout: 1500 }))
    for (let i = 0; i < 3 && (await page.locator('[data-composer] button[aria-label^="Remove "]').count()); i++) await quietly(page.locator('[data-composer] button[aria-label^="Remove "]').first().tap({ timeout: 1500 }))
    await at('Approval', async () => {
      await send('Build it', 'command')
      await page.getByRole('button', { name: 'Approve', exact: true }).last().waitFor()
      await toEnd()
    })
    await quietly(page.getByRole('button', { name: 'Approve', exact: true }).last().tap({ timeout: 2000 }))
    await quietly(page.getByText('Built.').last().waitFor({ timeout: 5000 }))
    await at('Question', async () => {
      await send('Ask me', 'question')
      await page.locator('[data-label="Other"]').last().waitFor()
      await toEnd()
    })
    await quietly(page.getByRole('button', { name: 'Skip', exact: true }).last().tap({ timeout: 2000 }))
    await at('Plan', async () => {
      // Plan first is in the narrow box's + menu, or its mode menu.
      await ((await more.isVisible()) ? more : page.locator('[data-composer] button[aria-label="Mode for your next message"]')).tap()
      await page.locator('[role=menu] [role^=menuitem], [role=listbox] [role=option]').filter({ hasText: 'Plan first' }).first().tap()
      await page.keyboard.press('Escape')
      await send('Plan it', 'plan')
      await page.locator('[data-note-view]').last().getByRole('button', { name: 'Approve', exact: true }).waitFor()
      await toEnd()
    })
    // Last, as the message it queues would hold the rest back.
    await at('Running, a message queued', async () => {
      await send('Write a long one', 'slow')
      await page.locator('[data-send-or-stop="stop"]').waitFor()
      await send('Then check the totals too', 'reply')
      await page.getByText('Then check the totals too').last().waitFor()
      await toEnd()
    })
  }
  if (group === 'menus') {
    // The message box's menus as they open while typing: over the keyboard, whole or scrolling inside, never under it.
    const up = keyboardPx(size)
    const keyboard = (px: number) =>
      page.evaluate((px) => {
        ;(window as unknown as { __keyboard(px: number): void }).__keyboard(px)
        return new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
      }, px)
    const more = page.locator('[data-composer-more]')
    const triggers: [string, Locator][] = [
      ['+', (await more.isVisible()) ? more : page.locator('[data-composer] button[aria-label="Mode for your next message"]')],
      ['Model', page.locator('[data-composer] button[aria-label="Model"], [data-composer] [role=combobox]').first()],
      ['Permissions', page.locator('[data-permission-chip]')],
    ]
    for (const [name, trigger] of triggers) {
      await box.tap()
      await keyboard(up)
      const gap = await page.evaluate(() => document.querySelector('[data-send-or-stop]')!.getBoundingClientRect().left - document.querySelector('[data-permission-chip]')!.getBoundingClientRect().right)
      if (gap < 8) missed.push(`Message box: only ${gap} px between the shield and Send`)
      await at(`Keyboard up, ${name} menu`, () => trigger.tap(), () => page.locator('[data-menu], [role=listbox]'), true)
      const layer = page.locator('[data-menu], [role=listbox]').last()
      if (await layer.isVisible()) {
        const out = await layer.evaluate((el, up) => {
          const b = el.getBoundingClientRect()
          const cut = [...el.querySelectorAll<HTMLElement>('[role^=menuitem], [role=option], [role=radio]')].filter((r) => r.scrollWidth > r.clientWidth + 1).map((r) => r.innerText)
          // What a row shows, less what the menu's own scrolling cuts off.
          const shows = (r: Element) => {
            const at = r.getBoundingClientRect()
            let [top, bottom] = [Math.max(at.top, b.top), Math.min(at.bottom, b.bottom)]
            for (let p = r.parentElement; p && p !== el; p = p.parentElement)
              if (getComputedStyle(p).overflowY !== 'visible') [top, bottom] = [Math.max(top, p.getBoundingClientRect().top), Math.min(bottom, p.getBoundingClientRect().bottom)]
            return bottom - top
          }
          el.scrollTop = 0 // measuring scrolled it to its end
          const row = [...el.querySelectorAll('[role^=menuitem], [role=option]')].some((r) => shows(r) >= 44)
          return [!row && 'shows no whole row', b.top < 0 && 'over the top', b.bottom > innerHeight - up + 1 && 'under the keyboard', (b.left < 0 || b.right > innerWidth) && 'past the side', cut.length && `words cut: ${cut.join(', ')}`].filter(Boolean).join(', ')
        }, up)
        if (out) missed.push(`${name} menu with the keyboard up: ${out}`)
      }
      await closeAll()
      await keyboard(0)
    }
  }
  if (group === 'over') {
    await at('Message ⋯', () => page.locator('[data-bubble-row] button[aria-haspopup]').last().tap(), menu)
    await at('Actions', () => page.keyboard.press('Control+k'), dialog)
    await at('Search', () => page.keyboard.press('Control+o').then(() => page.keyboard.type('in')), dialog)
    await at('Commands', () => page.keyboard.press('Control+p'), dialog)
    await at('Find in chat', () => page.keyboard.press('Control+f'), () => page.locator('[data-find-bar]'))
    await page.keyboard.press('Escape')
    await at('New space', () => page.keyboard.press('Alt+Shift+N'), dialog)
    await at('Inbox', () => page.keyboard.press('Control+Shift+E'), () => page.locator('[data-inbox-view]'))
    if (await page.locator('[data-inbox-view]').count()) await page.keyboard.press('Control+Shift+E') // back to the chat
    await at('Marketplace', () => page.keyboard.press('Alt+Shift+X'), popup)
    await quietly(page.locator('[data-popup] button[aria-label^="Close"]').first().tap({ timeout: 1000 }))
    await at('Left sidebar', () => page.locator(LIST).tap(), undefined, true)
    await at('Left sidebar, a space’s ⋯', () => page.locator('button[aria-label^="More for "]').first().tap(), menu)
    await closeAll()
    await at('Right sidebar', () => page.keyboard.press('Control+]'), () => page.locator('aside[aria-label="Right sidebar"]'), true)
    const tabs = await page.locator('aside[aria-label="Right sidebar"] [role=tab]').all()
    for (const tab of tabs.slice(0, 8)) {
      const name = (await tab.getAttribute('aria-label')) ?? (await tab.innerText())
      await at(`Right sidebar, ${name.trim()}`, () => tab.tap({ timeout: 2000 }), undefined, true)
    }
    await closeAll()
  }
  if (group === 'settings') {
    await at('Settings', () => page.keyboard.press('Control+,'), popup, true)
    const pages = page.locator('[data-popup] [role=combobox]').first()
    const listed = (await page.locator('[data-popup] [role=tab]').count()) > 1
    if (!listed) await quietly(pages.click({ timeout: 2000 }))
    const names = (await page.locator(listed ? '[data-popup] [role=tab]' : '[role=listbox] [role=option]').allInnerTexts()).map((t) => t.replace('✓', '').trim().split('\n')[0]!)
    if (names.length < 5) missed.push(`Settings: only ${names.length} pages found`)
    for (const name of names)
      await at(`Settings, ${name}`, async () => {
        await closeAll()
        await page.keyboard.press('Control+,')
        await popup().waitFor({ timeout: 3000 })
        if (listed) await page.locator('[data-popup] [role=tab]').filter({ hasText: name }).first().click()
        else {
          await pages.click()
          await page.getByRole('option', { name, exact: true }).first().click()
        }
      })
  }
  return { seen, missed }
}

/** What a finger can't hit well: an area under 44 px either way, or one that meets a neighbour's. */
export const tooSmall = (c: Sized) => Math.min(...c.tap) < 43
export const SMALLEST_ICON = 18
export const smallIcon = (c: Sized) => c.iconOnly && c.icon > 0 && c.icon < SMALLEST_ICON - 0.1
