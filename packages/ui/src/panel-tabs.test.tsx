// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ChatView, State } from './state.ts'
import { ContextPanel } from './context-panel.tsx'
import { fitTabs } from './panel-tabs.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

describe('fitTabs', () => {
  test('keeps every tab when they all fit', () => {
    expect(fitTabs([60, 60, 90], 300, 24, 0)).toEqual([true, true, true])
  })

  test('shows every tab before the row is measured', () => {
    expect(fitTabs([60, 60, 90], 0, 24, 1)).toEqual([true, true, true])
  })

  test('keeps the open tab, then the others in order while they fit beside More', () => {
    // More 24 + open tab 92 + first tab 62 = 178; the next would need 62 more.
    expect(fitTabs([60, 60, 60, 90], 200, 24, 3)).toEqual([true, false, false, true])
  })

  test('keeps the open tab even when it alone overflows', () => {
    expect(fitTabs([60, 300], 100, 24, 1)).toEqual([false, true])
  })
})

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
const extensionUi: State['extensionUi'] = {
  chatId: 'space',
  panels: [
    { extension: 'git', id: 'changes', title: 'Changes', icon: 'diff' },
    // No icon: the tab shows a letter.
    { extension: 'processes', id: 'processes', title: 'Processes' },
  ],
  commands: [],
}

// Measured widths: an empty box (each icon tab, as the ruler holds it, and the More button) is 24px; text is 7px a
// letter plus 16px (the open tab's name: Context 65). Four tabs are 102px with their gaps.
let room: number
let resize: () => void
let root: Root
let host: HTMLDivElement

beforeEach(() => {
  localStorage.clear()
  room = 400
  resize = () => {}
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => room)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = this.textContent ? this.textContent.length * 7 + 16 : 24
    return { width, height: 24, top: 0, left: 0, right: width, bottom: 24, x: 0, y: 0, toJSON: () => ({}) }
  })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = () => act(() => callback())
      }
      observe() {}
      disconnect() {}
    },
  )
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function render() {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <ContextPanel
              chatId="space"
              items={[]}
              chats={[space]}
              workFolder={{ defaultPath: '/w', canSandbox: true }}
              readOnly={false}
              connected
              send={() => {}}
              extensionUi={extensionUi}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const tabs = () => [...host.querySelectorAll('[role="tab"]')].map((t) => t.getAttribute('aria-label'))
const tab = (name: string) => [...host.querySelectorAll('[role="tab"]')].find((t) => t.getAttribute('aria-label') === name) as HTMLElement
// The open tab's name after the icons, when it fits.
const shownName = () => host.querySelector('header [aria-hidden="true"].label-k')?.textContent ?? null
const more = () => host.querySelector<HTMLElement>('[aria-label^="More tabs"]')

// A menu item's name as a screen reader gets it: its text without the aria-hidden icon or letter.
function nameOf(el: HTMLElement) {
  const copy = el.cloneNode(true) as HTMLElement
  copy.querySelectorAll('[aria-hidden="true"]').forEach((e) => e.remove())
  return copy.textContent
}

function openMore() {
  act(() => void more()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
}

test('the tabs sit in one row with no More menu when they fit', () => {
  render()
  expect(tabs()).toEqual(['General', 'Context', 'Changes', 'Processes'])
  expect(more()).toBeNull()
  expect(host.querySelector('[role="tablist"]')!.className).not.toContain('overflow-x-auto')
})

test("tabs that don't fit go into the More menu, in order", () => {
  room = 80
  render()
  // More 24 + Context 26 + General 26 = 76; Changes would need 26 more.
  expect(tabs()).toEqual(['General', 'Context'])
  expect(more()!.getAttribute('aria-label')).toBe('More tabs: Changes, Processes')
  expect(openMore().map(nameOf)).toEqual(['Changes', 'Processes'])
})

test('the open tab stays in the row even when later tabs fold away', () => {
  localStorage.setItem('kothar.panelTab', 'extension:git/changes')
  room = 80
  render()
  expect(tabs()).toEqual(['General', 'Changes'])
  expect(tab('Changes').getAttribute('aria-selected')).toBe('true')
})

test('choosing a tab from More opens it and brings it into the row', () => {
  room = 80
  render()
  const processes = openMore().find((i) => nameOf(i) === 'Processes')!
  act(() => processes.click())
  expect(tab('Processes').getAttribute('aria-selected')).toBe('true')
  expect(tabs()).toEqual(['General', 'Processes'])
  expect(host.querySelector('[role="tabpanel"]')!.getAttribute('aria-label')).toBe('Processes')
})

test('widening the panel brings folded tabs back', () => {
  room = 80
  render()
  expect(more()).not.toBeNull()
  room = 120
  resize()
  expect(tabs()).toEqual(['General', 'Context', 'Changes', 'Processes'])
  expect(more()).toBeNull()
})

test('every tab is an icon (or a letter) named for its panel', () => {
  render()
  for (const t of host.querySelectorAll<HTMLElement>('[role="tab"]')) {
    expect(t.getAttribute('aria-label')).toBeTruthy()
    // What the eye sees is hidden from screen readers; the name comes from aria-label alone.
    expect(t.querySelector('svg, span')!.getAttribute('aria-hidden')).toBe('true')
  }
  expect(tab('General').querySelector('svg')).not.toBeNull()
  expect(tab('Changes').querySelector('svg')).not.toBeNull()
  // Processes declares no icon, so it wears its first letter.
  expect(tab('Processes').querySelector('svg')).toBeNull()
  expect(tab('Processes').textContent).toBe('P')
})

test("a tab's name shows in a tooltip on keyboard focus", async () => {
  render()
  act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })))
  act(() => tab('Changes').focus())
  await act(async () => {})
  const tooltip = document.querySelector('[role="tooltip"]')
  expect(tooltip?.textContent).toBe('Changes')
})

test("a tab's name shows in a tooltip on hover", async () => {
  render()
  const changes = tab('Changes')
  act(() => {
    changes.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }))
  })
  await act(async () => new Promise((r) => setTimeout(r, 10)))
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Changes')
})

test("the open tab's name shows after the icons only when it fits, and the icons never move", () => {
  render()
  expect(shownName()).toBe('Context')
  // 102 for the icons + 8 + 65 for the name = 175.
  room = 170
  resize()
  expect(shownName()).toBeNull()
  expect(tabs()).toEqual(['General', 'Context', 'Changes', 'Processes'])
})

test('the More menu lists each folded tab with its icon and name', () => {
  room = 80
  render()
  const items = openMore()
  expect(items.map(nameOf)).toEqual(['Changes', 'Processes'])
  expect(items[0]!.querySelector('svg')).not.toBeNull()
})

describe('switching to a chat whose panels are on their way', () => {
  const borrowed: State['extensionUi'] = { ...extensionUi!, stale: true }
  const views = (stale?: true): State['panelViews'] => ({
    'space/git/changes': { view: { type: 'text', text: 'Last chat changes' } as never, ...(stale && { stale }) },
  })
  function show(props: Partial<Parameters<typeof ContextPanel>[0]>) {
    act(() =>
      root.render(
        <LazyMotion features={domAnimation} strict>
          <MotionConfig transition={{ duration: 0 }}>
            <Tooltip.Provider delayDuration={0}>
              <ContextPanel
                chatId="space"
                chats={[space]}
                workFolder={{ defaultPath: '/w', canSandbox: true }}
                readOnly={false}
                connected
                send={() => {}}
                {...props}
              />
            </Tooltip.Provider>
          </MotionConfig>
        </LazyMotion>,
      ),
    )
  }
  const panel = () => host.querySelector<HTMLElement>('[role="tabpanel"]')!

  test("keeps the open extension tab and the last chat's view, inert, instead of falling back to Context or Loading", () => {
    localStorage.setItem('kothar.panelTab', 'extension:git/changes')
    show({ extensionUi: borrowed, panelViews: views(true) })
    expect(panel().getAttribute('aria-label')).toBe('Changes')
    expect(panel().textContent).not.toContain('Loading…')
    expect(panel().hasAttribute('inert')).toBe(true)
    expect(panel().getAttribute('aria-busy')).toBe('true')

    show({ extensionUi, panelViews: views() })
    expect(panel().getAttribute('aria-label')).toBe('Changes')
    expect(panel().hasAttribute('inert')).toBe(false)
  })

  test("marks the Context tab busy while its items are the last chat's", () => {
    show({ items: [], itemsStale: true, extensionUi })
    expect(panel().hasAttribute('inert')).toBe(true)
    show({ items: [], extensionUi })
    expect(panel().hasAttribute('inert')).toBe(false)
  })
})
