// @vitest-environment jsdom
// The window as main.tsx draws it, with the core's messages fed in: a streaming reply redraws the open chat, not the
// rest of the window. The banners, toasts, sidebar, popups and dialogs around it draw only when their own data changes.
import { act, createElement, type ComponentProps } from 'react'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { ChatEntry, CoreMessage } from '@kothar/core/shared'
import type { Action } from './state.ts'

const drawn = vi.hoisted(() => ({ toasts: 0, banners: 0, chat: 0, draft: '', status: '' }))
const core = vi.hoisted(() => ({ receive: undefined as undefined | ((action: Action) => void) }))

// The core's socket: the window's handler is kept, so the test hands it messages the way the socket does.
vi.mock('./connection.ts', async (original) => ({
  ...(await original<typeof import('./connection.ts')>()),
  useCore: (receive: (action: Action) => void) => {
    core.receive = receive
    return () => {}
  },
}))
// The open chat, counted, showing what it was given.
vi.mock('./chat.tsx', () => ({
  Chat: ({ chat }: { chat: { draft: string; status: string } }) => {
    drawn.chat++
    drawn.draft = chat.draft
    drawn.status = chat.status
    return createElement('div', { 'data-test-chat': true }, chat.draft)
  },
}))
// Two parts of the window that draw whenever it does: the toasts and the banners over the chat.
vi.mock('./controls.tsx', async (original) => {
  const actual = await original<typeof import('./controls.tsx')>()
  return {
    ...actual,
    Toasts: (props: ComponentProps<typeof actual.Toasts>) => {
      drawn.toasts++
      return createElement(actual.Toasts, props)
    },
  }
})
vi.mock('./banners.tsx', async (original) => {
  const actual = await original<typeof import('./banners.tsx')>()
  return {
    ...actual,
    TopBanners: (props: ComponentProps<typeof actual.TopBanners>) => {
      drawn.banners++
      return createElement(actual.TopBanners, props)
    },
  }
})
// The intro and setup cover the window at launch; this test is about the workspace under them.
vi.mock('./setup-views.tsx', async (original) => ({ ...(await original<typeof import('./setup-views.tsx')>()), SetupScreen: () => null }))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const at = '2026-01-01T00:00:00.000Z'
const info = (id: string, name: string) => ({ id, name, folders: [], files: [], engine: 'fake', archived: false, createdAt: at })

function receive(message: CoreMessage | Action) {
  act(() => core.receive!(message as Action))
}
const entry = (e: ChatEntry) => receive({ type: 'chat.entry', chatId: 's1', entry: e } as CoreMessage)

// Importing the whole window takes most of this file's time; on a busy test server it can pass the 30 s backstop.
beforeAll(async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  Element.prototype.scrollIntoView = vi.fn()
  localStorage.setItem('kothar.selectedChat', 's1')
  sessionStorage.setItem('kothar.inChat', 'true')
  document.body.appendChild(document.createElement('div')).id = 'root'
  await act(async () => {
    await import('./main.tsx')
  })
  receive({ type: 'connection', connected: true })
  receive({
    type: 'snapshot',
    chats: [
      { ...info('s1', 'Kothar'), status: 'running', entries: [{ at, type: 'user.message', text: 'go' }], from: 0, draft: '', queue: [] },
      { ...info('s2', 'Website'), status: 'idle', entries: [], from: 0, draft: '', queue: [] },
    ],
    engines: [],
    accounts: [],
    extensions: [],
    modelLists: { chat: [], workers: [] },
    groups: [],
    memory: {},
    workers: {},
    corePrompts: [],
    workFolder: { path: '/tmp/work', defaultPath: '/tmp/work', canSandbox: true },
    themes: [],
    installed: [],
    communityExtensions: false,
    marketplace: false,
    restart: { changes: [], canRestart: true },
  } as unknown as CoreMessage)
}, 120_000)

afterAll(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

test("a reply's thinking, words and tools redraw the open chat each time, and the window around it not once", () => {
  expect(core.receive).toBeDefined()
  expect(drawn.chat).toBeGreaterThan(0)
  const before = { ...drawn }
  const words = ['Here ', 'it ', 'is', ', ', 'all ', 'of ', 'it.']
  for (const text of ['Let ', 'me ', 'think ']) receive({ type: 'chat.thinking', chatId: 's1', text } as CoreMessage)
  for (const text of words) receive({ type: 'chat.delta', chatId: 's1', text } as CoreMessage)
  expect(drawn.draft).toBe(words.join(''))
  entry({ at, type: 'tool.started', toolId: 't1', name: 'Bash', kind: 'shell', summary: 'ls', input: {} } as ChatEntry)
  entry({ at, type: 'tool.completed', toolId: 't1', output: 'ok', isError: false } as ChatEntry)
  entry({ at, type: 'text.completed', text: words.join('') } as ChatEntry)
  // Each of the 13 messages drew the chat, with what it brought.
  expect(drawn.chat - before.chat).toBe(13)
  expect(drawn.draft).toBe('')
  expect(drawn.toasts - before.toasts).toBe(0)
  expect(drawn.banners - before.banners).toBe(0)
})

test('what the window around the chat shows still updates at once: a status, a toast, another chat', () => {
  const before = { ...drawn }
  receive({ type: 'chat.status', chatId: 's1', status: 'idle' } as CoreMessage)
  expect(drawn.status).toBe('idle')
  expect(drawn.banners - before.banners).toBe(1)
  receive({ type: 'error', message: 'Something broke' } as CoreMessage)
  expect(document.body.textContent).toContain('Something broke')
  expect(drawn.toasts - before.toasts).toBe(2)
  // Another chat finishing a turn shows as unread in the sidebar.
  receive({ type: 'chat.updated', chat: { ...info('s2', 'Website'), doneAt: '2026-02-01T00:00:00.000Z' } } as CoreMessage)
  expect(document.querySelector('button[data-chat-id="s2"] [data-unread]')).not.toBeNull()
})
