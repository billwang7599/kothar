// @vitest-environment jsdom
// In a window too narrow to dock the sidebar, it opens over the chat. A jump to a message, such as a bookmark's row (the
// Bookmarks extension runs host.openChat, which reaches the window as extension.chat.open and revealLater), closes it,
// so the message it lands on isn't left under the sidebar.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { ExtensionViewer as LateExtensionViewer } from './extension-viewer.tsx'
import { RightSidebar } from './right-sidebar.tsx'
import { revealLater, takeReveal } from './search.tsx'
import { panelKey, type ChatView, type State } from './state.ts'

// Extension panels load late (extension-viewer.tsx); these tests draw them with their code already in.
beforeAll(async () => void (await LateExtensionViewer.late.start()))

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
const extensionUi: State['extensionUi'] = {
  chatId: 'space',
  panels: [{ extension: 'bookmarks', id: 'bookmarks', title: 'Bookmarks', icon: 'bookmark' }],
  commands: [],
}
const panelViews: State['panelViews'] = {
  [panelKey('space', 'bookmarks', 'bookmarks')]: {
    view: { type: 'stack', children: [{ type: 'message', entry: 3, author: 'Agent', at: '2026-03-01T10:00:00.000Z', text: 'Keep the pager on' }] },
  },
}

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  localStorage.clear()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  takeReveal('space')
  localStorage.clear()
})

function render(hide?: () => void) {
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
              extensions={[{ id: 'bookmarks', name: 'Bookmarks', description: '', enabled: true, settings: [], values: {} }]}
              panelViews={panelViews}
              {...(hide && { hide })}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

test("over the chat, a bookmark's jump (one the core asks for) closes the sidebar, once", () => {
  const hide = vi.fn()
  render(hide)
  act(() => revealLater({ chatId: 'space', entry: 3 }))
  expect(hide).toHaveBeenCalledTimes(1)
  // The right sidebar's hide toggles it: a second jump while it closes mustn't open it again.
  act(() => revealLater({ chatId: 'space', entry: 4 }))
  expect(hide).toHaveBeenCalledTimes(1)
})

test("over the chat, a quote in the panel jumps and closes the sidebar once, not twice (which would reopen it)", () => {
  const hide = vi.fn()
  render(hide)
  const quote = host.querySelector<HTMLButtonElement>('button[aria-label^="Show Agent\'s message"]')
  act(() => quote!.click())
  expect(takeReveal('space')).toMatchObject({ entry: 3 })
  expect(hide).toHaveBeenCalledTimes(1)
})

test('docked beside the chat (no hide), a jump leaves the sidebar open', () => {
  render()
  act(() => revealLater({ chatId: 'space', entry: 3 }))
  expect(host.querySelector('[aria-label="Right sidebar"]')).not.toBeNull()
})
