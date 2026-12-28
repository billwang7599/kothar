// @vitest-environment jsdom
// The quiet line under every keyboard list: ⌘O's search, ⌘P's commands and an Actions list end with
// "↑↓ Navigate · Enter Select · Esc Close", one shared component, and the keys it names are ones the list takes.
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ExtensionMenuItem } from '@kothar/extension-api'
import { ActionsList, arrange, SEARCH_FROM } from './actions-list.tsx'
import { CommandPalette, type PaletteCommand } from './command-palette.tsx'
import { SearchPalette } from './search.tsx'
import { bindings, formatBinding, reloadShortcuts } from './shortcuts.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
beforeEach(() => {
  localStorage.clear()
  reloadShortcuts()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

const draw = (node: ReactNode) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>{node}</Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )

const LINE = '↑↓ Navigate · Enter Select · Esc Close'
// The line as read: each cap and what it does, with the dots between.
const lines = () =>
  [...document.querySelectorAll('[data-list-keys]')].map((p) =>
    [...p.querySelectorAll('[data-list-key]')].map((k) => `${k.querySelector('kbd')!.textContent} ${k.lastElementChild!.textContent}`).join(' · '),
  )
const press = (key: string) => act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))

test('⌘O search ends with the line, under its list; the arrows, Enter and Esc it names all work there', () => {
  const close = vi.fn()
  const select = vi.fn()
  const chat = (id: string, name: string) => ({ id, name, createdAt: `2026-12-1${id}T00:00:00Z` }) as never
  draw(<SearchPalette open close={close} chats={[chat('1', 'One'), chat('2', 'Two')]} selectedId="1" connected send={() => {}} select={select} />)
  expect(lines()).toEqual([LINE])
  const line = document.querySelector('[data-list-keys]')!
  // Under the list, inside the same panel: never above the results or out of the popup.
  expect(line.closest('[data-palette-footer]')?.previousElementSibling?.getAttribute('role')).toBe('listbox')
  // The arrow cap reads as words to a screen reader.
  expect(line.querySelector('kbd')!.getAttribute('aria-label')).toBe('Up and down arrows')
  press('Escape')
  expect(close).toHaveBeenCalledTimes(1)
  // Its owner keeps it open here, so the other keys can be tried in turn.
  press('ArrowDown')
  press('Enter')
  expect(select).toHaveBeenCalledWith('1')
})

test('⌘P commands end with the same line, once', () => {
  const run = vi.fn()
  const commands: PaletteCommand[] = [
    { id: 'a', label: 'Alpha', group: 'App', run },
    { id: 'b', label: 'Beta', group: 'App', run },
  ]
  draw(<CommandPalette open close={() => {}} commands={commands} />)
  expect(lines()).toEqual([LINE])
  press('ArrowDown')
  press('Enter')
  expect(run).toHaveBeenCalledTimes(1)
})

const items = (n: number): ExtensionMenuItem[] => Array.from({ length: n }, (_, i) => ({ label: `Entry ${i}`, action: { name: String(i) } }))

test('an Actions list with a search field ends with the line; a short one, read at a glance, has none', () => {
  const run = vi.fn()
  const long = arrange(items(SEARCH_FROM))
  draw(<ActionsList label="Actions" entries={long.entries} firstDanger={long.firstDanger} keys={bindings()} run={run} />)
  expect(lines()).toEqual([LINE])
  // It's text, never a button: the keys are the way in, and Tab doesn't stop on it.
  expect(document.querySelector('[data-list-keys] button')).toBeNull()

  const short = arrange(items(SEARCH_FROM - 1))
  draw(<ActionsList label="Actions" entries={short.entries} firstDanger={short.firstDanger} keys={bindings()} run={run} />)
  expect(lines()).toEqual([])
})

test('the keys that open a palette sit at the right end of its keys line, never inside the field where they read as typed', () => {
  const chat = (id: string, name: string) => ({ id, name, createdAt: `2026-12-1${id}T00:00:00Z` }) as never
  draw(<SearchPalette open close={() => {}} chats={[chat('1', 'One')]} selectedId="1" connected send={() => {}} select={() => {}} />)
  const field = document.querySelector('input[role="combobox"]')!
  expect(field.parentElement!.querySelector('kbd')).toBeNull()
  const opener = document.querySelector('[data-palette-footer] [data-palette-opener]')!
  expect(opener.querySelector('kbd')!.textContent).toBe(formatBinding(bindings().search!))
  expect(opener.textContent).toContain('Search')
  act(() => root.render(<></>))
  draw(<CommandPalette open close={() => {}} commands={[{ id: 'a', label: 'Alpha', group: 'App', run: () => {} }]} />)
  expect(document.querySelector('input[role="combobox"]')!.parentElement!.querySelector('kbd')).toBeNull()
  expect(document.querySelector('[data-palette-opener] kbd')!.textContent).toBe(formatBinding(bindings().commandPalette!))
})

test('⌘O and ⌘P float without dimming the window: no grey scrim behind them', () => {
  draw(<CommandPalette open close={() => {}} commands={[{ id: 'a', label: 'Alpha', group: 'App', run: () => {} }]} />)
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  expect(document.querySelector('.bg-backdrop')).toBeNull()
})

test("the opener keys line up with the rows' keys: the footer ends where a row does, past the same scrollbar gutter", () => {
  draw(<CommandPalette open close={() => {}} commands={[{ id: 'a', label: 'Alpha', group: 'App', shortcut: 'search', run: () => {} }]} />)
  const list = document.querySelector('[role="listbox"]')!
  const row = document.querySelector('[role="option"]')!
  const footer = document.querySelector('[data-palette-footer]')!
  const classes = (el: Element) => el.className.split(/\s+/)
  // The list reserves a scrollbar gutter and no right padding of its own; the footer reserves the same gutter.
  expect(classes(list)).toContain('scroll-inset')
  expect(classes(list).some((c) => /^(p|px|pr)-/.test(c))).toBe(false)
  expect(classes(footer)).toContain('scroll-inset')
  // And both end with a row's right padding.
  const end = (el: Element) => classes(el).find((c) => /^(px|pr)-/.test(c))
  expect(end(footer)).toBe('pr-8')
  expect(end(row)).toBe('pr-8')
  expect(row.querySelector('kbd')).not.toBeNull()
})

test('the dots stand only between keys: one before a key that starts a line, the first or one that wrapped, is clipped', () => {
  draw(<CommandPalette open close={() => {}} commands={[{ id: 'a', label: 'Alpha', group: 'App', run: () => {} }]} />)
  const dots = [...document.querySelectorAll('[data-list-key] > [aria-hidden]')]
  expect(dots.map((dot) => dot.textContent)).toEqual(['', '·', '·'])
  // Each dot's room is just what the row starts further left by, in a box that clips there.
  for (const dot of dots) expect(dot.classList).toContain('w-20')
  const row = dots[0]!.parentElement!.parentElement!
  expect(row.classList).toContain('-ml-20')
  expect(row.parentElement!.classList).toContain('overflow-x-clip')
})

test("in a window as narrow as a phone's, the keys keep the line and the one that opens the palette goes", () => {
  draw(<CommandPalette open close={() => {}} commands={[{ id: 'a', label: 'Alpha', group: 'App', run: () => {} }]} />)
  expect(document.querySelector('[data-palette-opener]')!.classList).toContain('max-[420px]:hidden')
  expect(document.querySelector('[data-list-keys]')!.parentElement!.classList).toContain('min-w-0')
})
