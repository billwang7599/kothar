// @vitest-environment jsdom
// The window as main.tsx draws it: an open chat it can't draw at all shows a notice in the chat's place, and the sidebar
// stays usable to open another chat, which draws as usual. Kothar reopens the last chat at launch, so without this one
// such chat kept the whole window blank on every start.
import { act, createElement } from 'react'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { CoreMessage } from '@kothar/core/shared'
import type { Action } from './state.ts'

const core = vi.hoisted(() => ({ receive: undefined as undefined | ((action: Action) => void) }))

// The core's socket: the window's handler is kept, so the test hands it messages the way the socket does.
vi.mock('./connection.ts', async (original) => ({
  ...(await original<typeof import('./connection.ts')>()),
  useCore: (receive: (action: Action) => void) => {
    core.receive = receive
    return () => {}
  },
}))
// The open chat: one that throws as it draws (s1), the way a chat view meets something it can't draw.
vi.mock('./chat.tsx', () => ({
  Chat: ({ chat }: { chat: { id: string; name: string } }) => {
    if (chat.id === 's1') throw new Error('the chat view met something it could not draw')
    return createElement('div', { 'data-test-chat': true }, `chat ${chat.name}`)
  },
}))
// The intro and setup cover the window at launch; this test is about the workspace under them.
vi.mock('./setup-views.tsx', async (original) => ({ ...(await original<typeof import('./setup-views.tsx')>()), SetupScreen: () => null }))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const at = '2026-01-01T00:00:00.000Z'
const info = (id: string, name: string) => ({ id, name, folders: [], files: [], engine: 'fake', archived: false, createdAt: at })
const receive = (message: CoreMessage | Action) => act(() => core.receive!(message as Action))

beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  Element.prototype.scrollIntoView = vi.fn()
  localStorage.setItem('kothar.selectedChat', 's1')
  document.body.appendChild(document.createElement('div')).id = 'root'
  await act(async () => {
    await import('./main.tsx')
  })
  receive({ type: 'connection', connected: true })
  receive({
    type: 'snapshot',
    chats: [
      { ...info('s1', 'Kothar'), status: 'idle', entries: [{ at, type: 'user.message', text: 'go' }], from: 0, draft: '', queue: [] },
      { ...info('s2', 'Website'), status: 'idle', entries: [{ at, type: 'user.message', text: 'hello website' }], from: 0, draft: '', queue: [] },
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
  vi.restoreAllMocks()
  localStorage.clear()
})

test("a chat the window can't draw shows a notice in its place, and the sidebar still opens another chat", () => {
  const root = document.getElementById('root')!
  expect(root.textContent).toContain("This chat couldn't be shown.")
  const other = root.querySelector<HTMLButtonElement>('button[data-chat-id="s2"]')
  expect(other).not.toBeNull()
  act(() => other!.click())
  expect(root.textContent).not.toContain("This chat couldn't be shown.")
  expect(root.querySelector('[data-test-chat]')?.textContent).toBe('chat Website')
  // Back to the broken one: it's tried afresh, and says so again.
  act(() => root.querySelector<HTMLButtonElement>('button[data-chat-id="s1"]')!.click())
  expect(root.textContent).toContain("This chat couldn't be shown.")
  expect(root.querySelector('button[data-chat-id="s2"]')).not.toBeNull()
})
