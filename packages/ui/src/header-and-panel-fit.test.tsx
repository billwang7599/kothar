// @vitest-environment jsdom
// Things that overlapped in a narrow chat column (the maintainer's screenshot, 2026-12-06): the folders button's "+1"
// drawn over the Allow all chip, the space name squeezed to "cs34…" while the chips kept their width, the right
// sidebar's toggle pushed out of the header over the sidebar's first row, and the MCP tab's switches cut off at the
// panel's right edge, sitting above their server's name. jsdom lays nothing out, so these check the classes that keep
// it from happening; scripts/check-squeeze.mjs and real screenshots check the layout itself.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ExtensionView } from '@kothar/extension-api'
import type { EngineAccounts } from '@kothar/core/shared'
import { ChatHeader } from './chat/header.tsx'
import { HEADER_GIVES_WAY } from './chat/header-gives-way.ts'
import { ExtensionViewer } from './extension-view.tsx'
import { RightSidebar } from './right-sidebar.tsx'
import { panelKey, type ChatView } from './state.ts'
import { usageFor } from './usage.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  localStorage.clear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  localStorage.clear()
})

const render = (node: React.ReactNode) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>{node}</Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )

const space: ChatView = {
  id: 'space',
  name: 'cs348 operating systems',
  folders: ['/code/cs348', '/code/notes'],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
  allowAll: true,
  usage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 161.31, turns: 1, calls: 0, unpriced: 0 },
}
const resetsAt = new Date(Date.now() + 2 * 3600_000).toISOString()
const accounts: EngineAccounts = {
  engine: 'fake',
  active: 'work',
  apiKeys: false,
  accounts: [
    { id: 'work', kind: 'login', limits: { windows: [{ kind: 'short', usedFraction: 0.95, resetsAt }], at: new Date().toISOString() } },
    { id: 'home', kind: 'login' },
  ],
}

function renderHeader() {
  render(
    <ChatHeader
      chat={space}
      line={[space]}
      folder="~/code/cs348"
      workFolder={{ defaultPath: '/w', canSandbox: true }}
      accounts={accounts}
      engineOff={false}
      canSend
      send={() => {}}
      openSettings={() => {}}
      sidebarOpen
      toggleSidebar={() => {}}
      contextOpen
      toggleContext={() => {}}
      usage={usageFor([space], space)}
    />,
  )
  return host.querySelector<HTMLElement>('[data-chat-header]')!
}

const classes = (el: Element) => el.getAttribute('class') ?? ''
const breakpoint = (cls: string) => Number(/\[(\d+)px\]/.exec(cls)?.[1])

test('the header narrows by its own width, never past its edge, the name keeping 16 characters before anything else', () => {
  const header = renderHeader()
  // A container: what gives way follows the chat column, which is narrow in a wide window with both sidebars open.
  expect(classes(header)).toContain('@container/header')
  expect(classes(header)).toContain('overflow-hidden')
  // Nothing in it steps by the window's width.
  for (const el of [header, ...header.querySelectorAll('*')]) expect(classes(el)).not.toMatch(/(^|\s)(max|min)-\[\d+px\]:/)
  const name = header.querySelector('[data-chat-name]')!
  expect(name.textContent).toBe(space.name)
  // It never shrinks for the folders beside it: they give way first. Its cap keeps 16 characters once they show.
  expect(classes(name)).toMatch(/(^|\s)shrink-0(\s|$)/)
  expect(HEADER_GIVES_WAY.wideName).toContain('max(16ch,50%)')
})

test("a short name's folders button sits right after it, with no width held for 16 characters", () => {
  const header = renderHeader()
  const name = header.querySelector('[data-chat-name]')!
  // A min-width would hold 16 characters of empty room after a short name like "cs489 nlp" (Bill's screenshot).
  expect(classes(name)).not.toMatch(/(^|\s|:)min-w-/)
  expect(name.nextElementSibling).toBe(header.querySelector('[data-header-folders]'))
})

test('the cost goes first, then the folders button, then the reset time; the ring and Allow all stay', () => {
  const header = renderHeader()
  const cost = header.querySelector('[aria-label^="Usage:"]')!
  const folders = header.querySelector('[data-header-folders]')!
  const reset = [...header.querySelectorAll('[data-usage-meter] span')].find((s) => s.textContent?.startsWith('Resets'))!
  expect(classes(cost)).toContain(HEADER_GIVES_WAY.cost)
  expect(classes(folders)).toContain(HEADER_GIVES_WAY.folders)
  expect(classes(reset)).toContain(HEADER_GIVES_WAY.reset)
  expect(breakpoint(HEADER_GIVES_WAY.cost)).toBeGreaterThan(breakpoint(HEADER_GIVES_WAY.folders))
  expect(breakpoint(HEADER_GIVES_WAY.folders)).toBeGreaterThan(breakpoint(HEADER_GIVES_WAY.reset))
  // The name takes half the row only while the folders show beside it.
  expect(breakpoint(HEADER_GIVES_WAY.wideName)).toBe(breakpoint(HEADER_GIVES_WAY.folders) + 1)
  const chip = [...header.querySelectorAll('button')].find((b) => b.textContent === 'Allow all')!
  expect(classes(chip)).not.toContain('hidden')
  expect(classes(header.querySelector('[data-usage-meter]')!)).not.toContain('hidden')
})

test("the folders button's +N count stays inside it as it narrows, with room for its focus ring", () => {
  const header = renderHeader()
  const folders = header.querySelector('[data-header-folders]')!
  expect(folders.textContent).toContain('+1')
  expect(classes(folders)).toContain('overflow-hidden')
  expect(classes(folders)).toContain('min-w-0')
  // 4 px of padding inside the clip (taken back by a negative margin) holds the 2 px ring drawn 2 px out.
  expect(classes(folders)).toMatch(/(^|\s)p-4(\s|$)/)
  expect(classes(folders)).toMatch(/(^|\s)-m-4(\s|$)/)
})

test("a sidebar tab's body is padded on the right, so the switches at its rows' ends never touch the edge", () => {
  const view: ExtensionView = {
    type: 'list',
    label: 'MCP servers',
    items: [{ key: 'trello', label: 'Trello', excerpt: { text: 'Off' }, button: { label: 'Trello', switch: true, pressed: false, action: { name: 'on', value: 'trello' } } }],
  }
  render(
    <RightSidebar
      chatId="space"
      items={[]}
      chats={[space]}
      workFolder={{ defaultPath: '/w', canSandbox: true }}
      readOnly={false}
      connected={false}
      send={() => {}}
      extensionUi={{ chatId: 'space', panels: [{ extension: 'mcp', id: 'servers', title: 'MCP servers' }], commands: [] }}
      extensions={[]}
      panelViews={{ [panelKey('space', 'mcp', 'servers')]: { view } }}
    />,
  )
  const body = host.querySelector('[role="tabpanel"]')!
  expect(body.querySelector('[role="switch"]')).not.toBeNull()
  // A scrollbar gutter is no padding: overlay scrollbars (macOS) take no room.
  expect(classes(body)).toMatch(/(^|\s)pr-12(\s|$)/)
  // The heading has no right padding of its own, so its actions line up with the rows' switches.
  for (const heading of body.querySelectorAll('h2, [data-panel-heading]')) expect(classes(heading)).not.toMatch(/(^|\s)pr-\d+/)
})

test("a row's switch or buttons are centred on the name's first line, at any text size and however the name wraps", () => {
  const view: ExtensionView = {
    type: 'list',
    label: 'MCP servers',
    items: [
      {
        key: 'roblox',
        label: 'Roblox Studio Companion With A Very Long Server Name',
        excerpt: { text: 'Off' },
        action: { name: 'open', value: 'roblox' },
        button: { label: 'Roblox Studio', switch: true, pressed: false, action: { name: 'on', value: 'roblox' } },
      },
    ],
  }
  render(<ExtensionViewer view={view} act={() => {}} />)
  const actions = host.querySelector('[data-row-actions]')!
  expect(actions.querySelector('[role="switch"]')).not.toBeNull()
  // One line of the row's text plus the row's 4 px padding above and below, with the switch centred in it.
  expect(classes(actions)).toContain('min-h-[calc(1lh+8px)]')
  expect(classes(actions)).toContain('items-center')
  // No fixed nudge, which only matched one text size.
  expect(classes(actions)).not.toMatch(/(^|\s|:)pt-\d+/)
})
