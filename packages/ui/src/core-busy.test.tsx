// @vitest-environment jsdom
// A core that has stopped answering, seen from the window (core-busy.ts, quiet-check.ts): "Kothar is busy…" shows until
// it says anything again, and never for a window that was itself asleep, hidden or held up.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { LostConnection } from './banners.tsx'
import { useCore } from './connection.ts'
import { PONG_DEADLINE_MS, QUIET_PING_MS } from './quiet-check.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

class FakeSocket {
  static CONNECTING = 0
  static OPEN = 1
  static made: FakeSocket[] = []
  readyState = 0
  sent: string[] = []
  onopen?: () => void
  onclose?: (e: { code: number }) => void
  onmessage?: (e: { data: string }) => void
  constructor() {
    FakeSocket.made.push(this)
  }
  send(data: string) {
    this.sent.push(JSON.parse(data).type)
  }
  close() {}
  pings = () => this.sent.filter((type) => type === 'access.ping').length
  says = (type: string) => act(() => this.onmessage!({ data: JSON.stringify({ type }) }))
}

let hidden = false
let root: Root
let host: HTMLElement
const ignore = () => {}
function Live() {
  useCore(ignore)
  return <LostConnection show={false} />
}
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const notice = () => host.querySelector('[data-core-busy]')?.textContent
const setHidden = (on: boolean) =>
  act(() => {
    hidden = on
    document.dispatchEvent(new Event('visibilitychange'))
  })
/** The page held for this long: no timer runs, though the clock goes on. */
const held = (ms: number) => vi.setSystemTime(Date.now() + ms)

let socket: FakeSocket
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  FakeSocket.made = []
  hidden = false
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Live />
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  socket = FakeSocket.made[0]!
  act(() => {
    socket.readyState = FakeSocket.OPEN
    socket.onopen!()
  })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('a core that stops answering is said to be busy, quietly, until it says anything', async () => {
  await wait(QUIET_PING_MS + PONG_DEADLINE_MS - 1)
  expect(notice()).toBeUndefined()
  await wait(1)
  expect(notice()).toBe('Kothar is busy…')
  expect(host.querySelector('[role="alert"]')).toBeNull()
  // Asked once: however long it's stuck, nothing piles up for it to answer.
  await wait(10 * 60_000)
  expect(socket.pings()).toBe(1)
  expect(FakeSocket.made).toHaveLength(1)
  socket.says('access.pong')
  vi.useRealTimers()
  await vi.waitFor(() => expect(notice()).toBeUndefined())
})

test('an idle core is asked three times a minute at most, one that talks never', async () => {
  for (let i = 0; i < 3; i++) {
    await wait(QUIET_PING_MS)
    socket.says('access.pong')
  }
  expect(socket.pings()).toBe(3)
  for (let i = 0; i < 60; i++) {
    socket.says('toast')
    await wait(1000)
  }
  expect(socket.pings()).toBe(3)
  expect(notice()).toBeUndefined()
})

test('a pause shorter than the deadline shows nothing', async () => {
  await wait(QUIET_PING_MS + PONG_DEADLINE_MS - 1000)
  socket.says('access.pong')
  await wait(PONG_DEADLINE_MS)
  expect(notice()).toBeUndefined()
})

test('the computer sleeping mid-check shows nothing: the wait starts over once awake', async () => {
  await wait(QUIET_PING_MS + PONG_DEADLINE_MS - 500)
  held(60 * 60_000)
  await wait(PONG_DEADLINE_MS - 1000)
  expect(notice()).toBeUndefined()
  socket.says('access.pong')
  await wait(PONG_DEADLINE_MS)
  expect(notice()).toBeUndefined()
})

test('a window held up drawing a long chat past the deadline waits again before it says anything', async () => {
  await wait(QUIET_PING_MS + PONG_DEADLINE_MS - 1)
  held(5000)
  await wait(1)
  expect(notice()).toBeUndefined()
})

test('hidden, it asks and says nothing; back in front, a quiet core is asked at once', async () => {
  setHidden(true)
  await wait(60 * 60_000)
  expect(socket.pings()).toBe(0)
  expect(notice()).toBeUndefined()
  setHidden(false)
  expect(socket.pings()).toBe(1)
  await wait(PONG_DEADLINE_MS)
  expect(notice()).toBe('Kothar is busy…')
})

test('hidden while waiting for the answer, it says nothing', async () => {
  await wait(QUIET_PING_MS + 1000)
  setHidden(true)
  await wait(PONG_DEADLINE_MS * 2)
  expect(notice()).toBeUndefined()
})

test('a connection lost while busy leaves only "Lost connection" to say it', async () => {
  await wait(QUIET_PING_MS + PONG_DEADLINE_MS)
  expect(notice()).toBeDefined()
  act(() => socket.onclose!({ code: 1006 }))
  vi.useRealTimers()
  await vi.waitFor(() => expect(notice()).toBeUndefined())
})
