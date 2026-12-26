// @vitest-environment jsdom
// What's typed and not sent (the draft, quote cards, stashed drafts, waiting files) stays when its chat is only missing:
// a space whose files couldn't be read at start, or one whose extension was turned off. Only a delete lets go of it.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import type { CoreMessage } from '@kothar/core/shared'
import type { Action } from './state.ts'

const core = vi.hoisted(() => ({ receive: undefined as undefined | ((action: Action) => void), roots: [] as { unmount(): void }[] }))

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
    return () => {}
  },
}))
vi.mock('./chat.tsx', () => ({ Chat: ({ chat }: { chat: { name: string } }) => createElement('div', {}, `chat ${chat.name}`) }))
vi.mock('./setup-views.tsx', async (original) => ({ ...(await original<typeof import('./setup-views.tsx')>()), SetupScreen: () => null }))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const DAY = 24 * 60 * 60 * 1000
const chat = (id: string, change = {}) => ({
  id, name: id, folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle', entries: [], from: 0, draft: '', queue: [], ...change,
})
// The clean-up loads late, so each message is given the time it takes.
const receive = async (message: CoreMessage) => {
  act(() => core.receive!(message as Action))
  await act(() => vi.dynamicImportSettled())
}
const snapshot = (ids: string[], damaged: string[] = []) =>
  receive({
    type: 'snapshot', chats: ids.map((id) => chat(id)), engines: [], accounts: [], extensions: [], modelLists: { chat: [], workers: [] },
    groups: [], memory: {}, workers: {}, corePrompts: [], workFolder: { path: '/tmp/work', defaultPath: '/tmp/work', canSandbox: true },
    themes: [], installed: [], communityExtensions: false, marketplace: false, restart: { changes: [], canRestart: true },
    damaged: damaged.map((id) => ({ id, name: id, dir: `/chats/${id}`, reason: 'cut off' })),
  } as unknown as CoreMessage)

/** Kothar's window starting afresh, with what's saved and nothing in memory. */
async function start() {
  act(() => core.roots.splice(0).forEach((root) => root.unmount()))
  document.body.innerHTML = '<div id="root"></div>'
  vi.resetModules()
  await act(async () => void (await import('./main.tsx')))
  act(() => core.receive!({ type: 'connection', connected: true }))
}
const modules = async () => ({ drafts: await import('./drafts.ts'), pending: await import('./pending-attachments.ts'), tabs: await import('./panel-tab.ts') })

async function leaveUnsent(id: string) {
  const { drafts, pending, tabs } = await modules()
  act(() => {
    drafts.saveDraft(id, 'half a thought')
    drafts.saveDraftQuotes(id, [{ text: 'a quote' }])
    drafts.stashDraft(id, { text: 'set aside', quotes: [] }, [{ id: `${id}-s`, name: 'aside.txt', mimeType: 'text/plain', size: 2, base64: 'aGk=' }])
    pending.setPendingOf(id, () => [{ id: `${id}-f`, name: 'notes.txt', mimeType: 'text/plain', size: 2, base64: 'aGk=' }])
    tabs.chooseSideTab('right', 'extension:memory/memory', id)
  })
}
async function unsent(id: string) {
  const { drafts, pending, tabs } = await modules()
  const found = {
    draft: drafts.draftOf(id), quotes: drafts.draftQuotesOf(id).map((q) => q.text), stashed: drafts.stashedCount(id),
    files: pending.pendingOf(id).map((p) => p.name), tab: JSON.parse(localStorage.getItem(tabs.SPACE_KEY) ?? '{}')[id]?.right,
  }
  return { ...found, asideFiles: Object.keys(JSON.parse(localStorage.getItem('kothar.pendingAttachments') ?? '{}')).filter((key) => key.startsWith(`stash:${id}:`)).length }
}
const ALL = { draft: 'half a thought', quotes: ['a quote'], stashed: 1, files: ['notes.txt'], tab: 'extension:memory/memory', asideFiles: 1 }
const NONE = { draft: '', quotes: [], stashed: 0, files: [], tab: undefined, asideFiles: 0 }
const waits = () => JSON.parse(localStorage.getItem('kothar.awaySince') ?? '{}')

beforeAll(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  Element.prototype.scrollIntoView = vi.fn()
})
beforeEach(async () => {
  localStorage.clear()
  await start()
  await snapshot(['home', 'space', 'other'])
  await leaveUnsent('space')
}, 120_000)
afterEach(() => vi.restoreAllMocks())

test('a space that couldn’t be opened at start keeps what’s unsent, and has it when it opens again, or at a later start', async () => {
  await start()
  await snapshot(['home', 'other'], ['space'])
  expect(await unsent('space')).toEqual(ALL)
  await receive({ type: 'chat.added', chat: chat('space') } as unknown as CoreMessage)
  expect(await unsent('space')).toEqual(ALL)
  expect(waits()).toEqual({})
  await start()
  await snapshot(['home', 'space', 'other'])
  expect(await unsent('space')).toEqual(ALL)
})

test('turning off a space’s extension keeps what’s unsent there and in its subagents, through a restart too', async () => {
  await receive({ type: 'chat.added', chat: chat('sub', { parentId: 'space', worker: true }) } as unknown as CoreMessage)
  await leaveUnsent('sub')
  await receive({ type: 'chat.removed', chatId: 'space', away: true })
  await receive({ type: 'chat.removed', chatId: 'sub', away: true })
  expect(await unsent('space')).toEqual(ALL)
  expect(await unsent('sub')).toEqual(ALL)
  await start()
  await snapshot(['home', 'other'])
  await receive({ type: 'chat.added', chat: chat('space') } as unknown as CoreMessage)
  expect(await unsent('space')).toEqual(ALL)
})

test('a deleted space’s go at once, and another’s stay', async () => {
  await leaveUnsent('other')
  await receive({ type: 'chat.removed', chatId: 'space' })
  expect(await unsent('space')).toEqual(NONE)
  expect(await unsent('other')).toEqual(ALL)
  expect(waits()).toEqual({})
})

test('they wait 30 days from when the space was first missed, and a stay in between starts the count over', async () => {
  const begun = Date.now()
  const now = vi.spyOn(Date, 'now')
  const startOn = async (day: number, ids: string[]) => {
    now.mockReturnValue(begun + day * DAY)
    await start()
    await snapshot(ids)
    return unsent('space')
  }
  expect(await startOn(100, ['home'])).toEqual(ALL)
  expect(await startOn(129, ['home'])).toEqual(ALL)
  expect(await startOn(129.5, ['home', 'space'])).toEqual(ALL)
  expect(await startOn(140, ['home'])).toEqual(ALL)
  expect(await startOn(169, ['home'])).toEqual(ALL)
  expect(await startOn(171, ['home'])).toEqual(NONE)
  expect(waits()).toEqual({})
})

test.each(['not json', '[]', '7', '{"space":"soon"}'])('a saved wait that reads %s counts from now, and drops nothing', async (saved) => {
  localStorage.setItem('kothar.awaySince', saved)
  await start()
  await snapshot(['home'])
  expect(await unsent('space')).toEqual(ALL)
  expect(waits()).toEqual({ space: expect.any(Number) })
})

test('with no room to save the wait, the window still draws and keeps what’s unsent', async () => {
  await start()
  const setItem = Storage.prototype.setItem
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (key === 'kothar.awaySince') throw new DOMException('full', 'QuotaExceededError')
    setItem.call(this, key, value)
  })
  await snapshot(['home'])
  expect(await unsent('space')).toEqual(ALL)
  expect(document.getElementById('root')!.textContent).toContain('chat home')
})

test('a message held while offline, refused because its space is missing by then, waits as that space’s draft', async () => {
  await snapshot(['home', 'space'], ['other'])
  await receive({ type: 'chat.refused', chatId: 'other', text: '> a quote\n\nfix the header', attachments: [{ name: 'shot.txt', mimeType: 'text/plain', base64: 'aGk=' }], error: 'Unknown chat "other"' })
  const { drafts, pending } = await modules()
  expect(drafts.draftOf('other')).toContain('fix the header')
  expect(pending.pendingOf('other').map((p) => p.name)).toEqual(['shot.txt'])
  // A second one joins it, in the order they were sent.
  await receive({ type: 'chat.refused', chatId: 'other', text: 'and the footer', attachments: [], error: 'Unknown chat "other"' })
  expect(drafts.draftOf('other')).toBe('fix the header\n\nand the footer')
})
