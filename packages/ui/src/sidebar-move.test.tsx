// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { PanelTab } from '@kothar/core/shared'
import { ContextPanel, type ContextPanelProps } from './context-panel.tsx'
import { SECTION_LABEL } from './controls.tsx'
import { LeftSidebar } from './left-sidebar.tsx'
import { reloadLaunchers } from './launchers.ts'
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
  { extension: 'git', id: 'changes', title: 'Changes', icon: 'diff' },
  { extension: 'plan', id: 'plan', title: 'Plan', icon: 'checklist' },
  { extension: 'notes', id: 'notes', title: 'Notes', icon: 'note', placement: 'popup', launcher: true },
]
const CHANGES = 'extension:git/changes'
const NOTES = 'extension:notes/notes'
const extensionUi: State['extensionUi'] = { chatId: 'space', panels: PANELS, commands: [] }
const props: ContextPanelProps = {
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
  reloadLaunchers()
  openPopup(null)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

// Both sidebars, as main.tsx and chat.tsx draw them for one open chat.
function render() {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <div data-testid="left">
              <LeftSidebar panels={PANELS} nav={<nav>the spaces list</nav>} footer={<footer>Settings</footer>} body={props} />
            </div>
            <div data-testid="right">
              <ContextPanel {...props} />
            </div>
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const side = (s: 'left' | 'right') => host.querySelector<HTMLElement>(`[data-testid="${s}"]`)!
const row = (s: 'left' | 'right') => [...side(s).querySelectorAll('header [role="tablist"] button')].map((b) => b.getAttribute('aria-label'))
const icon = (s: 'left' | 'right', name: string) => side(s).querySelector<HTMLButtonElement>(`header button[aria-label="${name}"]`)!
const heading = (s: 'left' | 'right') => side(s).querySelector<HTMLElement>('[role="tabpanel"] > h2')
const menuItems = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]

function rightClick(el: HTMLElement) {
  act(() => void el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })))
}

function pick(label: string) {
  const item = menuItems().find((i) => i.textContent === label)
  if (!item) throw new Error(`no menu item "${label}" in ${menuItems().map((i) => i.textContent).join(', ')}`)
  act(() => item.click())
}

describe('arranging', () => {
  const items: SideItem[] = sideItems(PANELS, true, true)

  test('out of the box, tabs sit on the right and launchers on the left', () => {
    const { left, right } = arrange(items)
    expect(left.map((i) => i.id)).toEqual([NOTES])
    expect(right.map((i) => i.id)).toEqual(['context', CHANGES, 'extension:plan/plan'])
  })

  test('the fixed icons never move, and neither does an id the chat lacks', () => {
    movePanel(items, 'general', 'left')
    movePanel(items, 'spaces', 'right')
    movePanel(items, 'extension:gone/panel', 'left')
    expect(localStorage.getItem('kothar.panelSides')).toBeNull()
  })

  test('launchers kept at the bottom, or hidden, have no icon', () => {
    expect(sideItems(PANELS, false, true).some((i) => i.kind === 'launcher')).toBe(false)
  })
})

test('the left row starts with Spaces, which shows the spaces list with no heading of its own', () => {
  render()
  expect(row('left')).toEqual(['Spaces', 'Notes'])
  expect(row('right')).toEqual(['General', 'Context', 'Changes', 'Plan'])
  expect(icon('left', 'Spaces').getAttribute('aria-selected')).toBe('true')
  expect(side('left').textContent).toContain('the spaces list')
  expect(heading('left')).toBeNull()
  expect(side('left').querySelector('footer')).not.toBeNull()
})

test('Spaces and General have no move menu and can’t be dragged; the others can', () => {
  render()
  for (const [s, name] of [['left', 'Spaces'], ['right', 'General']] as const) {
    rightClick(icon(s, name))
    expect(menuItems()).toEqual([])
    expect(icon(s, name).draggable).toBe(false)
  }
  expect(icon('right', 'Changes').draggable).toBe(true)
  expect(icon('left', 'Notes').draggable).toBe(true)
})

test('moving a tab from its menu puts it in the other sidebar, where it shows its panel under its name', () => {
  render()
  rightClick(icon('right', 'Changes'))
  expect(menuItems().map((i) => i.textContent)).toEqual(['Move to left sidebar', 'Move earlier', 'Move later'])
  pick('Move to left sidebar')
  expect(row('left')).toEqual(['Spaces', 'Notes', 'Changes'])
  expect(row('right')).toEqual(['General', 'Context', 'Plan'])
  act(() => icon('left', 'Changes').click())
  expect(icon('left', 'Changes').getAttribute('aria-selected')).toBe('true')
  // Its name heads it, in the left sidebar's section-label style, and the spaces list makes way for it.
  expect(heading('left')!.textContent).toBe('Changes')
  expect(heading('left')!.className).toContain(SECTION_LABEL)
  expect(side('left').textContent).not.toContain('the spaces list')
  // And back.
  rightClick(icon('left', 'Changes'))
  pick('Move to right sidebar')
  expect(row('right')).toEqual(['General', 'Context', 'Plan', 'Changes'])
  // The left falls back to Spaces.
  expect(icon('left', 'Spaces').getAttribute('aria-selected')).toBe('true')
})

test('a launcher moved to the right still opens its popup', () => {
  render()
  rightClick(icon('left', 'Notes'))
  pick('Move to right sidebar')
  expect(row('left')).toEqual(['Spaces'])
  expect(row('right')).toEqual(['General', 'Context', 'Changes', 'Plan', 'Notes'])
  act(() => icon('right', 'Notes').click())
  expect(currentPopup()).toBe(NOTES)
})

test('Move earlier and Move later reorder along the row', () => {
  render()
  rightClick(icon('right', 'Plan'))
  pick('Move earlier')
  expect(row('right')).toEqual(['General', 'Context', 'Plan', 'Changes'])
  rightClick(icon('right', 'Context'))
  pick('Move later')
  expect(row('right')).toEqual(['General', 'Plan', 'Context', 'Changes'])
})

test('the move menu works from the keyboard: Shift+F10 on a focused icon, then the arrow keys and Enter', () => {
  render()
  const changes = icon('right', 'Changes')
  expect(changes.getAttribute('aria-keyshortcuts')).toBe('Shift+F10')
  act(() => changes.focus())
  act(() => void changes.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true })))
  expect(menuItems()[0]!.textContent).toBe('Move to left sidebar')
  const menu = document.querySelector<HTMLElement>('[role="menu"]')!
  act(() => void menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(row('left')).toEqual(['Spaces', 'Notes', 'Changes'])
  // The menu key does the same.
  act(() =>
    void icon('left', 'Notes').dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true })),
  )
  expect(menuItems()[0]!.textContent).toBe('Move to right sidebar')
})

test('placement survives a reload', () => {
  render()
  rightClick(icon('right', 'Changes'))
  pick('Move to left sidebar')
  act(() => icon('left', 'Changes').click())
  act(() => root.unmount())
  reloadSides()
  root = createRoot(host)
  render()
  expect(row('left')).toEqual(['Spaces', 'Notes', 'Changes'])
  expect(row('right')).toEqual(['General', 'Context', 'Plan'])
  // The left remembers its open tab, as the right does.
  expect(icon('left', 'Changes').getAttribute('aria-selected')).toBe('true')
})

test('saved panels this chat doesn’t have are ignored, and kept for when it does', () => {
  localStorage.setItem('kothar.panelSides', JSON.stringify({ left: ['extension:gone/panel', 'context', 'general', 7], right: ['spaces'] }))
  reloadSides()
  render()
  expect(row('left')).toEqual(['Spaces', 'Context', 'Notes'])
  expect(row('right')).toEqual(['General', 'Changes', 'Plan'])
  rightClick(icon('right', 'Plan'))
  pick('Move to left sidebar')
  const saved = JSON.parse(localStorage.getItem('kothar.panelSides')!)
  expect(saved.left).toEqual(['context', NOTES, 'extension:plan/plan', 'extension:gone/panel'])
})

test('a shortcut or a note opening a tab shows it in the sidebar it sits in', () => {
  render()
  rightClick(icon('right', 'Changes'))
  pick('Move to left sidebar')
  let opened: string | undefined
  act(() => void (opened = choosePanelTab(CHANGES)))
  expect(opened).toBe('left')
  expect(icon('left', 'Changes').getAttribute('aria-selected')).toBe('true')
  act(() => void (opened = choosePanelTab('extension:plan/plan')))
  expect(opened).toBe('right')
  expect(icon('right', 'Plan').getAttribute('aria-selected')).toBe('true')
})

// A drag as the browser sends it: the events carry a DataTransfer, and the pointer's x along the row.
function dragEvent(type: string, x: number, data: DataTransfer) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.assign(event, { clientX: x, clientY: 10, dataTransfer: data })
  return event
}

function transfer(): DataTransfer {
  const store = new Map<string, string>()
  return {
    get types() {
      return [...store.keys()]
    },
    setData: (t: string, v: string) => void store.set(t, v),
    getData: (t: string) => store.get(t) ?? '',
    effectAllowed: 'all',
    dropEffect: 'none',
  } as unknown as DataTransfer
}

test('dragging an icon onto the other sidebar’s row puts it where it’s dropped', () => {
  // Icons 26px wide with 2px gaps, from the row's left edge; the fixed one first.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const at = this.dataset.tabIndex === undefined ? 0 : (Number(this.dataset.tabIndex) + 1) * 28
    const width = this.dataset.tabIndex === undefined ? 300 : 26
    return { width, height: 26, top: 0, left: at, right: at + width, bottom: 26, x: at, y: 0, toJSON: () => ({}) }
  })
  render()
  const data = transfer()
  const leftRow = side('left').querySelector<HTMLElement>('[data-side="left"]')!
  act(() => void icon('right', 'Plan').dispatchEvent(dragEvent('dragstart', 0, data)))
  // Over the left half of Notes (28 to 54): before it, with a line to show where.
  act(() => void icon('left', 'Notes').dispatchEvent(dragEvent('dragover', 30, data)))
  expect(leftRow.querySelector('[data-drop-line]')).not.toBeNull()
  act(() => void icon('left', 'Notes').dispatchEvent(dragEvent('drop', 30, data)))
  // The dragged icon is gone from the right (its dragend lands nowhere), so the drop itself ends the drag.
  expect(row('left')).toEqual(['Spaces', 'Plan', 'Notes'])
  expect(row('right')).toEqual(['General', 'Context', 'Changes'])
  expect(leftRow.querySelector('[data-drop-line]')).toBeNull()
  // Along its own row: Plan dropped past Notes' middle lands after it.
  act(() => void icon('left', 'Plan').dispatchEvent(dragEvent('dragstart', 0, data)))
  act(() => void icon('left', 'Notes').dispatchEvent(dragEvent('drop', 200, data)))
  expect(row('left')).toEqual(['Spaces', 'Notes', 'Plan'])
})
