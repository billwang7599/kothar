// @vitest-environment jsdom
// What a core newer than this window sends: entries and messages of types it doesn't know are passed over, and one it
// can't take in never costs the rest of its chat, its snapshot or its frame.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ChatEntry, ChatState } from '@kothar/core/shared'
import { useCore } from './connection.ts'
import { initialState, reduce, type Action } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const at = '2026-12-26T00:00:00.000Z'
const said = (text: string) => ({ type: 'user.message', text, at }) as ChatEntry
const madeUp = { type: 'hologram.shown', at, beams: 3 } as unknown as ChatEntry
const chat = (id: string, entries: ChatEntry[]) =>
  ({ id, name: id, folders: [], files: [], engine: 'fake', archived: false, createdAt: at, status: 'idle', entries, draft: '', queue: [] }) as ChatState
const snapshot = (...chats: ChatState[]) =>
  ({ type: 'snapshot', engines: [], accounts: [], chats, extensions: [], modelLists: {}, workFolder: {}, restart: { changes: [], canRestart: false } }) as unknown as Action
const texts = (state: typeof initialState, id: string) => state.chats.find((c) => c.id === id)!.items.map((i) => 'text' in i && i.text)

let logged: ReturnType<typeof vi.spyOn>
beforeEach(() => void (logged = vi.spyOn(console, 'error').mockImplementation(() => {})))
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// In the middle, the entry after it threw and the window stayed on "Loading…"; at the end, the chat had no items at all.
test.each([
  ['in the middle of a chat', [said('one'), madeUp, said('two')]],
  ['at the end of a chat', [said('one'), said('two'), madeUp]],
])('an entry of an unknown type %s is passed over, and every chat loads', (_where, entries) => {
  const state = reduce(initialState, snapshot(chat('a', entries), chat('b', [said('other')])))
  expect(state.loaded).toBe(true)
  expect(texts(state, 'a')).toEqual(['one', 'two'])
  expect(texts(state, 'b')).toEqual(['other'])
  expect(logged).not.toHaveBeenCalled()
})

test('an unknown entry that arrives live is passed over, and later messages keep their place in the log', () => {
  const live = [madeUp, said('two')].map((entry) => ({ type: 'chat.entry', chatId: 'a', entry }) as Action)
  const state = [snapshot(chat('a', [said('one')])), ...live].reduce(reduce, initialState)
  expect(texts(state, 'a')).toEqual(['one', 'two'])
  expect(state.chats[0]!.items.at(-1)).toMatchObject({ entry: 2 })
})

test('an entry of a known type but an odd shape shows nothing, is logged, and the rest of the chat stays', () => {
  const odd = { type: 'worker.report', at, chatId: 'w' } as unknown as ChatEntry
  const state = reduce(initialState, snapshot(chat('a', [said('one'), odd, said('two')])))
  expect(texts(state, 'a')).toEqual(['one', 'two'])
  expect(logged).toHaveBeenCalledWith(expect.stringContaining('worker.report'), expect.any(Error))
})

test('a message of an unknown type changes nothing', () => {
  const before = reduce(initialState, snapshot(chat('a', [said('one')])))
  expect(reduce(before, { type: 'hologram.updated' } as unknown as Action)).toBe(before)
})

test('one message the window fails on is logged, and the others in its frame still arrive', () => {
  vi.useFakeTimers()
  class FakeSocket {
    static made: FakeSocket[] = []
    static OPEN = 1
    readyState = 1
    onmessage?: (e: { data: string }) => void
    constructor() {
      FakeSocket.made.push(this)
    }
    send() {}
    close() {}
  }
  vi.stubGlobal('WebSocket', FakeSocket)
  const taken: string[] = []
  const take = (action: Action) => {
    if ((action.type as string) === 'bad') throw new Error('odd shape')
    taken.push(action.type)
  }
  function Live() {
    useCore(take)
    return null
  }
  const root = createRoot(document.createElement('div'))
  act(() => root.render(<Live />))
  for (const type of ['toast', 'bad', 'error']) FakeSocket.made[0]!.onmessage!({ data: JSON.stringify({ type }) })
  act(() => vi.runOnlyPendingTimers())
  expect(taken).toEqual(['toast', 'error'])
  expect(logged).toHaveBeenCalledWith(expect.stringContaining('bad'), expect.any(Error))
  act(() => root.unmount())
})
