// @vitest-environment jsdom
// A phone page's socket after the computer sleeps, wakes or changes network (connection.ts): one that reads as open but
// no longer reaches the core is noticed and replaced while the page is in front, a connection that hangs is tried
// afresh, and nothing is asked while the page is hidden.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Action } from '../state.ts'

import { phoneSockets, useCore } from '../connection.ts'
import { PONG_DEADLINE_MS, QUIET_PING_MS } from '../quiet-check.ts'
import { CONNECT_DEADLINE_MS, phoneSocket } from './socket.ts'
const phone = { on: true }
// A phone page has its socket handling set before the app is drawn (phone/start.tsx); off a phone it's never set.
Object.defineProperty(phoneSockets, 'current', { get: () => (phone.on ? phoneSocket : undefined), configurable: true })

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

class FakeSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  static made: FakeSocket[] = []
  readyState = 0
  sent: { type: string }[] = []
  closes = 0
  onopen: (() => void) | null = null
  onclose: ((e: { code: number }) => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  constructor() {
    FakeSocket.made.push(this)
  }
  send(data: string) {
    this.sent.push(JSON.parse(data))
  }
  // As a browser does: closing one that hasn't opened fails it, and its close comes after.
  close() {
    this.closes++
    if (this.readyState === FakeSocket.CLOSED) return
    this.readyState = FakeSocket.CLOSED
    queueMicrotask(() => this.onclose?.({ code: 1006 }))
  }
  open() {
    act(() => {
      this.readyState = FakeSocket.OPEN
      this.onopen?.()
    })
  }
  receive(message: { type: string }) {
    act(() => this.onmessage?.({ data: JSON.stringify(message) }))
  }
  pings() {
    return this.sent.filter((m) => m.type === 'access.ping').length
  }
}

let hidden = false
let root: Root
let host: HTMLElement
let actions: Action[]
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  FakeSocket.made = []
  actions = []
  hidden = false
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  phone.on = true
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function Live() {
  useCore((action) => actions.push(action))
  return null
}
const start = () => {
  act(() => root.render(<Live />))
  const socket = FakeSocket.made.at(-1)!
  socket.open()
  return socket
}
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const setHidden = (on: boolean) =>
  act(() => {
    hidden = on
    document.dispatchEvent(new Event('visibilitychange'))
  })
const connections = () => actions.filter((a) => a.type === 'connection').map((a) => (a as { connected: boolean }).connected)

test('in front while the computer sleeps: a quiet socket is asked, and replaced when no answer comes', async () => {
  const first = start()
  await wait(QUIET_PING_MS - 1)
  expect(first.pings()).toBe(0)
  await wait(1)
  expect(first.pings()).toBe(1)
  // Asleep: nothing answers. At the deadline the socket is let go and a new one tried at once.
  await wait(PONG_DEADLINE_MS)
  expect(first.closes).toBe(1)
  expect(FakeSocket.made).toHaveLength(2)
  expect(connections()).toEqual([true, false])
  // Awake again: the new one opens, and the window is connected; the old one sent nothing after its one ask.
  FakeSocket.made[1]!.open()
  expect(connections()).toEqual([true, false, true])
  expect(first.sent.map((m) => m.type)).toEqual(['connectivity.report', 'access.ping'])
})

test('a socket that answers is kept, and one that streams is never asked', async () => {
  const socket = start()
  await wait(QUIET_PING_MS)
  expect(socket.pings()).toBe(1)
  socket.receive({ type: 'access.pong' })
  await wait(PONG_DEADLINE_MS)
  expect(FakeSocket.made).toHaveLength(1)
  // A pong is the socket's own business: it never reaches the window's state.
  expect(actions.some((a) => (a.type as string) === 'access.pong')).toBe(false)
  // Words streaming in, a few a second, for a minute: no asks at all.
  for (let i = 0; i < 120; i++) {
    socket.receive({ type: 'error', message: 'x' } as never)
    await wait(500)
  }
  expect(socket.pings()).toBe(1)
  await wait(QUIET_PING_MS)
  expect(socket.pings()).toBe(2)
})

test('hidden, it asks nothing however long; back in front, a quiet socket is asked at once', async () => {
  const socket = start()
  setHidden(true)
  await wait(10_000)
  expect(socket.pings()).toBe(0)
  // Back soon: the socket may have died all the same (the computer slept meanwhile), so it's asked straight away.
  setHidden(false)
  expect(socket.pings()).toBe(1)
  await wait(PONG_DEADLINE_MS)
  expect(FakeSocket.made).toHaveLength(2)
  // Away long (the phone in a pocket for an hour): nothing asked meanwhile, and a new socket at once on return.
  const second = FakeSocket.made[1]!
  second.open()
  setHidden(true)
  await wait(60 * 60_000)
  expect(second.pings()).toBe(0)
  expect(FakeSocket.made).toHaveLength(2)
  setHidden(false)
  expect(FakeSocket.made).toHaveLength(3)
})

test('a connection that hangs while the computer is out of reach is given up and tried again', async () => {
  act(() => root.render(<Live />))
  const first = FakeSocket.made[0]!
  await wait(CONNECT_DEADLINE_MS - 1)
  expect(first.closes).toBe(0)
  await wait(1)
  expect(first.closes).toBe(1)
  // Its close comes as a failed connection's does, and the usual backoff tries again.
  await wait(1000)
  expect(FakeSocket.made).toHaveLength(2)
  FakeSocket.made[1]!.open()
  expect(connections().at(-1)).toBe(true)
})

test('off a phone, the window never gives up on a slow connection, and never replaces a socket that goes quiet', async () => {
  phone.on = false
  act(() => root.render(<Live />))
  await wait(CONNECT_DEADLINE_MS * 2)
  expect(FakeSocket.made[0]!.closes).toBe(0)
  FakeSocket.made[0]!.open()
  await wait(QUIET_PING_MS * 3)
  expect(FakeSocket.made[0]!.closes).toBe(0)
  expect(FakeSocket.made).toHaveLength(1)
})
