// @vitest-environment jsdom
// What the core says while the startup intro plays waits until nothing on screen moves: in order, all of it, once.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { CoreMessage } from '@kothar/core/shared'
import { useCore } from './connection.ts'
import { holdIdle, resetIdleGate } from './idle-gate.ts'
import { INTRO_NEWS_MS, introNews, introRests, resetIntroNews, useUnderIntro } from './intro-news.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

type Message = { type: string; n?: number }
const snapshot = { type: 'snapshot', engines: [], chats: [], workFolder: {} } as Message
const news = (n: number): Message => ({ type: 'chat.status', n })

beforeEach(() => {
  resetIdleGate()
  resetIntroNews()
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function listen() {
  const heard: Message[] = []
  return { heard, ...introNews<Message>((message) => heard.push(message)) }
}

test('while the dots fly all that follows the snapshot waits: it goes once the intro rests, the rest at its end, in order', () => {
  const release = holdIdle()
  const { heard, push } = listen()
  for (const message of [snapshot, news(1), news(2)]) push(message)
  expect(heard).toEqual([snapshot])
  introRests()
  expect(heard).toEqual([snapshot, news(1), news(2)])
  // The hand-off is still to come: what comes now waits for its end, not for the moment the dots set off.
  push(news(3))
  introRests()
  push(news(4))
  expect(heard).toHaveLength(3)
  release()
  expect(heard).toEqual([snapshot, news(1), news(2), news(3), news(4)])
  // Over: straight through, and nothing comes twice.
  push(news(5))
  introRests()
  vi.advanceTimersByTime(INTRO_NEWS_MS)
  expect(heard).toEqual([snapshot, ...[1, 2, 3, 4, 5].map(news)])
})

test('an intro that never rests (its window hid partway) holds nothing for longer than the cap', () => {
  holdIdle()
  const { heard, push } = listen()
  push(snapshot)
  push(news(1))
  vi.advanceTimersByTime(INTRO_NEWS_MS - 1)
  expect(heard).toEqual([snapshot])
  vi.advanceTimersByTime(1)
  push(news(2))
  expect(heard).toEqual([snapshot, news(1), news(2)])
})

test('nothing waits with no intro playing, in a hidden window, or with Reduce Motion', () => {
  const none = listen()
  none.push(snapshot)
  none.push(news(1))
  expect(none.heard).toEqual([snapshot, news(1)])
  holdIdle()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  const away = listen()
  away.push(snapshot)
  away.push(news(1))
  expect(away.heard).toEqual([snapshot, news(1)])
  hidden.mockReturnValue(false)
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  const still = listen()
  still.push(snapshot)
  still.push(news(1))
  expect(still.heard).toEqual([snapshot, news(1)])
})

test('a connection made again while the dots fly to the workspace draws at once: only the first snapshot is made ready unseen', () => {
  holdIdle()
  const first = listen()
  first.push(snapshot)
  introRests()
  first.end()
  const again = listen()
  again.push(snapshot)
  again.push(news(1))
  expect(again.heard).toEqual([snapshot, news(1)])
})

class FakeSocket {
  static OPEN = 1
  static last: FakeSocket
  readyState = 1
  onopen?: () => void
  onclose?: (e: { code: number }) => void
  onmessage?: (e: { data: string }) => void
  constructor() {
    FakeSocket.last = this
  }
  send() {}
  close() {}
}

/** The window's own socket, and what it hands the app. */
function connect() {
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => setTimeout(run, 16))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  const heard: string[] = []
  let under = false
  const receive = (action: { type: string }) => void heard.push(action.type)
  function App() {
    useCore(receive)
    under = useUnderIntro()
    return null
  }
  const root: Root = createRoot(document.createElement('div'))
  act(() => root.render(<App />))
  act(() => FakeSocket.last.onopen!())
  const say = (...messages: object[]) =>
    act(() => {
      for (const message of messages) FakeSocket.last.onmessage!({ data: JSON.stringify(message) })
      vi.advanceTimersByTime(50)
    })
  return { heard, say, under: () => under, stop: () => act(() => root.unmount()) }
}

test("subagents starting again as Kothar opens draw nothing under the flying dots, where the workspace is made ready but not laid out", () => {
  const release = holdIdle()
  const { heard, say, under, stop } = connect()
  say(snapshot as CoreMessage)
  say({ type: 'chat.status', chatId: 'a', status: 'running' }, { type: 'chat.delta', chatId: 'a', text: 'word ' })
  expect(heard).toEqual(['connection', 'snapshot'])
  expect(under()).toBe(true)
  act(introRests)
  expect(under()).toBe(false)
  expect(heard).toEqual(['connection', 'snapshot', 'chat.status', 'chat.delta'])
  act(release)
  expect(under()).toBe(false)
  stop()
})

test('a connection lost during the intro hands on all it said before saying it closed', () => {
  holdIdle()
  const { heard, say, stop } = connect()
  say(snapshot, { type: 'chat.status', chatId: 'a', status: 'running' })
  act(() => FakeSocket.last.onclose!({ code: 1006 }))
  expect(heard).toEqual(['connection', 'snapshot', 'chat.status', 'connection'])
  stop()
})
