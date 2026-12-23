// @vitest-environment jsdom
// An extension's header button (ExtensionPanel placement 'header'): one icon-only button in the chat header, named
// for screen readers and on hover; clicking it asks for the panel's view and draws it in a popover under it; its rows'
// actions go to the extension; a jump to a message closes it. It's no tab, launcher or command.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import { ExtensionViewer as LateExtensionViewer } from '../extension-viewer.tsx'
import type { ExtensionView } from '@kothar/extension-api'
import type { ClientMessage, PanelTab } from '@kothar/core/shared'
import { panelKey, type ChatView, type State } from '../state.ts'
import { panelIcon } from '../icon-visibility.ts'
import { sideItems } from '../panel-sides.ts'
import { revealLater, takeReveal } from '../search.tsx'
import { ChatHeader } from './header.tsx'

// Extension panels load late (extension-viewer.tsx); these tests draw them with their code already in.
beforeAll(async () => void (await LateExtensionViewer.late.start()))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

const chat: ChatView = {
  id: 'space',
  name: 'Payments',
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
const panel: PanelTab = { extension: 'bookmarks', id: 'list', title: 'Bookmarks', icon: 'bookmark', placement: 'header' }
const view: ExtensionView = {
  type: 'list',
  label: 'Bookmarks',
  items: [{ key: 'b1', label: 'Ship the fix', action: { name: 'go', value: 3 } }],
}

function header(panelViews: State['panelViews'] = {}, connected = true) {
  const sent: ClientMessage[] = []
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }} reducedMotion="always">
          <Tooltip.Provider delayDuration={0}>
            <ChatHeader
              chat={chat}
              line={[chat]}
              workFolder={{ defaultPath: '/w', canSandbox: true }}
              engineOff={false}
              send={(m) => sent.push(m)}
              openSettings={() => {}}
              sidebarOpen
              toggleSidebar={() => {}}
              contextOpen={false}
              toggleContext={() => {}}
              headerPanels={[panel]}
              panelViews={panelViews}
              connected={connected}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  return sent
}

const button = () => document.querySelector<HTMLButtonElement>('[data-header-panel="bookmarks:list"]')
const popover = () => document.querySelector<HTMLElement>('[data-header-popover="bookmarks:list"]')

test('a header panel is one icon-only button in the header, named Bookmarks, before the right sidebar toggle', () => {
  header()
  const b = button()!
  expect(b.closest('header')).not.toBeNull()
  expect(b.getAttribute('aria-label')).toBe('Bookmarks')
  expect(b.textContent).toBe('')
  expect(b.querySelector('svg')).not.toBeNull()
  const toggle = b.closest('header')!.querySelector('button[aria-label="Right sidebar"]')!
  expect(b.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(popover()).toBeNull()
})

test('clicking it asks for the view, then draws it in a popover; its rows act through the extension', () => {
  const sent = header({ [panelKey('space', 'bookmarks', 'list')]: { view } })
  act(() => button()!.click())
  expect(sent).toContainEqual({ type: 'extension.panel.get', chatId: 'space', extension: 'bookmarks', panel: 'list', place: 'header' })
  expect(popover()!.textContent).toContain('Ship the fix')
  const row = [...popover()!.querySelectorAll<HTMLElement>('button, [role="option"], [role="button"]')].find((b) => b.textContent?.includes('Ship the fix'))!
  act(() => row.click())
  expect(sent.at(-1)).toEqual({ type: 'extension.panel.action', chatId: 'space', extension: 'bookmarks', panel: 'list', action: { name: 'go', value: 3 } })
})

test('a jump to a message while it is open closes it, and Kothar hears it closed', () => {
  const sent = header({ [panelKey('space', 'bookmarks', 'list')]: { view } })
  act(() => button()!.click())
  expect(popover()).not.toBeNull()
  act(() => revealLater({ chatId: 'space', entry: 3 }))
  expect(popover()).toBeNull()
  expect(sent.filter((m) => m.type.startsWith('extension.panel'))).toEqual([
    { type: 'extension.panel.get', chatId: 'space', extension: 'bookmarks', panel: 'list', place: 'header' },
    { type: 'extension.panel.close', chatId: 'space', extension: 'bookmarks', panel: 'list', place: 'header' },
  ])
  expect(takeReveal('space')).toEqual({ chatId: 'space', entry: 3 })
  // Closed, a later jump doesn't open or touch it.
  act(() => revealLater({ chatId: 'space', entry: 5 }))
  expect(popover()).toBeNull()
  takeReveal('space')
})

test("offline, it opens without asking for the view, and shows it's loading", () => {
  const sent = header({}, false)
  act(() => button()!.click())
  expect(sent).toEqual([])
  expect(popover()).not.toBeNull()
})

test('a header panel has no tab, sidebar icon or launcher', () => {
  expect(panelIcon(panel)).toBeUndefined()
  expect(sideItems([panel], true).map((i) => i.id)).toEqual([])
})
