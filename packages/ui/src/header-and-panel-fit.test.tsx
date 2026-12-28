// @vitest-environment jsdom
// Things that overlapped in a narrow chat column (the maintainer's screenshot, 2026-12-06): the folders button's "+1"
// drawn over the Allow all chip, the space name squeezed to "cs34…" while the chips kept their width, the right
// sidebar's toggle pushed out of the header over the sidebar's first row, and the MCP tab's switches cut off at the
// panel's right edge, sitting above their server's name. jsdom lays nothing out, so these check the classes that keep
// it from happening; scripts/check-squeeze.mjs and real screenshots check the layout itself.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import { ExtensionViewer as LateExtensionViewer } from './extension-viewer.tsx'
import type { ExtensionView } from '@kothar/extension-api'
import type { EngineAccounts } from '@kothar/core/shared'
import { ChatHeader } from './chat/header.tsx'
import { HEADER_GIVES_WAY } from './chat/header-gives-way.ts'
import { ExtensionViewer } from './extension-view.tsx'
import { OVERLAY_STRIP_PX, overlayWidth, RightSidebar } from './right-sidebar.tsx'
import { PanelToggle, SidePanel } from './controls.tsx'
import { panelKey, type ChatView } from './state.ts'
import { usageFor } from './usage.tsx'

// Extension panels load late (extension-viewer.tsx); these tests draw them with their code already in.
beforeAll(async () => void (await LateExtensionViewer.late.start()))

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
  name: 'shop inventory planning',
  folders: ['/code/store', '/code/notes'],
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
      folder="~/code/store"
      workFolder={{ defaultPath: '/w', canSandbox: true }}
      accounts={accounts}
      engineOff={false}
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

test('the header narrows by its own width, never past its edge, the name coming before everything beside it', () => {
  const header = renderHeader()
  // A container: what gives way follows the chat column, which is narrow in a wide window with both sidebars open.
  expect(classes(header)).toContain('@container/header')
  expect(classes(header)).toContain('overflow-hidden')
  // Nothing in it steps by the window's width.
  for (const el of [header, ...header.querySelectorAll('*')]) expect(classes(el)).not.toMatch(/(^|\s)(max|min)-\[\d+px\]:/)
  const name = header.querySelector('[data-chat-name]')!
  expect(name.textContent).toBe(space.name)
  // It never shrinks for the folders beside it: they give way first.
  expect(classes(name)).toMatch(/(^|\s)shrink-0(\s|$)/)
})

// At 700 px a long name was cut to "…" at half the row while the folders button kept its words: the name comes first,
// up to the row less the folder icon at any width, then wraps between words onto a second line, never mid-word.
test('a long name takes the row before the folders button\'s words, then wraps between words, never cut at half the row', () => {
  const header = renderHeader()
  const name = header.querySelector('[data-chat-name]')!
  const cls = classes(name).split(/\s+/)
  // No cap at half the row, nor one that holds only while the folders' words show.
  expect(classes(name)).not.toMatch(/50%|16ch/)
  expect(cls.filter((c) => c.includes('max-w-') && c.includes('/header:'))).toEqual([])
  expect(cls).toContain('max-w-[calc(100%-42px)]')
  // And only that cap: a second one (max-w-full) can win in the stylesheet and let the name push the folder icon out
  // over the chips beside it.
  expect(cls.filter((c) => c.startsWith('max-w-'))).toEqual(['max-w-[calc(100%-42px)]'])
  // Wraps rather than cutting to one line, between words (inside one only when it's longer than the whole row), and is
  // cut with "…" only after two lines.
  expect(cls).not.toContain('truncate')
  expect(cls).toEqual(expect.arrayContaining(['line-clamp-2', 'whitespace-normal', 'wrap-break-word']))
  expect(cls.join(' ')).not.toMatch(/break-all|anywhere/)
  expect(cls).not.toContain('break-words')
})

test("a short name's folders button sits right after it, with no width held for 16 characters", () => {
  const header = renderHeader()
  const name = header.querySelector('[data-chat-name]')!
  // A min-width would hold 16 characters of empty room after a short name like "shop site" (Bill's screenshot).
  expect(classes(name)).not.toMatch(/(^|\s|:)min-w-/)
  expect(name.nextElementSibling).toBe(header.querySelector('[data-header-folders]'))
})

test('the cost goes first, then the folders button and the percent, then the reset time; the ring and Allow all stay', () => {
  const header = renderHeader()
  const cost = header.querySelector('[aria-label^="Usage:"]')!
  const folders = header.querySelector('[data-header-folders]')!
  const reset = [...header.querySelectorAll('[data-usage-meter] span')].find((s) => s.textContent?.startsWith('Resets'))!
  expect(classes(cost)).toContain(HEADER_GIVES_WAY.cost)
  expect(classes(folders)).toContain(HEADER_GIVES_WAY.folders)
  expect(classes(reset)).toContain(HEADER_GIVES_WAY.reset)
  expect(breakpoint(HEADER_GIVES_WAY.cost)).toBeGreaterThan(breakpoint(HEADER_GIVES_WAY.folders))
  expect(breakpoint(HEADER_GIVES_WAY.folders)).toBeGreaterThan(breakpoint(HEADER_GIVES_WAY.reset))
  // The session's percent beside the ring gives way before the reset time and the ring (UI-15).
  const percent = header.querySelector('[data-usage-meter] [data-usage-percent]')!
  expect(percent.textContent).toBe('95%')
  expect(classes(percent)).toContain(HEADER_GIVES_WAY.percent)
  expect(breakpoint(HEADER_GIVES_WAY.percent)).toBeGreaterThan(breakpoint(HEADER_GIVES_WAY.reset))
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

test("below the folders' breakpoint the folder button keeps its icon, so a space's folders stay a click away", () => {
  const header = renderHeader()
  const folders = header.querySelector('[data-header-folders]')!
  // It never leaves the header (the sweep at 360 and 640 px found no way to see or change a space's folders).
  expect(classes(folders)).not.toMatch(/(^|\s)@max-\[\d+px\]\/header:hidden(\s|$)/)
  expect(classes(folders)).toContain(HEADER_GIVES_WAY.folders)
  const button = folders.querySelector('[data-space-folders-button]')!
  const words = button.querySelector('[data-folder-words]')
  const [label, count] = [...words!.children]
  // The words squeeze to nothing (still cut off, so the tooltip names the folder); the +N count goes.
  expect(classes(words!)).toContain(HEADER_GIVES_WAY.folderWords)
  expect(classes(label!)).toContain('truncate')
  expect(classes(count!)).toContain(HEADER_GIVES_WAY.folderCount)
  for (const cls of [HEADER_GIVES_WAY.folderWords, HEADER_GIVES_WAY.folderCount]) expect(breakpoint(cls)).toBe(breakpoint(HEADER_GIVES_WAY.folders))
  // The name leaves the icon its room at every width, rather than pushing it out of the header.
  expect(classes(header.querySelector('[data-chat-name]')!)).toContain(HEADER_GIVES_WAY.name)
})

test("an overlaid sidebar covers the header's panel toggles instead of showing them through", () => {
  render(
    <>
      <PanelToggle side="left" label="Left sidebar" noun="sidebar" open={false} toggle={() => {}} />
      <SidePanel side="left" overlay>
        <aside />
      </SidePanel>
    </>,
  )
  const z = (el: Element) => Number(/(^|\s)z-(\d+)(\s|$)/.exec(classes(el))?.[2])
  const toggle = host.querySelector('button[aria-label="Left sidebar"]')!
  const sheet = host.querySelector('[data-sheet]')!
  expect(z(sheet)).toBeGreaterThan(z(toggle))
})

test('an overlaid right sidebar fills a window too narrow to leave a useful strip of chat, and keeps its width otherwise', () => {
  render(
    <RightSidebar
      chatId="space"
      items={[]}
      chats={[space]}
      workFolder={{ defaultPath: '/w', canSandbox: true }}
      readOnly={false}
      connected={false}
      send={() => {}}
      hide={() => {}}
      extensions={[]}
    />,
  )
  const aside = host.querySelector<HTMLElement>('aside[aria-label="Right sidebar"]')!
  // Set (the browser accepted it), from the window's width; jsdom reorders the calc, so only its parts are checked.
  expect(aside.style.width).toMatch(/^min\(100vw, max\(320px, /)
  // jsdom can't work the CSS out, so this does: below the panel plus the strip, the whole window; above, the panel.
  const solve = (px: number, windowPx: number) => {
    const room = windowPx
    return Math.min(room, Math.max(px, Math.min(room, (px + OVERLAY_STRIP_PX - room) * 1000)))
  }
  // A 360 px phone: the whole window, never past its edge.
  expect(solve(320, 360)).toBe(360)
  expect(solve(320, 320 + OVERLAY_STRIP_PX - 1)).toBe(320 + OVERLAY_STRIP_PX - 1)
  expect(solve(320, 640)).toBe(320)
  expect(overlayWidth(320)).toBe(
    `min(100vw, max(320px, min(100vw, calc((${320 + OVERLAY_STRIP_PX}px - 100vw) * 1000))))`,
  )
})

test('the sidebar toggles tell screen readers whether their sidebar is open', () => {
  const header = renderHeader()
  for (const name of ['Left sidebar', 'Right sidebar']) {
    const toggle = header.querySelector(`button[aria-label="${name}"]`)!
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    // Not also a pressed toggle, which a screen reader would read out as well.
    expect(toggle.hasAttribute('aria-pressed')).toBe(false)
  }
})

// At text size 18 and up two lines are taller than the header's fixed 44 px, which cut them top and bottom.
test('a long name takes two lines only while both fit the header, and one from text size 18 up', () => {
  const name = renderHeader().querySelector('[data-chat-name]')!
  expect(classes(name)).toMatch(/(^|\s)header-name-lines(\s|$)/)
  const css = readFileSync(join(import.meta.dirname, 'styles.css'), 'utf8')
  const lines = /@utility header-name-lines \{\s*-webkit-line-clamp: clamp\(1, calc\(([\d.]+) \+ \(([\d.]+) \/ 13 - var\(--text-scale\)\) \* (\d+)\), 2\);/.exec(css)
  const [base, limit, steep] = lines!.slice(1).map(Number)
  const at = (size: number) => Math.min(2, Math.max(1, base! + (limit! / 13 - size / 13) * steep!))
  expect([12, 13, 14, 15, 16, 17].map(at)).toEqual([2, 2, 2, 2, 2, 2])
  expect([18, 19, 20].map(at)).toEqual([1, 1, 1])
})

test("the folder icon keeps its size however little room the name leaves it, and +1 is whole or not there", () => {
  const button = renderHeader().querySelector('[data-space-folders-button]')!
  expect(classes(button.querySelector('svg')!)).toMatch(/(^|\s)shrink-0(\s|$)/)
  // The count drops onto a second line that doesn't show, rather than being cut.
  const words = button.querySelector('[data-folder-words]')!
  expect(classes(words)).toMatch(/(^|\s)flex-wrap(\s|$)/)
  expect(classes(words)).toMatch(/(^|\s)h-\[1lh\](\s|$)/)
  expect(classes(words)).toMatch(/(^|\s)overflow-hidden(\s|$)/)
  expect(classes(words.lastElementChild!)).toMatch(/(^|\s)shrink-0(\s|$)/)
})
