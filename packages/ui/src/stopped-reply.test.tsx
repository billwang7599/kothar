// @vitest-environment jsdom
// A reply stopped midway shows all that arrived the moment "Interrupted" does, and grows no more; and a reply whose end
// comes in the same batch as the next one's first words never starts typing over. The fake engine's events go through the
// window's real socket handling (useCore), as the core sends them.
import { act, useCallback, useReducer } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createFakeAdapter } from '@kothar/core/fake'
import type { ChatEntry, EngineEvent } from '@kothar/core/shared'

import { Chat } from './chat.tsx'
import { useCore } from './connection.ts'
import { resetReveals } from './smooth.ts'
import { initialState, reduce } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const at = '2026-01-01T00:00:00.000Z'
const REPLY = Array.from({ length: 400 }, (_, i) => `word${i}`).join(' ')
const ENGINES = [{ id: 'fake', enabled: true, installed: true, signedIn: true }] as never
const noop = () => {}

class FakeSocket {
  static OPEN = 1
  static made: FakeSocket[] = []
  readyState = 1
  onmessage?: (e: { data: string }) => void
  constructor() {
    FakeSocket.made.push(this)
  }
  send() {}
  close() {}
}

let root: Root
let container: HTMLElement

function Live() {
  const [state, dispatch] = useReducer(reduce, { ...initialState, selectedId: 'c1' })
  const send = useCore(useCallback((action) => dispatch(action), []))
  const chat = state.chats.find((c) => c.id === 'c1')
  if (!chat) return null
  return (
    <Chat
      chat={chat}
      chats={state.chats}
      engines={ENGINES}
      connected
      send={send}
      openSettings={noop}
      sidebarOpen
      toggleSidebar={noop}
      contextOpen={false}
      contextOverlay={false}
      toggleContext={noop}
      columnPx={720}
      notify={noop}
      workFolder={{ defaultPath: '/work', canSandbox: true }}
    />
  )
}

const hear = (message: object) => FakeSocket.made[0]!.onmessage!({ data: JSON.stringify(message) })
const entry = (e: Record<string, unknown>, chatId = 'c1') => hear({ type: 'chat.entry', chatId, entry: { at, ...e } as ChatEntry })
const FRAME_MS = 16
/** Lets time pass a frame at a time, drawing after each as a browser does. */
const pass = (ms: number) => {
  for (let t = 0; t < ms; t += FRAME_MS) act(() => vi.advanceTimersByTime(FRAME_MS))
}

/** Runs a turn on the fake engine, a word every 5 ms, telling the window what the core would. */
function turn(question: string, reply = REPLY) {
  const steps: EngineEvent[] = [...reply.split(/(?<= )/).map((text) => ({ type: 'text.delta' as const, text })), { type: 'text.completed', text: reply }]
  let unsaved = ''
  const session = createFakeAdapter(steps, 5).start({} as never, {} as never, (event) => {
    if (event.type === 'text.delta') {
      unsaved += event.text
      hear({ type: 'chat.delta', chatId: 'c1', text: event.text })
    } else if (event.type === 'text.completed') {
      unsaved = ''
      entry(event)
    } else if (event.type === 'turn.completed') {
      if (unsaved) entry({ type: 'text.completed', text: unsaved })
      arrived = unsaved || reply
      entry(event)
      hear({ type: 'chat.status', chatId: 'c1', status: 'idle' })
    }
  })
  entry({ type: 'user.message', text: question })
  hear({ type: 'chat.status', chatId: 'c1', status: 'running' })
  void session.prompt('')
  return session
}
/** The text the last ended turn's reply had, as the core logged it. */
let arrived = ''

const replies = () => [...container.querySelectorAll('[data-item-kind="text"]')].map((el) => el.textContent ?? '')
const typing = () => container.querySelector('.streaming')?.textContent ?? ''
const interrupted = () => container.textContent!.includes('Interrupted')

beforeEach(() => {
  vi.useFakeTimers()
  resetReveals()
  FakeSocket.made = []
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <Live />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  hear({
    type: 'snapshot',
    accepts: true,
    chats: [{ id: 'c1', name: 'one', folders: [], files: [], engine: 'fake', archived: false, createdAt: at, status: 'idle', entries: [], from: 0, draft: '', queue: [] }],
  })
  pass(100)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Until "Interrupted" shows, a frame at a time. */
function untilInterrupted() {
  for (let i = 0; i < 20 && !interrupted(); i++) pass(FRAME_MS)
  expect(interrupted()).toBe(true)
}

test('a stopped reply shows all that arrived as Interrupted does, and grows no more', () => {
  const session = turn('go')
  pass(1000)
  expect(typing().length).toBeGreaterThan(0)
  void session.interrupt()
  // It was behind what had arrived, so there was something left to type.
  expect(typing().length).toBeLessThan(arrived.trimEnd().length)
  untilInterrupted()
  expect(replies()).toEqual([arrived.trimEnd()])
  pass(3000)
  expect(replies()).toEqual([arrived.trimEnd()])
})

test("a stopped reply is whole though the waiting message's reply starts in the same batch, which types itself out", () => {
  const session = turn('go')
  pass(1000)
  void session.interrupt()
  const whole = arrived.trimEnd()
  turn('and then', `Next ${REPLY}`)
  // The next reply's first words come within the frame that draws the stop.
  untilInterrupted()
  expect(replies()).toEqual([whole])
  const first = typing().length
  pass(200)
  expect(replies()).toEqual([whole])
  expect(typing().length).toBeGreaterThan(first)
})

test('a reply that came in one piece with its stop shows whole', () => {
  entry({ type: 'user.message', text: 'go' })
  pass(100)
  entry({ type: 'text.completed', text: REPLY })
  entry({ type: 'turn.completed', error: 'Interrupted', errorKind: 'interrupted' })
  pass(FRAME_MS)
  expect(replies()).toEqual([REPLY])
})

test("a reply that came in one piece with its stop shows whole though another chat's reply ended in between", () => {
  entry({ type: 'user.message', text: 'go' })
  pass(100)
  entry({ type: 'text.completed', text: REPLY })
  entry({ type: 'text.completed', text: 'Said elsewhere' }, 'c2')
  entry({ type: 'turn.completed', error: 'Interrupted', errorKind: 'interrupted' })
  entry({ type: 'turn.completed' }, 'c2')
  pass(FRAME_MS)
  expect(replies()).toEqual([REPLY])
})

test("a stop before any reply leaves an earlier turn's words to type out when they're said again", () => {
  entry({ type: 'user.message', text: 'go' })
  entry({ type: 'text.completed', text: REPLY })
  entry({ type: 'turn.completed' })
  entry({ type: 'user.message', text: 'again' })
  entry({ type: 'turn.completed', error: 'Interrupted', errorKind: 'interrupted' })
  pass(5000)
  entry({ type: 'user.message', text: 'once more' })
  entry({ type: 'text.completed', text: REPLY })
  entry({ type: 'turn.completed' })
  pass(FRAME_MS)
  expect(replies()[1]!.length).toBeLessThan(REPLY.length)
})

test("a finished reply types on to its end, not over, when the next one's first words come with its end", () => {
  entry({ type: 'user.message', text: 'go' })
  hear({ type: 'chat.status', chatId: 'c1', status: 'running' })
  hear({ type: 'chat.delta', chatId: 'c1', text: REPLY })
  pass(300)
  const before = typing().length
  expect(before).toBeGreaterThan(0)
  entry({ type: 'text.completed', text: REPLY })
  entry({ type: 'turn.completed' })
  entry({ type: 'user.message', text: 'and then' })
  hear({ type: 'chat.delta', chatId: 'c1', text: 'Next' })
  pass(FRAME_MS)
  const [after] = replies()
  expect(after!.length).toBeGreaterThanOrEqual(before)
  // Still its smooth ending, not a jump.
  expect(after!.length).toBeLessThan(REPLY.length)
  pass(5000)
  expect(replies()).toEqual([REPLY])
  expect(typing()).toBe('Next')
})

test("another chat's stop leaves the reply on screen typing", () => {
  entry({ type: 'user.message', text: 'go' })
  hear({ type: 'chat.delta', chatId: 'c1', text: REPLY })
  pass(300)
  entry({ type: 'turn.completed', error: 'Interrupted', errorKind: 'interrupted' }, 'c2')
  pass(FRAME_MS)
  expect(typing().length).toBeLessThan(REPLY.length)
})

const streamingRow = () => container.querySelector('.streaming')

test('a reply keeps its row and goes on typing when something is logged as it streams', () => {
  entry({ type: 'user.message', text: 'go' })
  hear({ type: 'chat.delta', chatId: 'c1', text: REPLY })
  pass(300)
  const row = streamingRow()
  const before = typing().length
  expect(before).toBeGreaterThan(0)
  for (const text of ['A note', 'Another note']) {
    entry({ type: 'extension.note', extension: 'x', text })
    pass(FRAME_MS)
    expect(container.textContent).toContain(text)
    expect(streamingRow()).toBe(row)
    expect(typing().length).toBeLessThan(REPLY.length)
  }
  expect(typing().length).toBeGreaterThan(before)
  pass(5000)
  expect(streamingRow()).toBe(row)
  expect(typing()).toBe(REPLY)
})

test("the next reply gets a row of its own, though it starts like the last one in the batch that ends it", () => {
  entry({ type: 'user.message', text: 'go' })
  hear({ type: 'chat.delta', chatId: 'c1', text: 'word0' })
  pass(300)
  const row = streamingRow()
  expect(row).not.toBeNull()
  entry({ type: 'text.completed', text: 'word0' })
  entry({ type: 'turn.completed', error: 'Interrupted', errorKind: 'interrupted' })
  entry({ type: 'user.message', text: 'and then' })
  hear({ type: 'chat.delta', chatId: 'c1', text: REPLY })
  pass(FRAME_MS)
  expect(replies()).toEqual(['word0'])
  expect(streamingRow()).not.toBeNull()
  expect(streamingRow()).not.toBe(row)
  expect(typing().length).toBeLessThan(REPLY.length)
})

test('a reply that starts in a later batch than the stop gets a row of its own', () => {
  const session = turn('go')
  pass(1000)
  const row = streamingRow()
  void session.interrupt()
  untilInterrupted()
  expect(streamingRow()).toBeNull()
  turn('and then', `Next ${REPLY}`)
  pass(100)
  expect(streamingRow()).not.toBeNull()
  expect(streamingRow()).not.toBe(row)
})
