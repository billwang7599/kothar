// @vitest-environment jsdom
// The Marketplace under its two-pane width (700 px windows): the list first, full height, and a pick pushes the detail
// in with a back arrow. Also: Install stays in place, disabled, while GitHub's hourly limit is used up; and the Tab
// order runs header, toolbar, list, detail, with the resize corner last.
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { MarketEntry } from '@kothar/core/shared'
import { ConfirmDialog } from './controls.tsx'
import { MarketplaceDialog, type Market } from './marketplace.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
let narrow = true
beforeEach(() => {
  narrow = true
  // The Marketplace's own width check; every other query answers as a wide window would.
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 719.98px)' ? narrow : !query.includes('max-width'),
    addEventListener: () => {},
  }))
  localStorage.clear()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

function render(node: ReactNode) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            {node}
            <ConfirmDialog />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const theme = (id: string, name: string): MarketEntry => ({
  id,
  kind: 'theme',
  name,
  author: 'Ana',
  description: `${name} colours`,
  repo: `ana/${id}`,
  latest: { tag: 'v1.0.0', version: '1.0.0' },
})
const market: Market = { catalog: { entries: [theme('nord', 'Nord'), theme('dusk', 'Dusk')] }, themes: [], installed: [], marketFailures: {} }
const show = (m: Market = market) => render(<MarketplaceDialog open close={() => {}} market={m} connected send={() => {}} startKind="theme" />)

const listPane = () => document.querySelector<HTMLElement>('[data-market-list-pane]')!
const detailPane = () => document.querySelector<HTMLElement>('[data-market-detail-pane]')!
// What a 700 px window shows: the pane without max-[720px]:hidden.
const hiddenNarrow = (el: HTMLElement) => el.className.split(/\s+/).includes('max-[720px]:hidden')
const option = (name: string) => document.querySelector<HTMLElement>(`[role="option"][aria-label="${name}"]`)!
const back = () => document.querySelector<HTMLButtonElement>('[data-market-back]')!
const key = (target: Element, init: KeyboardEventInit) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
  })

test('narrow, it opens on the list alone; a pick pushes its detail in, and the back arrow comes back to the list', () => {
  show()
  expect(hiddenNarrow(listPane())).toBe(false)
  expect(hiddenNarrow(detailPane())).toBe(true)
  act(() => option('Dusk').click())
  expect(hiddenNarrow(listPane())).toBe(true)
  expect(hiddenNarrow(detailPane())).toBe(false)
  expect(detailPane().querySelector('article[aria-label="Dusk"]')).not.toBeNull()
  // The back arrow names where it goes and takes focus, so the keyboard carries on from it.
  expect(back().getAttribute('aria-label')).toBe('Back to Themes')
  expect(document.activeElement).toBe(back())
  act(() => back().click())
  expect(hiddenNarrow(listPane())).toBe(false)
  expect(hiddenNarrow(detailPane())).toBe(true)
  expect(document.activeElement).toBe(document.querySelector('[role="listbox"][aria-label="Marketplace"]'))
})

test('narrow, Enter on the list opens the picked one, and Backspace or ⌘↑ goes back up; Esc is left to close it', () => {
  show()
  const list = document.querySelector<HTMLElement>('[role="listbox"][aria-label="Marketplace"]')!
  key(list, { key: 'ArrowDown' })
  key(list, { key: 'Enter' })
  expect(hiddenNarrow(detailPane())).toBe(false)
  key(back(), { key: 'Backspace' })
  expect(hiddenNarrow(detailPane())).toBe(true)
  key(list, { key: 'Enter' })
  key(back(), { key: 'ArrowUp', metaKey: true })
  expect(hiddenNarrow(detailPane())).toBe(true)
})

test('narrow, typing a search shows the list again, and the back arrow then says Results', () => {
  show()
  act(() => option('Nord').click())
  const search = document.querySelector<HTMLInputElement>('input[type="search"][aria-label^="Search"]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'du')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(hiddenNarrow(listPane())).toBe(false)
  act(() => option('Dusk').click())
  expect(back().getAttribute('aria-label')).toBe('Back to Results')
})

test('wide, both panes show (the drill-in classes apply only under 720 px) and a pick moves no focus', () => {
  narrow = false
  show()
  act(() => option('Dusk').click())
  expect(listPane().className).not.toMatch(/(^|\s)hidden(\s|$)/)
  expect(detailPane().className).not.toMatch(/(^|\s)hidden(\s|$)/)
  expect(document.activeElement).not.toBe(back())
})

test("with GitHub's hourly limit used up, Install stays in place, disabled, with when it's back in a muted line", () => {
  const retryAt = Math.ceil(Date.now() / 60_000 + 38) * 60_000
  const at = new Date(retryAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const limited = `Should be available again at ${at}: GitHub's hourly limit on Marketplace look-ups is used up.`
  const ext: MarketEntry = { id: 'timer', kind: 'extension', name: 'Timer', author: 'Ana', description: 'A timer', repo: 'ana/timer', problem: 'Limit', retryAt }
  narrow = false
  render(<MarketplaceDialog open close={() => {}} market={{ catalog: { entries: [ext] }, marketFailures: {} }} connected send={() => {}} startKind="extension" />)
  const pane = document.querySelector<HTMLElement>('article[aria-label="Timer"]')!
  const install = [...pane.querySelectorAll('button')].find((b) => b.textContent === 'Install')!
  expect(install.disabled).toBe(true)
  const why = pane.querySelector('[data-market-unavailable]')!
  expect(why.textContent).toBe(limited)
  expect(why.className).toContain('text-muted')
  // Amber means "needs you", and there's nothing to do but wait.
  expect(pane.querySelector('.text-amber')).toBeNull()
  // Said once: beside the button, not again as a line of its own.
  expect(pane.textContent!.split(limited)).toHaveLength(2)
})

test('Tab runs header, toolbar, list, then detail, with the resize corner last', () => {
  narrow = false
  show()
  const dialog = document.querySelector<HTMLElement>('[data-popup="marketplace"]')!
  const stops = [...dialog.querySelectorAll<HTMLElement>('button, input, a[href], [tabindex]')].filter(
    (el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled,
  )
  const where = (el: HTMLElement) =>
    el.closest('header')
      ? 'header'
      : el.closest('[data-market-toolbar]')
        ? 'toolbar'
        : el.closest('[data-market-list-pane]')
          ? 'list'
          : el.closest('[data-market-detail-pane]')
            ? 'detail'
            : el.getAttribute('aria-label')?.startsWith('Resize')
              ? 'grip'
              : 'other'
  const order = stops.map(where).filter((part, i, all) => part !== all[i - 1])
  expect(order.filter((part) => part !== 'other')).toEqual(['header', 'toolbar', 'list', 'detail', 'grip'])
})

// Left scrolled past the end of a shorter list, a search showed an empty page.
test('a search or another category starts the list at its top; the arrows and a refreshed list leave it alone', () => {
  show()
  const list = document.querySelector<HTMLElement>('[role="listbox"]')!
  const search = document.querySelector<HTMLInputElement>('input[type="search"]')!
  const type = (text: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, text)
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
  list.scrollTop = 400
  type('nord')
  expect(list.scrollTop).toBe(0)
  list.scrollTop = 400
  type('')
  expect(list.scrollTop).toBe(0)
  list.scrollTop = 400
  key(search, { key: 'ArrowDown' })
  show({ ...market, catalog: { ...market.catalog } })
  expect(list.scrollTop).toBe(400)
  const other = [...document.querySelectorAll('[aria-label="Category"] button')].find((b) => b.textContent === 'Extensions')!
  act(() => (other as HTMLElement).click())
  expect(list.scrollTop).toBe(0)
})
