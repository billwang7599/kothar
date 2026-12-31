// @vitest-environment jsdom
// The Inbox in the whole window: it takes the open chat's place, and while it does, that chat isn't being looked at.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, CoreMessage } from '@kothar/core/shared'
import type { Action, ChatView } from './state.ts'
import type { ShortcutHandlers } from './shortcuts.ts'

const core = vi.hoisted(() => ({
  receive: undefined as undefined | ((action: Action) => void),
  sent: [] as ClientMessage[],
  roots: [] as { unmount(): void }[],
  chatKeys: [] as string[],
  asked: 0,
}))

vi.mock('react-dom/client', async (original) => {
  const real = await original<typeof import('react-dom/client')>()
  return { ...real, createRoot: (...args: Parameters<typeof createRoot>) => {
    const root = real.createRoot(...args)
    core.roots.push(root)
    return root
  } }
})
// The core's socket: the test hands the window messages, and reads what it sends.
vi.mock('./connection.ts', async (original) => {
  const send = (m: ClientMessage) => void core.sent.push(m)
  return {
    ...(await original<typeof import('./connection.ts')>()),
    useCore: (receive: (action: Action) => void) => {
      core.receive = receive
      return send
    },
  }
})
// A chat in small, with one key of its own and a message box, as the real one has.
vi.mock('./chat.tsx', async () => {
  const { useShortcuts } = await import('./shortcuts.ts')
  function Chat({ chat }: { chat: ChatView }) {
    useShortcuts({ findInChat: () => core.chatKeys.push(chat.id) } as ShortcutHandlers)
    return createElement('div', { 'data-chat-pane': '', 'data-chat': chat.id }, createElement('div', { 'data-composer': '' }, createElement('textarea', { 'aria-label': 'Message' })))
  }
  return { Chat }
})
vi.mock('./setup-views.tsx', async (original) => ({ ...(await original<typeof import('./setup-views.tsx')>()), SetupScreen: () => null }))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const chat = (id: string, change = {}) => ({
  id, name: id, folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle', entries: [], from: 0, draft: '', queue: [], ...change,
})
const receive = async (message: unknown) => {
  act(() => core.receive!(message as Action))
  await act(() => vi.dynamicImportSettled())
}

/** Kothar's window starting afresh: its code and React state, over what's saved. */
async function load() {
  act(() => core.roots.splice(0).forEach((root) => root.unmount()))
  document.body.innerHTML = '<div id="root"></div>'
  vi.resetModules()
  await act(async () => void (await import('./main.tsx')))
  act(() => core.receive!({ type: 'connection', connected: true }))
  await receive({
    type: 'snapshot', chats: [chat('shop'), chat('blog')], engines: [], accounts: [], extensions: [], modelLists: { chat: [], workers: [] },
    groups: [], memory: {}, workers: {}, corePrompts: [], workFolder: { path: '/tmp/work', defaultPath: '/tmp/work', canSandbox: true },
    themes: [], installed: [], communityExtensions: false, marketplace: false, restart: { changes: [], canRestart: true }, damaged: [],
  } satisfies Partial<Record<keyof Extract<CoreMessage, { type: 'snapshot' }> | string, unknown>>)
  core.sent.length = 0
}
const finish = (id: string, minute: number) =>
  receive({ type: 'chat.updated', chat: { ...chat(id), doneAt: `2026-01-02T00:0${minute}:00.000Z`, lastTurn: { asked: `Do ${id}`, answer: `${id} is done.` } } })

const inbox = () => document.querySelector<HTMLElement>('[data-inbox-view]')
const inboxRow = () => document.querySelector<HTMLElement>('[data-nav-row="inbox"]')!
const spaceRow = (id: string) => document.querySelector<HTMLElement>(`button[data-chat-id="${id}"]`)!
// The space rows shown as the open one.
const chosen = () => [...document.querySelectorAll('button[data-chat-id]')].filter((r) => r.closest('.bg-elevated')).map((r) => r.getAttribute('data-chat-id'))
const pane = () => document.querySelector<HTMLElement>('[data-chat-pane]')!
const chatShown = () => getComputedStyle(pane()).display !== 'none'
const replies = () => [...document.querySelectorAll('[data-inbox-of]')].map((r) => r.getAttribute('data-inbox-of'))
const reads = () => core.sent.filter((m) => m.type === 'chat.read').map((m) => m.chatId)
const press = (key: string, code: string, more: KeyboardEventInit = {}) =>
  act(async () => void (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key, code, ctrlKey: true, bubbles: true, cancelable: true, ...more })))
const toggle = () => press('E', 'KeyE', { shiftKey: true })
const open = async () => {
  await act(async () => inboxRow().click())
  await act(() => vi.dynamicImportSettled())
}
const notes: { title: string; body?: string }[] = []

beforeAll(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('min-width'), addEventListener() {}, removeEventListener() {} }))
  Element.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal('Notification', class {
    static permission = 'granted'
    close() {}
    constructor(title: string, { body }: NotificationOptions) {
      notes.push({ title, body })
    }
  })
})
beforeEach(async () => {
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('kothar.selectedChat', 'shop')
  sessionStorage.setItem('kothar.inChat', 'true')
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  await load()
  core.chatKeys.length = 0
  notes.length = 0
}, 120_000)
afterEach(() => vi.restoreAllMocks())

test('the Inbox takes the chat’s place, marked as the current row while no space is', async () => {
  expect(inbox()).toBeNull()
  expect(chatShown()).toBe(true)
  expect(chosen()).toEqual(['shop'])
  await open()
  expect(inbox()!.querySelector('h2')!.textContent).toBe('Home')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(chatShown()).toBe(false)
  expect(inboxRow().getAttribute('aria-current')).toBe('page')
  expect(chosen()).toEqual([])
})

test('a reply that finishes in the chat behind it is unread, listed and never marked read', async () => {
  // In view, a finished turn is seen as it comes, and tells nobody.
  await finish('shop', 1)
  expect(reads()).toEqual(['shop'])
  await open()
  core.sent.length = 0
  await finish('shop', 2)
  expect(replies()).toEqual(['shop'])
  expect(reads()).toEqual([])
  expect(inboxRow().getAttribute('aria-label')).toBe('Home, 1 new reply')
  // Back in the chat, it's seen.
  await toggle()
  expect(reads()).toEqual(['shop'])
})

test('what it lists, in view, tells nobody; with a dialog over it, the window behind another, or a chat open, it does', async () => {
  const ask = (requestId: string) => receive({ type: 'chat.entry', chatId: 'shop', entry: { at: '2026-01-02T00:00:00.000Z', type: 'permission.requested', requestId, name: 'Bash', kind: 'shell', summary: requestId, input: {} } })
  const told = (...bodies: string[]) => vi.waitFor(() => expect(notes.splice(0).map((n) => n.body)).toEqual(bodies.map((b) => `Asks to ${b}`)), 5000)
  await ask('in its own chat')
  await open()
  await ask('listed')
  await press(',', 'Comma')
  // Settings loads on demand, which can take over a second on a busy computer.
  await act(() => vi.dynamicImportSettled())
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
  await ask('under Settings')
  await told('under Settings')
  await act(async () => void document.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
  vi.mocked(document.hasFocus).mockReturnValue(false)
  await ask('while away')
  await told('while away')
  vi.mocked(document.hasFocus).mockReturnValue(true)
  await act(async () => spaceRow('blog').click())
  await ask('from another chat')
  await told('from another chat')
})

test('its key goes there and back to the same chat, which was kept as it was', async () => {
  const before = pane()
  const box = before.querySelector('textarea')!
  box.value = 'half a thought'
  await toggle()
  expect(inbox()).not.toBeNull()
  await toggle()
  expect(inbox()).toBeNull()
  expect(chatShown()).toBe(true)
  expect(pane()).toBe(before)
  expect(pane().querySelector('textarea')!.value).toBe('half a thought')
})

test('⌘1 opens it from a chat and stays when it already shows; ⌘2 on are the spaces they were', async () => {
  await press('1', 'Digit1')
  await press('1', 'Digit1')
  expect(inbox()).not.toBeNull()
  await press('3', 'Digit3')
  expect(inbox()).toBeNull()
  expect(chosen()).toEqual(['blog'])
  await press('2', 'Digit2')
  expect(chosen()).toEqual(['shop'])
})

test('Search, under Home in the sidebar, opens the search its key does, with a chat open or not', async () => {
  const row = () => document.querySelector<HTMLElement>('[data-nav-row="search"]')!
  const field = () => document.querySelector<HTMLInputElement>('input[aria-label="Search"]')
  expect(inboxRow().compareDocumentPosition(row()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(row().textContent).toBe('Search')
  for (const go of [async () => {}, open]) {
    await go()
    await act(async () => row().click())
    await act(() => vi.dynamicImportSettled())
    expect(field()).not.toBeNull()
    act(() => void field()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(field()).toBeNull()
  }
})

test('the hidden chat’s own keys do nothing, and work again once it’s back', async () => {
  await press('f', 'KeyF')
  expect(core.chatKeys).toEqual(['shop'])
  await open()
  await press('f', 'KeyF')
  expect(core.chatKeys).toEqual(['shop'])
  // The right sidebar is the chat's too: its key leaves it as it was.
  const kept = localStorage.getItem('kothar.contextOpen')
  await press('b', 'KeyB', { altKey: true })
  expect(localStorage.getItem('kothar.contextOpen')).toBe(kept)
  await toggle()
  await press('f', 'KeyF')
  expect(core.chatKeys).toEqual(['shop', 'shop'])
})

test('picking a space leaves the Inbox, the one behind it included', async () => {
  await open()
  await act(async () => spaceRow('shop').click())
  expect(inbox()).toBeNull()
  expect(pane().dataset.chat).toBe('shop')
  await open()
  await act(async () => spaceRow('blog').click())
  expect(inbox()).toBeNull()
  expect(pane().dataset.chat).toBe('blog')
})

test('a launch opens the Inbox, with the cursor in its box; a reload comes back to it, or to the chat', async () => {
  sessionStorage.clear()
  await load()
  expect(inbox()).not.toBeNull()
  expect(chatShown()).toBe(false)
  expect(inboxRow().getAttribute('aria-current')).toBe('page')
  await vi.waitFor(() => expect(document.activeElement).toBe(compose()))
  // The chat of last time is where its key goes.
  await toggle()
  expect(pane().dataset.chat).toBe('shop')
  await load()
  expect(inbox()).toBeNull()
  expect(chatShown()).toBe(true)
  await open()
  await load()
  expect(inbox()).not.toBeNull()
})

test('a space an agent made leaves the user in the Inbox; one they made opens', async () => {
  await open()
  await receive({ type: 'chat.added', chat: chat('agents') })
  expect(inbox()).not.toBeNull()
  await toggle()
  expect(pane().dataset.chat).toBe('shop')
  await open()
  await press('n', 'KeyN')
  await act(() => vi.dynamicImportSettled())
  const name = document.querySelector<HTMLInputElement>('[role="dialog"] input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'garden')
    name.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => name.form!.requestSubmit())
  expect(core.sent).toContainEqual({ type: 'chat.create', name: 'garden' })
  await receive({ type: 'chat.added', chat: chat('garden') })
  expect(inbox()).toBeNull()
  expect(pane().dataset.chat).toBe('garden')
})

const type = (into: HTMLInputElement | HTMLTextAreaElement, text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(into), 'value')!.set!.call(into, text)
    into.dispatchEvent(new Event('input', { bubbles: true }))
  })
const compose = () => inbox()!.querySelector<HTMLTextAreaElement>('[data-inbox-compose] textarea')!
const sends = () => core.sent.filter((m) => m.type === 'chat.send').map((m) => [m.chatId, m.text])

test('its message box writes to a space with the user still there, and one refused comes back to it, not to the chat', async () => {
  await open()
  // With nothing waiting, the cursor is in it already.
  expect(document.activeElement).toBe(compose())
  type(compose(), 'Fix the title')
  await press('Enter', 'Enter', { ctrlKey: false })
  expect(sends()).toEqual([['shop', 'Fix the title']])
  expect(inbox()).not.toBeNull()
  const [sent] = core.sent.filter((m) => m.type === 'chat.send')
  // It has its row at once, and none once it's back in the box.
  const working = () => document.querySelector('[data-inbox-of="shop"] [data-asking]')?.textContent
  expect(working()).toBe('Working…')
  await receive({ type: 'chat.refused', chatId: 'shop', id: sent!.id, text: 'Fix the title', attachments: [], error: 'No engine' })
  expect(working()).toBeUndefined()
  expect(compose().value).toBe('Fix the title')
  expect(compose().getAttribute('aria-label')).toBe('Message shop')
  const { draftOf } = await import('./drafts.ts')
  expect(draftOf('shop')).toBe('')
})

test('with no spaces, one made from its message box is what it writes to, with the text kept', async () => {
  await receive({ type: 'chat.removed', chatId: 'shop' })
  await receive({ type: 'chat.removed', chatId: 'blog' })
  await open()
  type(compose(), 'My first')
  await act(async () => [...inbox()!.querySelectorAll('button')].find((b) => b.textContent === 'New space…')!.click())
  await act(() => vi.dynamicImportSettled())
  const name = document.querySelector<HTMLInputElement>('[role="dialog"] input')!
  type(name, 'garden')
  await act(async () => name.form!.requestSubmit())
  await receive({ type: 'chat.added', chat: chat('garden') })
  expect(inbox()).not.toBeNull()
  expect(compose().value).toBe('My first')
  expect(compose().getAttribute('aria-label')).toBe('Message garden')
  await vi.waitFor(() => expect(document.activeElement).toBe(compose()))
  await press('Enter', 'Enter', { ctrlKey: false })
  expect(sends()).toEqual([['garden', 'My first']])
  // Leaving goes to the space there is now.
  await toggle()
  expect(pane().dataset.chat).toBe('garden')
})

test('Settings opens over it and gives it back', async () => {
  await open()
  await press(',', 'Comma')
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
  expect(inbox()).not.toBeNull()
  await act(async () => void document.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
  expect(inbox()).not.toBeNull()
})

test('with the chat behind it deleted, the Inbox stays', async () => {
  await open()
  await receive({ type: 'chat.removed', chatId: 'shop' })
  expect(inbox()).not.toBeNull()
  await toggle()
  expect(inbox()).toBeNull()
  expect(pane().dataset.chat).toBe('blog')
})
