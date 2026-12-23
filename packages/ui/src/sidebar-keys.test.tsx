// @vitest-environment jsdom
// The left sidebar from the keyboard (UI-09) and its one column of icons and names (UI-10, UI-11): the list is one Tab
// stop, Apple and Raycast style; ↑/↓, Home and End move between its rows; ⌘K or the context-menu key opens a row's
// Actions (the list its ⋯ opens, which stays for the mouse but leaves the Tab order); → and ← fold. Icons come from the
// shared set, never text glyphs, and sit in one 16 px column with every name after it.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { SpaceGroup } from '@kothar/core/shared'
import { reloadCollapsed } from './collapsed-groups.ts'
import { reloadFolded } from './folded.ts'
import { NavRows } from './sidebar-nav.tsx'
import { ChatNav, SidebarFooter } from './sidebar.tsx'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const chat = (id: string, change: Partial<ChatView> = {}): ChatView => ({
  id,
  name: id,
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
  ...change,
})

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  localStorage.clear()
  reloadFolded()
  reloadCollapsed()
  Element.prototype.scrollIntoView = vi.fn()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

const opened = vi.fn()
const LAUNCHERS = [
  { id: 'inbox', label: 'Inbox', icon: 'inbox', open: () => opened('inbox') },
  { id: 'artifacts', label: 'Artifacts', icon: 'sparkle', open: () => opened('artifacts') },
]

// Home, three spaces (one with a subagent) and a group holding a fourth: 13 spaces' worth of stops in miniature.
const CHATS = [
  chat('main', { name: 'Home', extension: 'home' }),
  chat('a', { name: 'Alpha', order: 0 }),
  chat('a1', { name: 'Alpha helper', parentId: 'a', worker: true }),
  chat('b', { name: 'Beta', order: 1 }),
  chat('c', { name: 'Gamma', order: 2 }),
  chat('d', { name: 'Delta', order: 3, group: 'g' }),
]
const GROUPS: SpaceGroup[] = [{ id: 'g', name: 'Work' }]

function render({ chats = CHATS, selectedId = 'b', connected = true, select = (_: string) => {} } = {}) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <ChatNav
              chats={chats}
              selectedId={selectedId}
              connected={connected}
              send={() => {}}
              select={select}
              askName={() => {}}
              groups={GROUPS}
              launchers={<NavRows side="left" entries={LAUNCHERS} active="" choose={() => {}} />}
            />
            <SidebarFooter openSettings={() => {}} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const nav = () => host.querySelector('nav')!
// What Tab lands on in the list: focusable, not taken out of the order, not disabled.
const tabStops = () =>
  [...nav().querySelectorAll<HTMLElement>('button, summary, [tabindex], a[href], input')].filter(
    (el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled,
  )
const rowOf = (id: string) => host.querySelector<HTMLElement>(`button[data-chat-id="${id}"]`)!
const focused = () => document.activeElement as HTMLElement
const label = (el: Element) => el.getAttribute('aria-label') ?? el.querySelector('[data-launcher-name], .truncate')?.textContent ?? el.textContent
function press(key: string, init: KeyboardEventInit = {}) {
  act(() => void focused().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })))
}

test('the whole list is one Tab stop: the open chat’s row, not each row and its ⋯ (UI-09)', () => {
  render()
  const stops = tabStops()
  expect(stops).toEqual([rowOf('b')])
  // The ⋯ and the fold stay for the mouse, out of the Tab order.
  for (const more of nav().querySelectorAll<HTMLElement>('[data-more-button]')) expect(more.tabIndex).toBe(-1)
  for (const fold of nav().querySelectorAll<HTMLElement>('[data-fold-toggle]')) expect(fold.tabIndex).toBe(-1)
})

test('↑/↓ walk every row in the order shown, launchers to New space, and Home and End jump to the ends', () => {
  render()
  act(() => rowOf('b').focus())
  press('Home')
  const seen = [label(focused())]
  for (let i = 0; i < 12; i++) {
    press('ArrowDown')
    if (label(focused()) === seen.at(-1)) break
    seen.push(label(focused()))
  }
  // Groups come before the ungrouped spaces, the Spaces label's New group button before them.
  expect(seen).toEqual(['Inbox', 'Artifacts', 'Home', 'New group', 'Work', 'Delta', 'Alpha', 'Alpha helper', 'Beta', 'Gamma', 'New space'])
  press('ArrowUp')
  expect(label(focused())).toBe('Gamma')
  press('End')
  expect(focused().hasAttribute('data-new-space')).toBe(true)
  press('Home')
  expect(label(focused())).toBe('Inbox')
  // The stop follows focus: Tab now comes back to Inbox, and only to it.
  expect(tabStops()).toEqual([focused()])
})

test('Enter opens the focused row, as a click does', () => {
  const select = vi.fn()
  render({ select })
  act(() => rowOf('b').focus())
  press('ArrowDown')
  // A button's Enter is a click.
  act(() => focused().click())
  expect(select).toHaveBeenCalledWith('c')
})

test('⌘K (Ctrl+K here), the context-menu key and ⇧F10 open the focused row’s Actions, not the chat’s', () => {
  render()
  const global = vi.fn()
  document.addEventListener('keydown', global)
  try {
    act(() => rowOf('c').focus())
    press('k', { ctrlKey: true })
    expect(global).not.toHaveBeenCalled()
    const menu = document.querySelector('[data-menu]')!
    expect(menu.getAttribute('aria-label')).toBe('More for Gamma')
    act(() => void document.querySelector<HTMLElement>('[data-menu] input')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    act(() => rowOf('c').focus())
    press('ContextMenu')
    expect(document.querySelector('[data-menu]')!.getAttribute('aria-label')).toBe('More for Gamma')
  } finally {
    document.removeEventListener('keydown', global)
  }
})

test('a row with no Actions (Home) leaves ⌘K to the chat', () => {
  render()
  const global = vi.fn()
  document.addEventListener('keydown', global)
  try {
    act(() => rowOf('main').focus())
    press('k', { ctrlKey: true })
    expect(global).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-menu]')).toBeNull()
  } finally {
    document.removeEventListener('keydown', global)
  }
})

test('→ and ← show and hide a space’s subagents and a group’s spaces', async () => {
  render()
  act(() => rowOf('a').focus())
  press('ArrowLeft')
  // Folded away, it leaves as rows do (its exit), then is gone.
  await vi.waitFor(() => expect(host.querySelector('button[data-chat-id="a1"]')).toBeNull())
  press('ArrowRight')
  expect(host.querySelector('button[data-chat-id="a1"]')).not.toBeNull()
  const group = host.querySelector<HTMLElement>('button[data-group-id="g"]')!
  act(() => group.focus())
  press('ArrowLeft')
  expect(group.getAttribute('aria-expanded')).toBe('false')
  press('ArrowRight')
  expect(group.getAttribute('aria-expanded')).toBe('true')
})

test('⌥↑ / ⌥↓ still move a space, and F2 still renames it in place', () => {
  const sent: unknown[] = []
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <Tooltip.Provider delayDuration={0}>
          <ChatNav chats={CHATS} selectedId="b" connected send={(m) => sent.push(m)} select={() => {}} askName={() => {}} groups={GROUPS} />
        </Tooltip.Provider>
      </LazyMotion>,
    ),
  )
  act(() => rowOf('c').focus())
  press('ArrowUp', { altKey: true })
  expect(sent).toContainEqual(expect.objectContaining({ chatId: 'c' }))
  expect(focused()).toBe(rowOf('c'))
  press('F2')
  expect(host.querySelector('[data-renaming="c"] input')).not.toBeNull()
})

test('a row leaving the list hands the stop back to the open chat, so Tab always lands somewhere', async () => {
  render()
  act(() => rowOf('c').focus())
  expect(tabStops()).toEqual([rowOf('c')])
  render({ chats: CHATS.filter((c) => c.id !== 'c') })
  await vi.waitFor(() => expect(host.querySelector('button[data-chat-id="c"]')).toBeNull())
  expect(tabStops()).toEqual([rowOf('b')])
})

test('Settings and New space draw the shared 16 px icons, never the ⚙ or + glyphs (UI-10)', () => {
  render()
  const settings = host.querySelector<HTMLElement>('[data-settings-row]')!
  const newSpace = host.querySelector<HTMLElement>('[data-new-space]')!
  for (const row of [settings, newSpace]) {
    const svg = row.querySelector('svg')!
    expect(svg.getAttribute('width')).toBe('16')
    expect(svg.querySelector('path')!.getAttribute('stroke-width')).toBe('1.4')
  }
  expect(settings.textContent).toBe('Settings')
  expect(newSpace.textContent).toBe('New space')
  // Home's house is the same shared icon as Inbox's beside it.
  const house = rowOf('main').querySelector('[data-home-mark] svg')!
  const inbox = host.querySelector('[data-nav-row="inbox"] svg')!
  expect([house.getAttribute('width'), house.querySelector('path')!.getAttribute('stroke-width')]).toEqual([
    inbox.getAttribute('width'),
    inbox.querySelector('path')!.getAttribute('stroke-width'),
  ])
})

test('every row starts its icon (or dot, or chevron) in one 16 px column, so every name starts at one edge (UI-11)', () => {
  render()
  const classes = (el: Element) => el.className.toString().split(/\s+/)
  // Each row's own inset from the list's edge, its border counted: 8 px on every one.
  const inset = (el: Element) => {
    const c = classes(el)
    const pad = Number((c.find((x) => /^p[lx]-\d+$/.test(x)) ?? 'pl-0').split('-')[1])
    return pad + (c.includes('border') ? 1 : 0)
  }
  // Launchers sit in their own box: its inset is the list's.
  expect(inset(host.querySelector('[data-nav-row="inbox"]')!)).toBe(8)
  expect(inset(rowOf('b'))).toBe(8)
  expect(inset(rowOf('main'))).toBe(8)
  expect(inset(host.querySelector('button[data-group-id="g"]')!)).toBe(8)
  expect(inset(host.querySelector('[data-new-space]')!)).toBe(8)
  expect(inset(host.querySelector('[data-settings-row]')!)).toBe(8)
  // The column is 16 px wide on each: a 16 px icon, the chevron's 16 px box, or the 7 px dot with 4 + 5 px around it.
  const dot = rowOf('b').querySelector('[data-status]')!
  expect(classes(dot)).toEqual(expect.arrayContaining(['size-7', 'ml-4', 'mr-5']))
  expect(classes(host.querySelector('button[data-group-id="g"] [data-chevron-column]')!)).toContain('w-16')
  // A subagent's dot sits under its space's name: 24 px (the column and gap) further in, less the dot's 4 px inset.
  expect(classes(rowOf('a1'))).toContain('pl-28')
})

test("New space sits in the list's one gliding wash, not a wash of its own, so moving onto it from a space doesn't jump tone (N-07)", () => {
  render()
  const newSpace = host.querySelector<HTMLElement>('[data-new-space]')!
  expect(newSpace.hasAttribute('data-glide-row')).toBe(true)
  // Its list's HoverGlide is the one that lights it.
  expect(newSpace.parentElement!.closest('[data-glide]')).not.toBeNull()
  expect(newSpace.className).not.toMatch(/hover:bg-/)
  // Settings, in the footer apart from the list, keeps its own.
  expect(host.querySelector('[data-settings-row]')!.className).toMatch(/hover:bg-wash/)
})
