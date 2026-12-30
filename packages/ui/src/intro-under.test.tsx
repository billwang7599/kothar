// @vitest-environment jsdom
// The window as main.tsx draws it, opening under the startup intro: the workspace is made ready while the dots fly, but
// not laid out until the K stands still.
import { act, createElement } from 'react'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { CoreMessage } from '@kothar/core/shared'
import { holdIdle } from './idle-gate.ts'
import { introNews, introRests } from './intro-news.ts'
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
// The open chat, as a box to look for.
vi.mock('./chat.tsx', () => ({ Chat: () => createElement('div', { 'data-test-chat': true }) }))
// The intro and setup cover the window at launch; this test is about the workspace under them.
vi.mock('./setup-views.tsx', async (original) => ({ ...(await original<typeof import('./setup-views.tsx')>()), SetupScreen: () => null }))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const at = '2026-01-01T00:00:00.000Z'
const info = (id: string, name: string) => ({ id, name, folders: [], files: [], engine: 'fake', archived: false, createdAt: at })

const { push } = introNews<Action>((message) => core.receive!(message))
const receive = (message: CoreMessage | Action) => act(() => push(message as Action))
let release: () => void

// Importing the whole window takes most of this file's time; on a busy test server it can pass the 30 s backstop.
beforeAll(async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  Element.prototype.scrollIntoView = vi.fn()
  localStorage.setItem('kothar.selectedChat', 's1')
  document.body.appendChild(document.createElement('div')).id = 'root'
  await act(async () => {
    await import('./main.tsx')
  })
  release = holdIdle()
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
  act(release)
  vi.unstubAllGlobals()
  localStorage.clear()
})

const inbox = () => document.querySelector<HTMLElement>('[data-inbox-view]')
const chat = () => document.querySelector<HTMLElement>('[data-test-chat]')
/** Whether it, or anything round it, is kept out of the page's layout. */
const laidOut = (node: HTMLElement | null) => {
  for (let at = node; at; at = at.parentElement) if (at.style.display === 'none') return false
  return !!node
}

test('while the dots fly the Inbox and the sidebar are in the page but not laid out; once the intro rests they are', () => {
  const sidebar = () => document.querySelector<HTMLElement>('aside')
  expect(inbox()).not.toBeNull()
  expect(sidebar()?.textContent).toContain('Website')
  expect(laidOut(inbox())).toBe(false)
  expect(laidOut(sidebar())).toBe(false)
  receive({ type: 'chat.updated', chat: { ...info('s2', 'Renamed') } } as unknown as CoreMessage)
  expect(sidebar()?.textContent).not.toContain('Renamed')
  act(introRests)
  expect(laidOut(inbox())).toBe(true)
  // The chat it covers is kept ready behind it.
  expect(chat()).not.toBeNull()
  expect(laidOut(chat())).toBe(false)
  expect(laidOut(sidebar())).toBe(true)
  expect(sidebar()?.textContent).toContain('Renamed')
})
