// @vitest-environment jsdom
// The parts around the chat that fail on their own (contained.tsx): the sidebar's list, an extension's panel, the icon
// row and the right sidebar. Each shows a short notice in its place, the rest keeps working, and it draws again by
// itself once what it's drawn from changes.
import { act, type ComponentProps, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import type { PanelTab } from '@kothar/core/shared'
import type { ExtensionView } from '@kothar/extension-api'
import { Sidebar } from './app-sidebar.tsx'
import { ExtensionViewer } from './extension-viewer.tsx'
import { PanelTabs, type TabEntry } from './panel-tabs.tsx'
import { RightSidebar, type SidebarProps } from './right-sidebar.tsx'
import { panelKey, type ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
beforeAll(async () => void (await ExtensionViewer.late.start()))

let root: Root
let host: HTMLElement
let logged: { mock: { calls: unknown[][] } }
beforeEach(() => {
  localStorage.clear()
  logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})
const render = (part: ReactNode) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            {part}
            <p>the open chat</p>
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
const notices = () => [...host.querySelectorAll('[data-late-failed] [data-notice-words]')].map((n) => n.textContent)

const space = { id: 'space', name: 'Garden', folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00.000Z', status: 'idle', items: [], draft: '', queue: [] } as ChatView
// Shapes no core sends today; one from another version could.
const oddChat = { ...space, id: 'odd', name: undefined, queue: undefined, createdAt: undefined } as unknown as ChatView
const oddView = { type: 'stack' } as ExtensionView
const text = (words: string): ExtensionView => ({ type: 'text', text: words })

const noop = () => {}
const sidebar = (chats: ChatView[]) => (
  <Sidebar
    panels={[]}
    nav={{ chats, selectedId: 'space', looking: true, connected: true, send: noop, select: noop, askName: noop, groups: [], engines: [] } as unknown as ComponentProps<typeof Sidebar>['nav']}
    settingsKeys={null as never}
    openSettings={noop}
    body={undefined}
  />
)

test("a list of spaces that can't be drawn leaves Settings and the chat, and comes back with the next change", () => {
  render(sidebar([space, oddChat]))
  expect(notices()).toEqual(["Your spaces couldn't be shown."])
  expect(host.textContent).toContain('Settings')
  expect(host.textContent).toContain('the open chat')
  expect(logged.mock.calls.length).toBeGreaterThan(0)
  render(sidebar([space]))
  expect(notices()).toEqual([])
  expect(host.textContent).toContain('Garden')
})

const PANELS: PanelTab[] = [
  { extension: 'memory', id: 'memory', title: 'Memory', icon: 'book' },
  { extension: 'git', id: 'changes', title: 'Changes', icon: 'diff' },
]
const extensionUi: SidebarProps['extensionUi'] = { chatId: 'space', panels: PANELS, commands: [] }
const right = (view: ExtensionView, send: SidebarProps['send'] = noop, ui = extensionUi) => (
  <RightSidebar
    chatId="space"
    items={[]}
    chats={[space]}
    workFolder={{ defaultPath: '/w', canSandbox: true }}
    readOnly={false}
    connected
    send={send}
    extensionUi={ui}
    panelViews={{ [panelKey('space', 'memory', 'memory')]: { view }, [panelKey('space', 'git', 'changes')]: { view: text('two files') } }}
  />
)
const tab = (name: string) => host.querySelector<HTMLElement>(`[role="tab"][aria-label="${name}"]`)!

test("an extension's panel that can't be drawn leaves the tabs and the chat, and draws its next view", () => {
  const sent: string[] = []
  const send: SidebarProps['send'] = (m) => void sent.push(m.type)
  render(right(oddView, send))
  expect(notices()).toEqual(["This panel couldn't be shown."])
  expect(host.textContent).toContain('the open chat')
  // Still open as its extension sees it, or its next view would never come.
  expect(sent).toEqual(['extension.panel.get'])
  render(right(text('three facts'), send))
  expect(notices()).toEqual([])
  expect(host.textContent).toContain('three facts')
})

test('switching from a broken panel to another and back tries it again', () => {
  render(right(oddView))
  act(() => tab('Changes').click())
  expect(notices()).toEqual([])
  expect(host.textContent).toContain('two files')
  act(() => tab('Memory').click())
  expect(notices()).toEqual(["This panel couldn't be shown."])
})

test("a right sidebar that can't be drawn keeps its place beside the chat, and comes back with its next tabs", () => {
  render(right(text('three facts'), noop, { chatId: 'space', panels: [null], commands: [] } as unknown as typeof extensionUi))
  expect(notices()).toEqual(["The right sidebar couldn't be shown."])
  expect(host.querySelector('aside[aria-label="Right sidebar"]')).not.toBeNull()
  render(right(text('three facts')))
  expect(notices()).toEqual([])
  expect(host.textContent).toContain('three facts')
})

test("an extension's view anywhere else (a dock, a popup, a card) is contained too", () => {
  const props = { extension: 'memory', name: 'Memory' }
  render(<ExtensionViewer {...props} view={oddView} />)
  expect(notices()).toEqual(["This panel couldn't be shown."])
  render(<ExtensionViewer {...props} view={text('three facts')} />)
  expect(notices()).toEqual([])
  expect(host.textContent).toContain('three facts')
})

test("an icon row that can't be drawn is replaced alone, and comes back once its tabs change", () => {
  const good: TabEntry = { id: 'memory', label: 'Memory' }
  render(<PanelTabs tabs={[good, null as unknown as TabEntry]} active="memory" choose={noop} />)
  expect(notices()).toEqual(["These tabs couldn't be shown."])
  expect(host.textContent).toContain('the open chat')
  render(<PanelTabs tabs={[good]} active="memory" choose={noop} />)
  expect(notices()).toEqual([])
  expect(tab('Memory')).not.toBeNull()
})

test('a part that works is never started afresh by a change', () => {
  const field = { type: 'section', title: 'Facts', children: [text('one')] } as unknown as ExtensionView
  render(<ExtensionViewer extension="memory" view={field} />)
  const before = host.querySelector('p, section, div')
  render(<ExtensionViewer extension="memory" view={{ ...field } as ExtensionView} />)
  expect(host.querySelector('p, section, div')).toBe(before)
})
