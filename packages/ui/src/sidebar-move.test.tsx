// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { PanelTab } from '@kothar/core/shared'
import { RightSidebar, type SidebarProps } from './right-sidebar.tsx'
import { SECTION_LABEL } from './controls.tsx'
import { LeftSidebar } from './left-sidebar.tsx'
import { slotAt } from './panel-drag.ts'
import { arrange, movePanel, reloadSides, sideItems, type SideItem } from './panel-sides.ts'
import { choosePanelTab, currentPopup, openPopup } from './panel-tab.ts'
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
const PANELS: PanelTab[] = [
  { extension: 'memory', id: 'memory', title: 'Memory', icon: 'book' },
  { extension: 'git', id: 'changes', title: 'Changes', icon: 'diff' },
  { extension: 'plan', id: 'plan', title: 'Plan', icon: 'checklist' },
  { extension: 'notes', id: 'notes', title: 'Notes', icon: 'note', placement: 'popup', launcher: true },
]
const MEMORY = 'extension:memory/memory'
const CHANGES = 'extension:git/changes'
const NOTES = 'extension:notes/notes'
const extensionUi: State['extensionUi'] = { chatId: 'space', panels: PANELS, commands: [] }
const props: SidebarProps = {
  chatId: 'space',
  items: [],
  chats: [space],
  workFolder: { defaultPath: '/w', canSandbox: true },
  readOnly: false,
  connected: true,
  send: () => {},
  extensionUi,
}

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  localStorage.clear()
  reloadSides()
  openPopup(null)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

// Both sidebars, as main.tsx and chat.tsx draw them for one open chat.
function render() {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <div data-testid="left">
              <LeftSidebar panels={PANELS} nav={(l) => <><nav>the spaces list</nav>{l}</>} footer={<footer>Settings</footer>} body={props} />
            </div>
            <div data-testid="right">
              <RightSidebar {...props} />
            </div>
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const side = (s: 'left' | 'right') => host.querySelector<HTMLElement>(`[data-testid="${s}"]`)!
const row = (s: 'left' | 'right') => [...side(s).querySelectorAll('header [role="toolbar"] button')].map((b) => b.getAttribute('aria-label'))
const icon = (s: 'left' | 'right', name: string) => side(s).querySelector<HTMLButtonElement>(`header button[aria-label="${name}"]`)!
const heading = (s: 'left' | 'right') => side(s).querySelector<HTMLElement>('[role="tabpanel"] > h2')
// Each sidebar's row laid out as in the app: the left one from x 0, the right one from x 1000, both 300 wide and 26
// tall; its icons 26 wide with 2px gaps (a 28px slot), the fixed one first.
const BASE = { left: 0, right: 1000 } as const
function layOut() {
  // The release's click is only swallowed until the next task; tests run that task in release().
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const box = (left: number, width: number) =>
      ({ width, height: 26, top: 0, left, right: left + width, bottom: 26, x: left, y: 0, toJSON: () => ({}) }) as DOMRect
    const s = this.dataset.side as 'left' | 'right' | undefined
    if (s) return box(BASE[s], 300)
    const r = this.closest<HTMLElement>('[data-side]')
    if (this.tagName === 'BUTTON' && r) {
      const index = [...r.querySelectorAll('[role="toolbar"] button')].indexOf(this)
      return box(BASE[r.dataset.side as 'left' | 'right'] + index * 28, 26)
    }
    return box(0, 0)
  })
}

// A real mouse drag: press an icon in its middle, go past the threshold, move to `x`, `y` (the pointer, which holds
// the icon 13px from its left edge) and let go; then the click the release sends, as a browser would.
const pointer = (type: string, x: number, y: number) =>
  new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y })
function grab(el: HTMLElement) {
  const r = el.getBoundingClientRect()
  const at = { x: r.left + 13, y: 13 }
  act(() => void el.dispatchEvent(pointer('pointerdown', at.x, at.y)))
  return at
}
const moveTo = (x: number, y = 13) => act(() => void window.dispatchEvent(pointer('pointermove', x, y)))
function release(el: HTMLElement, x: number, y = 13) {
  act(() => void window.dispatchEvent(pointer('pointerup', x, y)))
  if (el.isConnected) act(() => el.click())
  act(() => void vi.runOnlyPendingTimers())
}
function drag(el: HTMLElement, x: number, y = 13) {
  const at = grab(el)
  moveTo(at.x + 6, at.y)
  moveTo(x, y)
  release(el, x, y)
}
// The pointer's x that drops an icon into slot `n` of a row (after the fixed icon): the icon's left edge on the slot.
// The left row starts with one fixed icon (Spaces; the Inbox and launchers are rows under the list); the right has none.
const slotX = (s: 'left' | 'right', n: number) => BASE[s] + (s === 'left' ? 28 : 0) + n * 28 + 13
const lifted = () => document.querySelector('[data-lifted]')
const offset = (s: 'left' | 'right', name: string) => Number(icon(s, name).closest<HTMLElement>('[data-slot]')!.dataset.offset)

describe('arranging', () => {
  const items: SideItem[] = sideItems(PANELS, true)

  test('out of the box, tabs sit on the right and launchers on the left', () => {
    const { left, right } = arrange(items)
    expect(left.map((i) => i.id)).toEqual([NOTES])
    expect(right.map((i) => i.id)).toEqual([MEMORY, CHANGES, 'extension:plan/plan'])
  })

  test('the fixed icons never move, and neither does an id the chat lacks', () => {
    movePanel(items, 'general', 'left')
    movePanel(items, 'spaces', 'right')
    movePanel(items, 'extension:gone/panel', 'left')
    expect(localStorage.getItem('kothar.panelSides')).toBeNull()
  })

  test('launchers keep their icon with no chat open; tabs need one', () => {
    const items = sideItems(PANELS, false)
    expect(items.some((i) => i.kind === 'launcher')).toBe(true)
    expect(items.filter((i) => i.kind === 'tab').map((i) => i.id)).toEqual([])
  })
})

test('with Spaces its only tab, the left sidebar has no tab bar and shows the spaces list with no heading of its own', () => {
  render()
  expect(row('left')).toEqual([])
  expect(side('left').querySelector('header')).toBeNull()
  expect(row('right')).toEqual(['Memory', 'Changes', 'Plan'])
  expect(side('left').textContent).toContain('the spaces list')
  expect(heading('left')).toBeNull()
  expect(side('left').querySelector('footer')).not.toBeNull()
})

test('the gap a dragged icon opens is the slot nearest its left edge, never before the fixed icon or past the end', () => {
  expect(slotAt(28, 28, 3)).toBe(0)
  expect(slotAt(41, 28, 3)).toBe(0)
  expect(slotAt(43, 28, 3)).toBe(1)
  expect(slotAt(-100, 28, 3)).toBe(0)
  expect(slotAt(900, 28, 3)).toBe(3)
})

test('Spaces can’t be dragged, and nothing lands in front of it; the others can', () => {
  localStorage.setItem('kothar.panelSides', JSON.stringify({ left: [CHANGES], right: [] }))
  reloadSides()
  layOut()
  render()
  for (const [s, name] of [['left', 'Spaces']] as const) {
    expect(icon(s, name).hasAttribute('data-movable')).toBe(false)
    const at = grab(icon(s, name))
    moveTo(at.x + 40, at.y)
    expect(lifted()).toBeNull()
    release(icon(s, name), at.x + 40)
  }
  expect(row('left')).toEqual(['Spaces', 'Changes'])
  expect(row('right')).toEqual(['Memory', 'Plan'])
  expect(icon('left', 'Changes').hasAttribute('data-movable')).toBe(true)
  // Dropped at the right row's start (and further left still), Plan lands first; a launcher still goes after the tabs.
  drag(icon('right', 'Plan'), BASE.right + 5)
  expect(row('right')).toEqual(['Plan', 'Memory'])
})

test('while dragging, the icon is lifted off its row and the other row opens a gap where it would land', () => {
  // Memory open, so a click on Plan would show.
  localStorage.setItem('kothar.panelTab', MEMORY)
  layOut()
  render()
  const plan = icon('right', 'Plan')
  const at = grab(plan)
  moveTo(at.x + 6, at.y)
  // Lifted: a copy follows the pointer, and its place in the row is a hole.
  expect(lifted()!.getAttribute('data-lifted')).toBe('extension:plan/plan')
  expect(plan.className).toContain('opacity-0')
  // Over the left row's first slot after Spaces, then back over its own row, before Memory: Memory and Changes slide
  // right into Plan's hole.
  moveTo(slotX('left', 0))
  moveTo(slotX('right', 0))
  expect(offset('right', 'Memory')).toBe(28)
  expect(offset('right', 'Changes')).toBe(28)
  release(plan, slotX('right', 0))
  expect(lifted()).toBeNull()
  expect(row('right')).toEqual(['Plan', 'Memory', 'Changes'])
  // The release didn't click it open.
  expect(icon('right', 'Plan').getAttribute('aria-selected')).toBe('false')
  // Settled, nothing is offset.
  expect(offset('right', 'Memory')).toBe(0)
})

test('dragging a tab onto the other sidebar puts it there, where it shows its panel under its name', () => {
  layOut()
  render()
  drag(icon('right', 'Changes'), slotX('left', 1))
  expect(row('left')).toEqual(['Spaces', 'Changes'])
  expect(row('right')).toEqual(['Memory', 'Plan'])
  // The drop didn't count as a click on anything.
  expect(icon('left', 'Spaces').getAttribute('aria-selected')).toBe('true')
  act(() => icon('left', 'Changes').click())
  expect(icon('left', 'Changes').getAttribute('aria-selected')).toBe('true')
  // Its name heads it, in the left sidebar's section-label style, and the spaces list makes way for it.
  expect(heading('left')!.textContent).toBe('Changes')
  expect(heading('left')!.className).toContain(SECTION_LABEL)
  expect(side('left').textContent).not.toContain('the spaces list')
  // And back, to the end of the right row.
  drag(icon('left', 'Changes'), slotX('right', 2))
  expect(row('right')).toEqual(['Memory', 'Plan', 'Changes'])
  // The left falls back to Spaces, alone again, so its tab bar goes.
  expect(row('left')).toEqual([])
  expect(side('left').textContent).toContain('the spaces list')
})

test('the hidden left tab bar shows while a tab is dragged from the right, so it has somewhere to land', () => {
  layOut()
  render()
  expect(row('left')).toEqual([])
  const changes = icon('right', 'Changes')
  const at = grab(changes)
  moveTo(at.x + 6, at.y)
  expect(row('left')).toEqual(['Spaces'])
  act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  release(changes, at.x + 6)
  expect(row('left')).toEqual([])
})

test('a launcher placed on the right is an icon there and still opens its popup; on the left it is a row', () => {
  localStorage.setItem('kothar.panelSides', JSON.stringify({ left: [], right: [NOTES] }))
  reloadSides()
  layOut()
  render()
  expect(row('left')).toEqual([])
  expect(side('left').querySelector('[data-launcher-rows] [data-launcher="extension:notes/notes"]')).toBeNull()
  expect(row('right')).toEqual(['Memory', 'Changes', 'Plan', 'Notes'])
  expect(currentPopup()).toBeNull()
  act(() => icon('right', 'Notes').click())
  expect(currentPopup()).toBe(NOTES)
})

test('dragging along a row reorders it', () => {
  layOut()
  render()
  drag(icon('right', 'Memory'), slotX('right', 2))
  expect(row('right')).toEqual(['Changes', 'Plan', 'Memory'])
  drag(icon('right', 'Plan'), slotX('right', 0))
  expect(row('right')).toEqual(['Plan', 'Changes', 'Memory'])
})

test('a press that moves less than the threshold is a click: it opens the tab and moves nothing', () => {
  layOut()
  render()
  const plan = icon('right', 'Plan')
  const at = grab(plan)
  moveTo(at.x + 2, at.y + 1)
  expect(lifted()).toBeNull()
  release(plan, at.x + 2, at.y + 1)
  expect(row('right')).toEqual(['Memory', 'Changes', 'Plan'])
  expect(plan.getAttribute('aria-selected')).toBe('true')
})

test('Esc, or letting go away from both rows, puts the icon back', () => {
  layOut()
  render()
  const changes = icon('right', 'Changes')
  let at = grab(changes)
  moveTo(at.x + 6, at.y)
  moveTo(slotX('left', 0))
  act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(lifted()).toBeNull()
  release(changes, slotX('left', 0))
  expect(row('left')).toEqual([])
  expect(row('right')).toEqual(['Memory', 'Changes', 'Plan'])
  // The release after Esc isn't a click either.
  expect(changes.getAttribute('aria-selected')).toBe('false')
  // Away from both rows: the hole stays where it came from, and it goes back there.
  at = grab(changes)
  moveTo(at.x + 6, at.y)
  moveTo(slotX('left', 0), 200)
  expect(offset('right', 'Plan')).toBe(0)
  release(changes, slotX('left', 0), 200)
  expect(row('right')).toEqual(['Memory', 'Changes', 'Plan'])
  expect(changes.getAttribute('aria-selected')).toBe('false')
  expect(localStorage.getItem('kothar.panelSides')).toBeNull()
})

test('a closed sidebar isn’t a place to drop', () => {
  layOut()
  // Only the right sidebar is open.
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <div data-testid="right">
              <RightSidebar {...props} />
            </div>
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  drag(icon('right', 'Changes'), slotX('left', 0))
  expect(row('right')).toEqual(['Memory', 'Changes', 'Plan'])
  expect(localStorage.getItem('kothar.panelSides')).toBeNull()
})

test('placement survives a reload', () => {
  layOut()
  render()
  drag(icon('right', 'Changes'), slotX('left', 1))
  act(() => icon('left', 'Changes').click())
  act(() => root.unmount())
  reloadSides()
  root = createRoot(host)
  render()
  expect(row('left')).toEqual(['Spaces', 'Changes'])
  expect(row('right')).toEqual(['Memory', 'Plan'])
  // The left remembers its open tab, as the right does.
  expect(icon('left', 'Changes').getAttribute('aria-selected')).toBe('true')
})

test('saved panels this chat doesn’t have are ignored, and kept for when it does', () => {
  localStorage.setItem('kothar.panelSides', JSON.stringify({ left: ['extension:gone/panel', MEMORY, 'general', 7], right: ['spaces'] }))
  reloadSides()
  layOut()
  render()
  expect(row('left')).toEqual(['Spaces', 'Memory'])
  expect(row('right')).toEqual(['Changes', 'Plan'])
  drag(icon('right', 'Plan'), slotX('left', 1))
  const saved = JSON.parse(localStorage.getItem('kothar.panelSides')!)
  // The old General id is kept like any id this chat lacks, each in the slot it had, so a panel that comes back (an
  // extension turned on again) is where it was.
  expect(saved.left).toEqual(['extension:gone/panel', MEMORY, 'general', 'extension:plan/plan', NOTES])
})

test('a shortcut or a note opening a tab shows it in the sidebar it sits in', () => {
  layOut()
  render()
  drag(icon('right', 'Changes'), slotX('left', 1))
  let opened: string | undefined
  act(() => void (opened = choosePanelTab(CHANGES)))
  expect(opened).toBe('left')
  expect(icon('left', 'Changes').getAttribute('aria-selected')).toBe('true')
  act(() => void (opened = choosePanelTab('extension:plan/plan')))
  expect(opened).toBe('right')
  expect(icon('right', 'Plan').getAttribute('aria-selected')).toBe('true')
})
