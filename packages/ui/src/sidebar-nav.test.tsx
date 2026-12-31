// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { PanelTab } from '@kothar/core/shared'
import { RightSidebar, type SidebarProps } from './right-sidebar.tsx'
import { LeftSidebar } from './left-sidebar.tsx'
import { reloadSides } from './panel-sides.ts'
import { chooseSideTab, currentPopup, openPopup } from './panel-tab.ts'
import { NAV_STYLE_KEY, reloadNavStyle, setNavStyle, tabBarShown } from './sidebar-nav.tsx'
import { formatBinding, resetBinding, setBinding } from './shortcuts.ts'
import { AppearancePage } from './settings/appearance.tsx'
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
const MEMORY: PanelTab = { extension: 'memory', id: 'memory', title: 'Memory', icon: 'book' }
const CHANGES: PanelTab = { extension: 'git', id: 'changes', title: 'Changes', icon: 'diff' }
const LAUNCHERS: PanelTab[] = [
  { extension: 'artifacts', id: 'library', title: 'Artifacts', icon: 'layers', placement: 'popup', launcher: true },
  { extension: 'notes', id: 'notes', title: 'Notes', icon: 'note', placement: 'popup', launcher: true },
]
const propsWith = (panels: PanelTab[]): SidebarProps => ({
  chatId: 'space',
  items: [],
  chats: [space],
  workFolder: { defaultPath: '/w', canSandbox: true },
  readOnly: false,
  connected: true,
  send: () => {},
  extensionUi: { chatId: 'space', panels, commands: [] } satisfies State['extensionUi'],
})

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  localStorage.clear()
  reloadSides()
  reloadNavStyle()
  openPopup(null)
  chooseSideTab('right', 'extension:memory/memory')
  chooseSideTab('left', 'spaces')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function render(panels: PanelTab[] = [MEMORY, CHANGES, ...LAUNCHERS], settings = false) {
  const props = propsWith(panels)
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <div data-testid="left">
              <LeftSidebar
                panels={panels}
                nav={(launchers) => (
                  <nav>
                    {launchers}
                    <button>Home</button>
                    <h2>Spaces</h2>
                  </nav>
                )}
                footer={null}
                body={props}
              />
            </div>
            <div data-testid="right">
              <RightSidebar {...props} />
            </div>
            {settings && (
              <div data-testid="settings">
                <AppearancePage />
              </div>
            )}
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const part = (s: string) => host.querySelector<HTMLElement>(`[data-testid="${s}"]`)!
const toolbar = (s: 'left' | 'right') => part(s).querySelector<HTMLElement>('[role="toolbar"]')
const names = (els: Iterable<Element>) => [...els].map((e) => e.getAttribute('aria-label'))
const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

test('the rule: a tab bar shows with two tabs or more, or any launcher; never for one tab', () => {
  expect(tabBarShown([{ id: 'a', label: 'A' }])).toBe(false)
  expect(tabBarShown([{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }])).toBe(true)
  expect(tabBarShown([{ id: 'a', label: 'A' }, { id: 'n', label: 'Notes', open: () => {} }])).toBe(true)
})

test('left: one tab (Spaces) hides the tab bar; two tabs show it', () => {
  render()
  expect(toolbar('left')).toBeNull()
  expect(part('left').querySelector('header')).toBeNull()
  // The Spaces list keeps its own heading.
  expect(part('left').querySelector('h2')!.textContent).toBe('Spaces')
  act(() => root.unmount())
  root = createRoot(host)
  localStorage.setItem('kothar.panelSides', JSON.stringify({ left: ['extension:git/changes'], right: [] }))
  reloadSides()
  render()
  expect(names(toolbar('left')!.querySelectorAll('button'))).toEqual(['Spaces', 'Changes'])
})

test('right: one tab hides the tab bar, its name heading the panel; two tabs show it', () => {
  render([MEMORY, ...LAUNCHERS])
  expect(toolbar('right')).toBeNull()
  expect(part('right').querySelector('h2')!.textContent).toBe('Memory')
  render()
  expect(names(toolbar('right')!.querySelectorAll('button'))).toEqual(['Memory', 'Changes'])
})

test('the launchers sit first, above Home and the Spaces heading, as named rows by default', () => {
  render()
  const rows = part('left').querySelector('[data-nav-rows="left"]')!
  expect(names(rows.querySelectorAll('button'))).toEqual(['Home', 'Search', 'Artifacts', 'Notes'])
  expect(rows.querySelector('[data-launcher-name]')!.textContent).toBe('Home')
  const home = [...part('left').querySelectorAll('button')].find((b) => b.textContent === 'Home')!
  expect(before(rows, home)).toBe(true)
  expect(before(home, part('left').querySelector('h2')!)).toBe(true)
  act(() => (rows.querySelector('button[aria-label="Notes"]') as HTMLButtonElement).click())
  expect(currentPopup()).toBe('extension:notes/notes')
})

test("the launcher rows' hover wash is half the open row's fill, never the same full fill (P-08)", () => {
  render()
  const rows = part('left').querySelector('[data-nav-rows="left"]')!
  const wash = rows.querySelector<HTMLElement>(':scope > span[aria-hidden="true"]')!
  expect(wash.classList).toContain('bg-raised/50')
  expect(wash.classList).not.toContain('bg-raised')
})

test("a List row never prints its keys: they're its whole hint, on hover or keyboard focus, as remapped", async () => {
  setBinding('inbox', 'Mod+Shift+J')
  try {
    render()
    const rows = part('left').querySelector('[data-nav-rows="left"]')!
    const inbox = rows.querySelector<HTMLButtonElement>('button[aria-label="Home"]')!
    expect(inbox.textContent).toBe('Home')
    expect(rows.querySelector('kbd')).toBeNull()
    const tip = () => document.querySelector('[role="tooltip"]')?.textContent
    // Keyboard focus shows it (a key was pressed, so the focus came from the keyboard).
    act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })))
    act(() => inbox.focus())
    expect(tip()).toBe(formatBinding('Mod+Shift+J'))
    // Under the row's end, inside the sidebar: to its right, it covered the chat header's title beside the top rows.
    const bubble = document.querySelector('[role="tooltip"]')!.closest('[data-side]')!
    expect([bubble.getAttribute('data-side'), bubble.getAttribute('data-align')]).toEqual(['bottom', 'end'])
    act(() => inbox.blur())
    // So does hovering.
    await act(async () => {
      inbox.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(tip()).toBe(formatBinding('Mod+Shift+J'))
  } finally {
    resetBinding('inbox')
  }
})

test('left Icons: the launchers become a row of icon buttons, still above Home, still opening their popups', () => {
  setNavStyle('left', 'icons')
  render()
  expect(part('left').querySelector('[data-nav-rows]')).toBeNull()
  const row = part('left').querySelector('[data-launcher-rows] [role="toolbar"]')!
  expect(names(row.querySelectorAll('button'))).toEqual(['Home', 'Search', 'Artifacts', 'Notes'])
  // Names live in hints, not inline.
  expect(row.textContent).toBe('')
  act(() => (row.querySelector('button[aria-label="Artifacts"]') as HTMLButtonElement).click())
  expect(currentPopup()).toBe('extension:artifacts/library')
})

test('right List: the panel tabs become named rows; picking one shows it', () => {
  setNavStyle('right', 'list')
  render()
  expect(toolbar('right')).toBeNull()
  const rows = part('right').querySelector('[data-nav-rows="right"]')!
  expect(rows.getAttribute('role')).toBe('tablist')
  expect(names(rows.querySelectorAll('[role="tab"]'))).toEqual(['Memory', 'Changes'])
  expect(rows.querySelector('[aria-selected="true"]')!.getAttribute('aria-label')).toBe('Memory')
  act(() => (rows.querySelector('[aria-label="Changes"]') as HTMLButtonElement).click())
  expect(rows.querySelector('[aria-selected="true"]')!.getAttribute('aria-label')).toBe('Changes')
  // One tab hides the list too.
  render(LAUNCHERS)
  expect(part('right').querySelector('[data-nav-rows]')).toBeNull()
})

test('Settings → Appearance → Sidebar navigation picks each side, saved in this window', () => {
  render(undefined, true)
  const section = part('settings').querySelector('#section-sidebar-navigation')!
  expect(section).not.toBeNull()
  const pickers = [...section.querySelectorAll('[aria-label$="navigation"]')]
  expect(names(pickers)).toEqual(['Left sidebar navigation', 'Right sidebar navigation'])
  expect(pickers.map((p) => p.textContent)).toEqual(['List', 'Icons'])
  act(() => setNavStyle('right', 'list'))
  expect(JSON.parse(localStorage.getItem(NAV_STYLE_KEY)!)).toEqual({ left: 'list', right: 'list' })
  localStorage.setItem(NAV_STYLE_KEY, '{"left":"sideways"}')
  act(() => reloadNavStyle())
  expect(pickers.map((p) => p.textContent)).toEqual(['List', 'Icons'])
})
