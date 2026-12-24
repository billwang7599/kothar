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
import { bindings, reloadShortcuts } from './shortcuts.ts'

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
  expect(line.previousElementSibling?.getAttribute('role')).toBe('listbox')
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
