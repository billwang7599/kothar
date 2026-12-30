// @vitest-environment jsdom
// An undone message, and one the core refused, come back to the message box of the real window: each one, once, in order,
// whatever the core says about the chat in between.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, CoreMessage } from '@kothar/core/shared'
import type { Action } from './state.ts'

const core = vi.hoisted(() => ({ sent: [] as ClientMessage[], receive: undefined as undefined | ((action: Action) => void), roots: [] as { unmount(): void }[] }))
vi.mock('react-dom/client', async (original) => {
  const real = await original<typeof import('react-dom/client')>()
  return { ...real, createRoot: (...args: Parameters<typeof createRoot>) => {
    const root = real.createRoot(...args)
    core.roots.push(root)
    return root
  } }
})
// The core's socket: the window's handler is kept, so the test hands it messages the way the socket does.
vi.mock('./connection.ts', async (original) => ({
  ...(await original<typeof import('./connection.ts')>()),
  useCore: (receive: (action: Action) => void) => {
    core.receive = receive
    return (message: ClientMessage) => void core.sent.push(message)
  },
}))
vi.mock('./setup-views.tsx', async (original) => ({ ...(await original<typeof import('./setup-views.tsx')>()), SetupScreen: () => null }))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const file = { name: 'shot.txt', mimeType: 'text/plain', base64: 'aGk=' }
const info = (id: string) => ({ id, name: id, folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00.000Z' })
const receive = async (...messages: (CoreMessage | Action)[]) => {
  act(() => messages.forEach((message) => core.receive!(message as Action)))
  await act(() => vi.dynamicImportSettled())
}
const snapshot = {
  type: 'snapshot', chats: ['space', 'other'].map((id) => ({ ...info(id), status: 'idle', entries: [], from: 0, draft: '', queue: [] })),
  engines: [{ id: 'fake', name: 'Fake', enabled: true, installed: true, signedIn: true }], accounts: [], extensions: [],
  modelLists: { chat: [], workers: [] }, groups: [], memory: {}, workers: {}, corePrompts: [],
  workFolder: { path: '/tmp/work', defaultPath: '/tmp/work', canSandbox: true }, themes: [], installed: [], communityExtensions: false,
  marketplace: false, restart: { changes: [], canRestart: true }, damaged: [],
} as unknown as CoreMessage
const updated = { type: 'chat.updated', chat: info('space') } as unknown as CoreMessage
const undone = (text: string, chatId = 'space'): CoreMessage => ({ type: 'chat.undone', chatId, text, attachments: [file] })
const refused = (text: string): CoreMessage => ({ type: 'chat.refused', chatId: 'space', text, attachments: [], error: 'No engine' })
const select = (chatId: string) => receive({ type: 'select', chatId })

const box = () => document.querySelector<HTMLTextAreaElement>('[data-composer] textarea')!.value
const files = () => document.querySelectorAll('[aria-label="Attachments"] li').length
/** What the user typed, or what's left once they sent the box. */
const put = async (text: string) => {
  const { offerDraft } = await import('./drafts.ts')
  const { setPendingOf } = await import('./pending-attachments.ts')
  act(() => {
    offerDraft('space', text)
    if (!text) setPendingOf('space', () => [])
  })
}

/** Kothar's window starting afresh, with what's saved and nothing in memory. */
async function start() {
  act(() => core.roots.splice(0).forEach((root) => root.unmount()))
  document.body.innerHTML = '<div id="root"></div>'
  vi.resetModules()
  await act(async () => void (await import('./main.tsx')))
  await receive({ type: 'connection', connected: true }, snapshot)
  await select('space')
  await vi.waitFor(() => expect(document.querySelector('[data-composer] textarea')).not.toBeNull())
}
beforeAll(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  Element.prototype.scrollIntoView = vi.fn()
  HTMLElement.prototype.scrollTo = vi.fn()
})
beforeEach(async () => {
  vi.restoreAllMocks()
  localStorage.clear()
  // In a chat, not on the Inbox, where a window opens.
  sessionStorage.setItem('kothar.inChat', 'true')
  await start()
}, 120_000)
// The last window closes too, so nothing it still had planned runs once the page is gone.
afterAll(() => act(() => core.roots.splice(0).forEach((root) => root.unmount())))

test.each([
  ['nothing', []],
  ['a change to the chat', [updated]],
  ['a reconnect', [{ type: 'connection', connected: false }, { type: 'connection', connected: true }, snapshot]],
] as [string, Action[]][])('a second undo comes back with its file after %s in between', async (_name, between) => {
  await receive(undone('first'))
  expect([box(), files()]).toEqual(['first', 1])
  await put('')
  await receive(...between)
  await receive(undone('second'))
  expect([box(), files()]).toEqual(['second', 1])
})

test('a refused message comes back after an earlier undo and a change to the chat', async () => {
  await receive(undone('first'))
  await put('')
  await receive(updated)
  await receive(refused('second'))
  expect(box()).toBe('second')
})

test.each([['a change to the chat', updated], ['a reconnect', snapshot]])('one that arrives just before %s isn’t lost', async (_name, next) => {
  await receive(undone('only'), next)
  expect([box(), files()]).toEqual(['only', 1])
})

test.each(['together', 'one by one'])('two refused %s both come back, in the order they were sent, before what was typed since', async (how) => {
  await put('typed since')
  if (how === 'together') await receive(refused('one'), refused('two'))
  else {
    await receive(refused('one'))
    await receive(refused('two'))
  }
  expect(box()).toBe('one\n\ntwo\n\ntyped since')
})

test('words added to one that came back stay with it when another comes', async () => {
  await receive(refused('one'))
  await put('one and a half')
  await receive(refused('two'))
  expect(box()).toBe('two\n\none and a half')
})

test('undone one after the other, the older message comes first', async () => {
  await receive(undone('newer'))
  await receive(updated)
  await receive(undone('older'))
  expect([box(), files()]).toEqual(['older\n\nnewer', 2])
})

test('it comes back once: not again after a switch to another chat and back, a reconnect, or a reload', async () => {
  await receive(undone('only'))
  await select('other')
  expect(box()).toBe('')
  await select('space')
  await receive(snapshot)
  expect([box(), files()]).toEqual(['only', 1])
  await start()
  expect([box(), files()]).toEqual(['only', 1])
})

test('one that comes back while another chat is open is in its own box, also after a reload before that opens', async () => {
  await receive(undone('for other', 'other'))
  expect(box()).toBe('')
  await start()
  await select('other')
  expect([box(), files()]).toEqual(['for other', 1])
})

test.each([undone('words'), refused('words')])('with no room left to save it ($type), it’s in the box all the same, and the window says it isn’t saved', async (message) => {
  const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError')
  })
  await receive(message)
  expect(box()).toBe('words')
  expect(document.body.textContent).toContain('Your message is back, but couldn’t be saved')
  full.mockRestore()
  await put('')
  await receive(undone('saved'))
  expect(box()).toBe('saved')
  expect(document.body.textContent!.split('couldn’t be saved')).toHaveLength(2)
})

/** The snapshot of a core that still keeps these for a window that hasn't said it has them. */
const keeping = (...handedBack: string[]) => ({ ...snapshot, chats: (snapshot as { chats: object[] }).chats.map((c, i) => (i ? c : { ...c, handedBack })) }) as unknown as CoreMessage
const handed = () => core.sent.filter((m) => m.type === 'chat.handedBack')
/** Undo pressed on the chat's message; the id its answer comes with. */
async function undoing() {
  const { askUndo } = await import('./chat/handed-back.ts')
  askUndo('space', 3, (m) => core.sent.push(m))
  return (core.sent.at(-1) as { undo: string }).undo
}

test('an undo whose answer was lost with the connection is asked for again, and comes back once', async () => {
  const id = await undoing()
  const sayings: ClientMessage[] = []
  const say = (m: ClientMessage) => sayings.push(m)
  await start()
  const { takeBacks } = await import('./drafts.ts')
  await import('./chat/take-back.ts')
  act(() => takeBacks.on!(keeping(id), say))
  expect(sayings).toEqual([{ type: 'chat.handedBack', chatId: 'space', id, saved: false }])
  core.sent.length = 0
  const answer = { ...undone('only'), kept: id } as CoreMessage
  await receive(answer)
  await vi.waitFor(() => expect(handed()).toEqual([{ type: 'chat.handedBack', chatId: 'space', id, saved: true }]))
  await receive(answer)
  expect([box(), files()]).toEqual(['only', 1])
  // The word that it's here was lost too: said once more.
  act(() => takeBacks.on!(keeping(id), say))
  expect(sayings.at(-1)).toEqual({ type: 'chat.handedBack', chatId: 'space', id, saved: true })
  await receive(answer)
  expect([box(), files()]).toEqual(['only', 1])
})

test('an answer this window never asked for isn’t put in its box', async () => {
  await receive({ ...undone('not mine'), kept: 'somebody-else' } as CoreMessage)
  expect([box(), files()]).toEqual(['', 0])
})

test('a refused message turns the mode it was sent with on again, and one sent without changes none', async () => {
  const toggled = () => core.sent.filter((m) => m.type === 'extension.toggle')
  core.sent.length = 0
  await receive(refused('plain'))
  expect(toggled()).toEqual([])
  await receive({ ...refused('planned'), modes: ['plan\nplan'] } as CoreMessage)
  expect(toggled()).toEqual([{ type: 'extension.toggle', chatId: 'space', extension: 'plan', toggle: 'plan', on: true }])
})
