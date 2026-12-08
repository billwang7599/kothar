// @vitest-environment jsdom
// Putting the sidebars' rows in any order: the left's launchers (the Inbox among them) and the right's tabs shown as a
// list. The order store (panel-sides.ts), dragging, ⌥↑ / ⌥↓ and the right-click menu.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { PanelTab } from '@kothar/core/shared'
import { RightSidebar, type SidebarProps } from './right-sidebar.tsx'
import { LeftSidebar } from './left-sidebar.tsx'
import { arrange, inboxItem, keepSlots, movePanel, reloadSides, resetSide, sideItems, sideReordered, type SideItem } from './panel-sides.ts'
import { chooseSideTab, currentPopup, openPopup } from './panel-tab.ts'
import { reloadNavStyle, setNavStyle } from './sidebar-nav.tsx'
import { placeAmong } from './row-move.ts'
import type { ChatView, State } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const space: ChatView = {
  id: 'space',
  name: 'Space',
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
}
const GIT: PanelTab = { extension: 'git', id: 'changes', title: 'Git', icon: 'diff' }
const PLAN: PanelTab = { extension: 'plan', id: 'plan', title: 'Plan', icon: 'book' }
const MCP: PanelTab = { extension: 'mcp', id: 'servers', title: 'MCP servers', icon: 'plug' }
const ARTIFACTS: PanelTab = { extension: 'artifacts', id: 'library', title: 'Artifacts', icon: 'layers', placement: 'popup', launcher: true }
const RESEARCH: PanelTab = { extension: 'research', id: 'research', title: 'Research', icon: 'search', placement: 'popup', launcher: true }
const NOTES: PanelTab = { extension: 'notes', id: 'notes', title: 'Notes', icon: 'note', placement: 'popup', launcher: true }
const PANELS = [GIT, PLAN, MCP, ARTIFACTS, RESEARCH, NOTES]
const id = (p: PanelTab) => `extension:${p.extension}/${p.id}`
const KEY = 'kothar.panelSides'
const saved = () => JSON.parse(localStorage.getItem(KEY) ?? 'null')
const ids = (items: SideItem[]) => items.map((i) => i.id)

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  localStorage.clear()
  reloadSides()
  reloadNavStyle()
  openPopup(null)
  chooseSideTab('right', id(GIT))
  chooseSideTab('left', 'spaces')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const props = (panels: PanelTab[]): SidebarProps => ({
  chatId: 'space',
  items: [],
  chats: [space],
  workFolder: { defaultPath: '/w', canSandbox: true },
  readOnly: false,
  connected: true,
  send: () => {},
  extensionUi: { chatId: 'space', panels, commands: [] } satisfies State['extensionUi'],
})

function render(panels: PanelTab[] = PANELS) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <div data-testid="left">
              <LeftSidebar panels={panels} nav={(launchers) => <nav>{launchers}</nav>} footer={null} body={props(panels)} />
            </div>
            <div data-testid="right">
              <RightSidebar {...props(panels)} />
            </div>
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const rows = (side: 'left' | 'right') => host.querySelector<HTMLElement>(`[data-testid="${side}"] [data-nav-rows]`)!
const row = (side: 'left' | 'right', name: string) => rows(side).querySelector<HTMLButtonElement>(`[data-nav-row][aria-label^="${name}"]`)!
const order = (side: 'left' | 'right') =>
  [...rows(side).querySelectorAll('[data-nav-row]')].map((b) => b.querySelector('[data-launcher-name]')!.textContent)
const said = (side: 'left' | 'right') => rows(side).querySelector('[role="status"]')!.textContent!.trim()
const key = (el: HTMLElement, k: string, init: KeyboardEventInit = {}) =>
  act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })))
function menu(el: HTMLElement) {
  act(() => void el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })))
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
}
const closeMenu = () => act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))

describe('the order store', () => {
  const left = [inboxItem(), ...sideItems(PANELS, true)]

  test('out of the box, the Inbox comes first, then the launchers in their extensions’ order', () => {
    expect(ids(arrange(left).left)).toEqual(['inbox', id(ARTIFACTS), id(RESEARCH), id(NOTES)])
    expect(sideReordered(left, 'left')).toBe(false)
  })

  test('a panel the saved order doesn’t know shows where it would out of the box, not at the end', () => {
    // Saved before Research existed: Notes moved above Artifacts.
    localStorage.setItem(KEY, JSON.stringify({ left: ['inbox', id(NOTES), id(ARTIFACTS)], right: [] }))
    reloadSides()
    // Research follows Artifacts out of the box, so it lands right after it.
    expect(ids(arrange(left).left)).toEqual(['inbox', id(NOTES), id(ARTIFACTS), id(RESEARCH)])
    // An order saved before the Inbox could move keeps it first.
    localStorage.setItem(KEY, JSON.stringify({ left: [id(NOTES), id(ARTIFACTS)], right: [] }))
    reloadSides()
    expect(ids(arrange(left).left)).toEqual(['inbox', id(NOTES), id(ARTIFACTS), id(RESEARCH)])
  })

  test('a turned-off extension keeps its slot, so turning it on again puts it back', () => {
    movePanel(left, id(RESEARCH), 'left', 0)
    expect(ids(arrange(left).left)).toEqual([id(RESEARCH), 'inbox', id(ARTIFACTS), id(NOTES)])
    // Research off: moving the others keeps its id where it was.
    const without = left.filter((i) => i.id !== id(RESEARCH))
    movePanel(without, id(NOTES), 'left', 1)
    expect(saved().left).toEqual([id(RESEARCH), 'inbox', id(NOTES), id(ARTIFACTS)])
    // Research on again: first, where it was left.
    expect(ids(arrange(left).left)).toEqual([id(RESEARCH), 'inbox', id(NOTES), id(ARTIFACTS)])
  })

  test('keepSlots puts the shown ids in the slots they held, the others where they were', () => {
    const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }] as SideItem[]
    expect(keepSlots(['x', 'a', 'y', 'b'], ['b', 'a', 'c'], items)).toEqual(['x', 'b', 'y', 'a', 'c'])
    expect(keepSlots([], ['a'], items)).toEqual(['a'])
  })

  test('Reset order puts a side back as it was out of the box; tabs moved over from the other side stay', () => {
    const all = [inboxItem(), ...sideItems(PANELS, true)]
    movePanel(all, id(PLAN), 'left')
    movePanel(all, id(NOTES), 'left', 1)
    movePanel(all, 'inbox', 'left', 3)
    expect(sideReordered(all, 'left')).toBe(true)
    resetSide(all, 'left')
    expect(sideReordered(all, 'left')).toBe(false)
    expect(ids(arrange(all).left)).toEqual([id(PLAN), 'inbox', id(ARTIFACTS), id(RESEARCH), id(NOTES)])
    // The right side's own order is its own: untouched.
    movePanel(all, id(MCP), 'right', 0)
    resetSide(all, 'left')
    expect(ids(arrange(all).right)).toEqual([id(MCP), id(GIT)])
    expect(sideReordered(all, 'right')).toBe(true)
    resetSide(all, 'right')
    expect(ids(arrange(all).right)).toEqual([id(GIT), id(MCP)])
  })

  test('the Inbox moves among the left’s launchers but never to the right', () => {
    movePanel(left, 'inbox', 'right', 0)
    expect(saved()).toBeNull()
    localStorage.setItem(KEY, JSON.stringify({ left: [], right: ['inbox'] }))
    reloadSides()
    expect(ids(arrange(left).left)[0]).toBe('inbox')
  })

  test('placeAmong counts a place within the row’s kind, among every movable row', () => {
    const list = [
      { id: 't1', label: 'T1', group: 'tab' },
      { id: 't2', label: 'T2', group: 'tab' },
      { id: 'l1', label: 'L1', group: 'launcher' },
      { id: 'l2', label: 'L2', group: 'launcher' },
    ]
    expect(placeAmong(list, 'l2', 0)).toBe(2)
    expect(placeAmong(list, 't1', 1)).toBe(1)
    expect(placeAmong(list, 'l1', 0)).toBeNull()
    expect(placeAmong(list, 'l1', 2)).toBeNull()
  })
})

describe('moving rows', () => {
  test('⌥↓ moves the focused launcher one place, keeps focus and its keys, and says where it went', () => {
    render()
    expect(order('left')).toEqual(['Inbox', 'Artifacts', 'Research', 'Notes'])
    const inbox = row('left', 'Inbox')
    act(() => inbox.focus())
    key(inbox, 'ArrowDown', { altKey: true })
    expect(order('left')).toEqual(['Artifacts', 'Inbox', 'Research', 'Notes'])
    expect(document.activeElement).toBe(row('left', 'Inbox'))
    expect(said('left')).toBe('Inbox moved, 2 of 4')
    // Its shortcut moved with it.
    expect(row('left', 'Inbox').querySelector('kbd')).not.toBeNull()
    // Saved app-wide, with the other window preferences.
    expect(saved().left.slice(0, 2)).toEqual([id(ARTIFACTS), 'inbox'])
    // ⌥↑ at the top says so and moves nothing.
    const artifacts = row('left', 'Artifacts')
    act(() => artifacts.focus())
    key(artifacts, 'ArrowUp', { altKey: true })
    expect(order('left')).toEqual(['Artifacts', 'Inbox', 'Research', 'Notes'])
    expect(said('left')).toBe('Artifacts is already first')
    // A plain arrow still only moves focus.
    key(artifacts, 'ArrowDown')
    expect(document.activeElement).toBe(row('left', 'Inbox'))
    expect(order('left')).toEqual(['Artifacts', 'Inbox', 'Research', 'Notes'])
  })

  test('the right sidebar’s tabs as a list move the same way, and the order is the same in every space', () => {
    setNavStyle('right', 'list')
    render()
    expect(order('right')).toEqual(['Git', 'Plan', 'MCP servers'])
    const mcp = row('right', 'MCP servers')
    act(() => mcp.focus())
    key(mcp, 'ArrowUp', { altKey: true })
    key(row('right', 'MCP servers'), 'ArrowUp', { altKey: true })
    expect(order('right')).toEqual(['MCP servers', 'Git', 'Plan'])
    expect(row('right', 'MCP servers').getAttribute('aria-keyshortcuts')).toBe('Alt+ArrowUp Alt+ArrowDown')
    // Another space: same order.
    act(() => root.unmount())
    root = createRoot(host)
    chooseSideTab('right', id(PLAN), 'other')
    render()
    expect(order('right')).toEqual(['MCP servers', 'Git', 'Plan'])
  })

  test('a right-click offers Move up / Move down, and Reset order only once the order changed', () => {
    render()
    let items = menu(row('left', 'Inbox'))
    expect(items.map((i) => i.textContent)).toEqual(['Move up', 'Move down'])
    // At the top, Move up is dimmed.
    expect(items[0]!.getAttribute('data-disabled')).not.toBeNull()
    act(() => items[1]!.click())
    expect(order('left')).toEqual(['Artifacts', 'Inbox', 'Research', 'Notes'])
    closeMenu()
    items = menu(row('left', 'Notes'))
    expect(items.map((i) => i.textContent)).toEqual(['Move up', 'Move down', 'Reset order', 'Hide icon'])
    act(() => items.find((i) => i.textContent === 'Reset order')!.click())
    expect(order('left')).toEqual(['Inbox', 'Artifacts', 'Research', 'Notes'])
    closeMenu()
    expect(menu(row('left', 'Notes')).map((i) => i.textContent)).toEqual(['Move up', 'Move down', 'Hide icon'])
  })

  test('dragging a row: it lifts and follows, the rows it passes slide aside, and it lands where it’s let go', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const list = this.closest('[data-nav-rows]')
      const at = list && this.dataset.navRow ? [...list.querySelectorAll('[data-nav-row]')].indexOf(this) : 0
      return { top: at * 30, height: 28, bottom: at * 30 + 28, left: 0, right: 200, width: 200, x: 0, y: at * 30, toJSON: () => ({}) } as DOMRect
    })
    render()
    const inbox = row('left', 'Inbox')
    const pointer = (el: HTMLElement, type: string, y: number) =>
      act(() => void el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: y })))
    pointer(inbox, 'pointerdown', 14)
    // Under the slop, nothing lifts.
    pointer(inbox, 'pointermove', 16)
    expect(inbox.hasAttribute('data-dragging')).toBe(false)
    // Down past Artifacts and Research.
    pointer(inbox, 'pointermove', 14 + 62)
    expect(inbox.hasAttribute('data-dragging')).toBe(true)
    // How far a row is drawn from its place (its translate's y; a lone '0px' is no offset).
    const dy = (el: HTMLElement) => parseFloat(el.style.translate.split(' ')[1] ?? '0')
    expect(dy(inbox)).toBe(62)
    expect(dy(row('left', 'Artifacts'))).toBe(-30)
    expect(dy(row('left', 'Research'))).toBe(-30)
    expect(dy(row('left', 'Notes'))).toBe(0)
    pointer(inbox, 'pointerup', 14 + 62)
    // The click the release sends is swallowed: the Inbox doesn't open.
    act(() => inbox.click())
    expect(currentPopup()).toBeNull()
    expect(order('left')).toEqual(['Artifacts', 'Research', 'Inbox', 'Notes'])
    expect(said('left')).toBe('Inbox moved, 3 of 4')
    // A plain click still opens it.
    act(() => row('left', 'Inbox').click())
    expect(currentPopup()).toBe('inbox')
    act(() => openPopup(null))
    // Escape mid-drag sends the row back, and the release that follows neither moves nor opens it.
    const notes = row('left', 'Notes')
    pointer(notes, 'pointerdown', 104)
    pointer(notes, 'pointermove', 40)
    expect(notes.hasAttribute('data-dragging')).toBe(true)
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(notes.hasAttribute('data-dragging')).toBe(false)
    pointer(notes, 'pointerup', 40)
    act(() => notes.click())
    expect(order('left')).toEqual(['Artifacts', 'Research', 'Inbox', 'Notes'])
    expect(currentPopup()).toBeNull()
  })
})
