// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { PanelTab } from '@kothar/core/shared'
import { RightSidebar, type SidebarProps } from './right-sidebar.tsx'
import { LeftSidebar } from './left-sidebar.tsx'
import { gapsFor, HAIRLINE, layout, nearestGap, SLOT, type RowIcon } from './panel-drag.ts'
import { reloadSides } from './panel-sides.ts'
import { openPopup } from './panel-tab.ts'
import { moveKeys } from './panel-tabs.tsx'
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
  { extension: 'artifacts', id: 'library', title: 'Artifacts', icon: 'layers', placement: 'popup', launcher: true },
]
const CHANGES = 'extension:git/changes'
const PLAN = 'extension:plan/plan'
const NOTES = 'extension:notes/notes'
const ARTIFACTS = 'extension:artifacts/library'
const props: SidebarProps = {
  chatId: 'space',
  items: [],
  chats: [space],
  workFolder: { defaultPath: '/w', canSandbox: true },
  readOnly: false,
  connected: true,
  send: () => {},
  extensionUi: { chatId: 'space', panels: PANELS, commands: [] } satisfies State['extensionUi'],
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

function render() {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <div data-testid="left">
              <LeftSidebar panels={PANELS} nav={(l) => <><nav>the spaces list</nav>{l}</>} footer={null} body={props} />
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
const toolbar = (s: 'left' | 'right') => side(s).querySelector<HTMLElement>('header [role="toolbar"]')!
const buttons = (s: 'left' | 'right') => [...toolbar(s).querySelectorAll<HTMLButtonElement>('button')]
const row = (s: 'left' | 'right') => buttons(s).map((b) => b.getAttribute('aria-label'))
const icon = (s: 'left' | 'right', name: string) => toolbar(s).querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!
const hairline = (s: 'left' | 'right') => toolbar(s).querySelector('[data-hairline]')
// What comes before and after the hairline, by name.
const halves = (s: 'left' | 'right') => {
  const line = hairline(s)!
  const names = (els: Element[]) => els.map((b) => b.getAttribute('aria-label'))
  const all = buttons(s)
  return [
    names(all.filter((b) => b.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING)),
    names(all.filter((b) => b.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_PRECEDING)),
  ]
}
const press = (key: string, init: KeyboardEventInit = {}) =>
  act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })))
const status = (s: 'left' | 'right') => toolbar(s).querySelector('[role="status"]')!.textContent!.trim()
const saved = () => JSON.parse(localStorage.getItem('kothar.panelSides') ?? 'null')
// On the left, the Inbox and launchers are labelled rows under the Spaces list, not icons; on the right they stay icons.
const launcherRows = () => [...side('left').querySelectorAll('[data-launcher-rows] button')].map((b) => b.querySelector('[data-launcher-name]')?.textContent)
const LAUNCHERS_RIGHT = JSON.stringify({ left: [], right: [NOTES, ARTIFACTS] })
function launchersRight() {
  localStorage.setItem('kothar.panelSides', LAUNCHERS_RIGHT)
  reloadSides()
}
// Changes moved to the left, so the left sidebar has two tabs and shows its tab bar.
function changesLeft(right: string[] = []) {
  localStorage.setItem('kothar.panelSides', JSON.stringify({ left: [CHANGES], right }))
  reloadSides()
}

describe('the row', () => {
  test('holds tabs, a hairline, then launchers; with one kind only, no hairline', () => {
    render()
    // With Spaces its only tab, the left sidebar has no tab bar; its launchers are labelled rows, the Inbox first.
    expect(side('left').querySelector('[role="toolbar"]')).toBeNull()
    expect(launcherRows()).toEqual(['Home', 'Search', 'Notes', 'Artifacts'])
    expect(row('right')).toEqual(['Memory', 'Changes', 'Plan'])
    expect(hairline('right')).toBeNull()
    act(() => root.unmount())
    root = createRoot(host)
    launchersRight()
    render()
    expect(halves('right')).toEqual([['Memory', 'Changes', 'Plan'], ['Notes', 'Artifacts']])
    // Home and Search don't move: they stay on the left.
    expect(launcherRows()).toEqual(['Home', 'Search'])
  })

  test('a saved layout that mixes kinds loads grouped, each kind in its order', () => {
    localStorage.setItem('kothar.panelSides', JSON.stringify({ left: [ARTIFACTS, CHANGES, NOTES, PLAN], right: [] }))
    reloadSides()
    render()
    expect(row('left')).toEqual(['Spaces', 'Changes', 'Plan'])
    expect(launcherRows()).toEqual(['Home', 'Search', 'Artifacts', 'Notes'])
  })

  test('tabs sit in a tablist of their own; launchers are buttons beside it in the toolbar', () => {
    launchersRight()
    render()
    const tablist = toolbar('right').querySelector('[role="tablist"]')!
    expect([...tablist.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Memory', 'Changes', 'Plan'])
    for (const name of ['Notes', 'Artifacts']) {
      expect(icon('right', name).getAttribute('role')).toBeNull()
      expect(icon('right', name).closest('[role="tablist"]')).toBeNull()
    }
    act(() => root.unmount())
    root = createRoot(host)
    changesLeft()
    render()
    expect(toolbar('left').getAttribute('aria-label')).toBe('Left sidebar icons')
  })

  test('icons that can move show a grab cursor and name their keys; fixed ones do neither', () => {
    changesLeft([NOTES, ARTIFACTS])
    render()
    expect(icon('right', 'Notes').className).toContain('cursor-grab')
    expect(icon('right', 'Notes').getAttribute('aria-keyshortcuts')).toBe('Alt+ArrowLeft Alt+ArrowRight')
    for (const [s, name] of [['left', 'Spaces']] as const) {
      expect(icon(s, name).className).not.toContain('cursor-grab')
      expect(icon(s, name).hasAttribute('aria-keyshortcuts')).toBe(false)
    }
  })

  test('the hint on a movable icon ends with how to move it, spelled for the platform', async () => {
    expect(moveKeys(true)).toBe('Drag or ⌥← ⌥→ to move')
    expect(moveKeys(false)).toBe('Drag or Alt+← Alt+→ to move')
    changesLeft()
    render()
    act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })))
    act(() => icon('right', 'Plan').focus())
    await act(async () => {})
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(`Plan${moveKeys()}`)
    act(() => icon('left', 'Spaces').focus())
    await act(async () => {})
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Spaces')
  })
})

describe('the keyboard', () => {
  test('each row is one Tab stop: the open tab, else the first icon', () => {
    changesLeft()
    render()
    for (const s of ['left', 'right'] as const) {
      const stops = buttons(s).filter((b) => b.tabIndex === 0)
      expect(stops.map((b) => b.getAttribute('aria-label'))).toEqual([s === 'left' ? 'Spaces' : 'Memory'])
    }
  })

  test('←/→ move focus along the row, across the hairline and round the ends; Home and End jump to the ends', () => {
    launchersRight()
    render()
    act(() => icon('right', 'Memory').focus())
    press('ArrowRight')
    expect(document.activeElement).toBe(icon('right', 'Changes'))
    press('ArrowRight')
    press('ArrowRight')
    expect(document.activeElement).toBe(icon('right', 'Notes'))
    press('ArrowRight')
    press('ArrowRight')
    expect(document.activeElement).toBe(icon('right', 'Memory'))
    press('ArrowLeft')
    expect(document.activeElement).toBe(icon('right', 'Artifacts'))
    press('Home')
    expect(document.activeElement).toBe(icon('right', 'Memory'))
    press('End')
    expect(document.activeElement).toBe(icon('right', 'Artifacts'))
    // The Tab stop follows focus while it's in the row.
    expect(buttons('right').filter((b) => b.tabIndex === 0)).toEqual([icon('right', 'Artifacts')])
  })

  test('⌥←/⌥→ move the focused icon within its kind, keep focus on it, save the order and say so', () => {
    launchersRight()
    render()
    act(() => icon('right', 'Memory').focus())
    press('ArrowRight', { altKey: true })
    expect(row('right')).toEqual(['Changes', 'Memory', 'Plan', 'Notes', 'Artifacts'])
    expect(document.activeElement).toBe(icon('right', 'Memory'))
    expect(status('right')).toBe('Memory moved, 2 of 3')
    act(() => icon('right', 'Artifacts').focus())
    press('ArrowLeft', { altKey: true })
    expect(row('right')).toEqual(['Changes', 'Memory', 'Plan', 'Artifacts', 'Notes'])
    expect(document.activeElement).toBe(icon('right', 'Artifacts'))
    expect(status('right')).toBe('Artifacts moved, 1 of 2')
  })

  test('at either end of its kind an icon stays put and says so', () => {
    launchersRight()
    render()
    act(() => icon('right', 'Notes').focus())
    press('ArrowLeft', { altKey: true })
    expect(row('right')).toEqual(['Memory', 'Changes', 'Plan', 'Notes', 'Artifacts'])
    expect(status('right')).toBe('Notes is already first')
    act(() => icon('right', 'Plan').focus())
    press('ArrowRight', { altKey: true })
    expect(row('right')).toEqual(['Memory', 'Changes', 'Plan', 'Notes', 'Artifacts'])
    expect(status('right')).toBe('Plan is already last')
    expect(localStorage.getItem('kothar.panelSides')).toBe(LAUNCHERS_RIGHT)
  })

  test('a moved tab never crosses into the launchers, and fixed icons never move', () => {
    launchersRight()
    render()
    act(() => icon('right', 'Plan').focus())
    press('ArrowRight', { altKey: true })
    expect(halves('right')).toEqual([['Memory', 'Changes', 'Plan'], ['Notes', 'Artifacts']])
    act(() => root.unmount())
    root = createRoot(host)
    changesLeft()
    render()
    act(() => icon('left', 'Spaces').focus())
    press('ArrowRight', { altKey: true })
    press('ArrowLeft', { altKey: true })
    expect(row('left')).toEqual(['Spaces', 'Changes'])
  })

  test('arrows with other modifiers are left alone', () => {
    render()
    act(() => icon('right', 'Memory').focus())
    press('ArrowRight', { altKey: true, shiftKey: true })
    press('ArrowRight', { metaKey: true })
    expect(document.activeElement).toBe(icon('right', 'Memory'))
    expect(saved()).toBeNull()
  })
})

describe('dropping', () => {
  // Spaces (fixed tab), Changes (tab), then Inbox (fixed launcher) and Notes, Artifacts.
  const left: RowIcon[] = [
    { id: 'spaces', kind: 'tab', movable: false },
    { id: CHANGES, kind: 'tab', movable: true },
    { id: 'inbox', kind: 'launcher', movable: false },
    { id: NOTES, kind: 'launcher', movable: true },
    { id: ARTIFACTS, kind: 'launcher', movable: true },
  ]

  test('icons sit a slot apart, with the hairline between the kinds', () => {
    const { at, hairline } = layout(left, true)
    expect(hairline).toBe(2 * SLOT)
    expect(at.get('inbox')).toBe(2 * SLOT + HAIRLINE)
    expect(at.get(ARTIFACTS)).toBe(4 * SLOT + HAIRLINE)
  })

  test('a tab may only open a gap among the tabs, and a launcher among the launchers, after the Inbox', () => {
    expect(gapsFor(left, 'tab', PLAN)).toEqual([0, 1])
    expect(gapsFor(left, 'launcher', 'extension:other/x')).toEqual([1, 2, 3])
    // A tab let go far right, over the launchers, lands at the end of the tabs, before the hairline.
    expect(nearestGap(left, true, 10 * SLOT, PLAN, 'tab')).toBe(1)
    expect(layout(left, true, PLAN, { index: 1, kind: 'tab' }).hole).toBe(2 * SLOT)
    // A launcher let go over Spaces lands first among the launchers, after the Inbox.
    expect(nearestGap(left, true, 0, 'extension:other/x', 'launcher')).toBe(1)
    expect(layout(left, true, 'extension:other/x', { index: 1, kind: 'launcher' }).hole).toBe(3 * SLOT + HAIRLINE)
  })

  test('opening a gap among the tabs slides the hairline and the launchers aside with them', () => {
    const during = layout(left, true, PLAN, { index: 0, kind: 'tab' })
    const natural = layout(left, true)
    expect(during.hairline! - natural.hairline!).toBe(SLOT)
    expect(during.at.get('inbox')! - natural.at.get('inbox')!).toBe(SLOT)
    expect(during.at.get(CHANGES)! - natural.at.get(CHANGES)!).toBe(SLOT)
  })
})
