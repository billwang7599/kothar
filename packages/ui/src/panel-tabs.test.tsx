// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ChatView, State } from './state.ts'
import { RightSidebar, opensWith } from './right-sidebar.tsx'
import { NAV_LABEL, SECTION_LABEL } from './controls.tsx'
import { fitTabs, moveKeys, withoutTabHeading } from './panel-tabs.tsx'
import { ExtensionViewer as LateExtensionViewer } from './extension-viewer.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// Extension panels load late (extension-viewer.tsx); these tests draw them with their code already in, so none of them
// depends on an earlier test having drawn a panel first (the shuffled test pass).
beforeAll(async () => void (await LateExtensionViewer.late.start()))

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
    { extension: 'memory', id: 'memory', title: 'Memory', icon: 'book' },
    { extension: 'git', id: 'changes', title: 'Changes', icon: 'diff' },
    // No icon: the tab shows a letter.
    { extension: 'processes', id: 'processes', title: 'Processes' },
  ],
  commands: [],
}

// Measured widths: an empty box (each icon tab, as the ruler holds it, and the More button) is 24px. Four tabs are
// 102px with their gaps.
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
      unobserve() {}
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
            <RightSidebar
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
// The panel heading: the open tab's name, the first line of the panel body.
// The tab's heading: on its own, or on a title line with the tab's actions (the Context tab's ⋯ menu).
const heading = () => host.querySelector<HTMLElement>('[role="tabpanel"] > h2, [role="tabpanel"] > [data-panel-heading] > h2')
// Each tab's spot in the row, by name, as an order of what's there.
const rowOrder = () => tabs().join(',')
const more = () => host.querySelector<HTMLElement>('[aria-label^="More tabs"]')

// A menu item's name as a screen reader gets it: its text without the aria-hidden icon or letter.
function nameOf(el: HTMLElement) {
  const copy = el.cloneNode(true) as HTMLElement
  copy.querySelectorAll('[aria-hidden="true"]').forEach((e) => e.remove())
  return copy.textContent
}

// The ⋯ opens the shared searchable Actions list (menu.tsx MoreMenu): its rows are options.
function openMore() {
  act(() => more()!.click())
  return [...document.querySelectorAll<HTMLElement>('[role="option"]')]
}

test('the tabs sit in one row with no More menu when they fit', () => {
  render()
  expect(tabs()).toEqual(['Memory', 'Changes', 'Processes'])
  expect(more()).toBeNull()
  expect(host.querySelector('[role="tablist"]')!.className).not.toContain('overflow-x-auto')
})

test("tabs that don't fit go into the More menu, in order", () => {
  room = 54
  render()
  // More 24 + Context 26 = 50; Changes would need 26 more.
  expect(tabs()).toEqual(['Memory'])
  expect(more()!.getAttribute('aria-label')).toBe('More tabs: Changes, Processes')
  expect(openMore().map(nameOf)).toEqual(['Changes', 'Processes'])
})

test('the open tab stays in the row even when later tabs fold away', () => {
  localStorage.setItem('kothar.panelTab', 'extension:git/changes')
  room = 54
  render()
  expect(tabs()).toEqual(['Changes'])
  expect(tab('Changes').getAttribute('aria-selected')).toBe('true')
})

test('choosing a tab from More opens it and brings it into the row', () => {
  room = 54
  render()
  const processes = openMore().find((i) => nameOf(i) === 'Processes')!
  act(() => processes.click())
  expect(tab('Processes').getAttribute('aria-selected')).toBe('true')
  expect(tabs()).toEqual(['Processes'])
  expect(host.querySelector('[role="tabpanel"]')!.getAttribute('aria-label')).toBe('Processes')
})

test('widening the panel brings folded tabs back', () => {
  room = 54
  render()
  expect(more()).not.toBeNull()
  room = 120
  resize()
  expect(tabs()).toEqual(['Memory', 'Changes', 'Processes'])
  expect(more()).toBeNull()
})

test('every tab is an icon (or a letter) named for its panel', () => {
  render()
  for (const t of host.querySelectorAll<HTMLElement>('[role="tab"]')) {
    expect(t.getAttribute('aria-label')).toBeTruthy()
    // What the eye sees is hidden from screen readers; the name comes from aria-label alone.
    expect(t.querySelector('svg, span')!.getAttribute('aria-hidden')).toBe('true')
  }
  expect(tab('Memory').querySelector('svg')).not.toBeNull()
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
  expect(tooltip?.textContent).toBe(`Changes${moveKeys()}`)
})

test("a tab's name shows in a tooltip on hover", async () => {
  render()
  const changes = tab('Changes')
  act(() => {
    changes.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }))
  })
  await act(async () => new Promise((r) => setTimeout(r, 10)))
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(`Changes${moveKeys()}`)
})

test("the panel body opens with the open tab's name as its heading", () => {
  render()
  expect(heading()!.textContent).toBe('Memory')
  act(() => tab('Processes').click())
  expect(heading()!.textContent).toBe('Processes')
})

test("the heading is the panel body's first line, in the left sidebar's section-label style, not in the tab row", () => {
  render()
  const h = heading()!
  expect(host.querySelector('[role="tabpanel"]')!.firstElementChild).toBe(h.closest('[data-panel-heading]') ?? h)
  expect(host.querySelector('header')!.contains(h)).toBe(false)
  // The same look as the sidebar's Pinned and group labels (NAV_LABEL is SECTION_LABEL plus their spacing).
  expect(NAV_LABEL).toContain(SECTION_LABEL)
  for (const c of SECTION_LABEL.split(' ')) expect(h.className.split(' ')).toContain(c)
  // It truncates rather than wrapping on an extremely narrow panel.
  expect(h.querySelector('.truncate')!.textContent).toBe('Memory')
})

test('the tab row holds only icons: no name slot, and a narrow panel folds no icon for a heading', () => {
  // 102 for the icons: exactly room for all four and nothing else.
  room = 102
  render()
  expect(tabs()).toEqual(['Memory', 'Changes', 'Processes'])
  expect(more()).toBeNull()
  expect(host.querySelector('header .label-k')).toBeNull()
  expect(heading()!.textContent).toBe('Memory')
})

test("a panel that already opens with a heading of its own name doesn't show it twice", () => {
  expect(opensWith({ type: 'heading', text: 'Changes' }, 'Changes')).toBe(true)
  expect(opensWith({ type: 'stack', children: [{ type: 'section', title: 'changes', children: [] }] }, 'Changes')).toBe(true)
  expect(opensWith({ type: 'stack', children: [{ type: 'heading', text: 'This space' }] }, 'Artifacts')).toBe(false)
  expect(opensWith(undefined, 'Memory')).toBe(false)
})

test("an extension's own heading of the tab's name gives way to the chrome's, so every tab's heading looks the same", () => {
  const activity = { type: 'stack' as const, children: [{ type: 'heading' as const, text: 'Activity' }, { type: 'text' as const, text: 'Events' }] }
  const stripped = withoutTabHeading(activity, 'Activity')
  expect(stripped).toEqual({ type: 'stack', children: [{ type: 'text', text: 'Events' }] })
  // So the chrome draws PanelHeading: one heading, in one style.
  expect(opensWith(stripped, 'Activity')).toBe(false)
  expect(withoutTabHeading({ type: 'heading', text: 'mcp' }, 'MCP')).toEqual({ type: 'stack', children: [] })
  const nested = { type: 'stack' as const, children: [{ type: 'row' as const, children: [{ type: 'heading' as const, text: 'Git' }, { type: 'text' as const, text: 'x' }] }] }
  expect(withoutTabHeading(nested, 'Git')).toEqual({ type: 'stack', children: [{ type: 'row', children: [{ type: 'text', text: 'x' }] }] })
  // Any other heading stays, and the view is the same object, so nothing draws again.
  const other = { type: 'stack' as const, children: [{ type: 'heading' as const, text: 'This space' }] }
  expect(withoutTabHeading(other, 'Artifacts')).toBe(other)
})

test('switching tabs changes only the heading text; no icon moves', () => {
  render()
  const before = rowOrder()
  const nodes = [...host.querySelectorAll('[role="tab"]')]
  act(() => tab('Changes').click())
  expect(rowOrder()).toBe(before)
  // The same buttons, in the same places.
  expect([...host.querySelectorAll('[role="tab"]')]).toEqual(nodes)
  expect(heading()!.textContent).toBe('Changes')
  act(() => tab('Memory').click())
  expect(rowOrder()).toBe(before)
  expect(heading()!.textContent).toBe('Memory')
})

test('the More menu lists each folded tab with its icon and name', () => {
  room = 54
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
  function show(props: Partial<Parameters<typeof RightSidebar>[0]>) {
    act(() =>
      root.render(
        <LazyMotion features={domAnimation} strict>
          <MotionConfig transition={{ duration: 0 }}>
            <Tooltip.Provider delayDuration={0}>
              <RightSidebar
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

  test("keeps the open extension tab and the last chat's view, inert, instead of falling back to the first tab or Loading", () => {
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

})
