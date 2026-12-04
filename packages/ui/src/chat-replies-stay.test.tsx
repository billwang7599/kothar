// @vitest-environment jsdom
// A reply that has finished typing out never types out again, whatever arrives, is sent or is let go of above it, and the
// streaming reply carries on into the finished one.
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ChatEntry, ClientMessage, CoreMessage } from '@kothar/core/shared'

import { Chat } from './chat.tsx'
import { initialState, reduce } from './state.ts'
import { resetReveals } from './smooth.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const at = '2026-01-01T00:00:00.000Z'
const turn = (n: number): ChatEntry[] => [
  { at, type: 'user.message', text: `question ${n}` },
  { at, type: 'tool.started', toolId: `t${n}`, name: 'Bash', kind: 'shell', summary: `t${n}`, input: {} },
  { at, type: 'tool.completed', toolId: `t${n}`, output: 'ok', isError: false },
  { at, type: 'text.completed', text: `answer ${n} is here` },
]
const ENGINES = [{ id: 'fake', enabled: true, installed: true, signedIn: true }] as never
const noop = () => {}
// One object, as the app's is, so a render doesn't redraw every motion element.
const NO_MOTION = { duration: 0 }
const DEFAULTS = { agents: true, folders: true, files: true }
const WORK = { defaultPath: '/work', canSandbox: true }

let root: Root
let container: HTMLElement
let state: ReturnType<typeof reduce>
// The reveal's clock: each frame jumps far ahead, so a reveal that runs is caught up a frame later.
let frames: FrameRequestCallback[] = []

function open(entries: ChatEntry[], status: 'idle' | 'running') {
  state = reduce(
    reduce(initialState, {
      type: 'snapshot',
      chats: [{ id: 'c1', name: 'long', folders: [], files: [], engine: 'fake', archived: false, createdAt: at, status, entries, from: 0, draft: '', queue: [] }],
    } as unknown as CoreMessage),
    { type: 'select', chatId: 'c1' },
  )
}

beforeEach(() => {
  resetReveals()
  frames = []
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  vi.stubGlobal('cancelAnimationFrame', noop)
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  mounted = false
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

// The app renders its motion and tooltip providers once, outside what re-renders (main.tsx), and the chat below them
// as its state changes: so does the test, or every motion element would redraw on each render.
const watchers = new Set<() => void>()
let version = 0
function Live() {
  useSyncExternalStore(
    (listener) => (watchers.add(listener), () => watchers.delete(listener)),
    () => version,
  )
  return (
    <Chat
      chat={state.chats[0]!}
      chats={state.chats}
      engines={ENGINES}
      connected
      send={noop as (m: ClientMessage) => void}
      openSettings={noop}
      sidebarOpen
      toggleSidebar={noop}
      contextOpen={false}
      contextOverlay={false}
      toggleContext={noop}
      contextDefaults={DEFAULTS}
      columnPx={720}
      notify={noop}
      workFolder={WORK}
    />
  )
}
let mounted = false
function render() {
  if (mounted) {
    version++
    act(() => {
      for (const listener of watchers) listener()
    })
    return
  }
  mounted = true
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={NO_MOTION}>
          <Tooltip.Provider delayDuration={0}>
            <Live />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}
const dispatch = (action: object) => {
  state = reduce(state, action as never)
  render()
}
const entry = (e: Record<string, unknown>) => dispatch({ type: 'chat.entry', chatId: 'c1', entry: { at, ...e } })
const status = (s: 'idle' | 'running') => {
  state = { ...state, chats: state.chats.map((c) => ({ ...c, status: s })) }
  render()
}
/** Runs the reveal's frames until none is asked for. */
function settle() {
  for (let i = 0; i < 20 && frames.length; i++) {
    const due = frames
    frames = []
    act(() => {
      for (const cb of due) cb(performance.now() + 60_000)
    })
  }
}
const replies = () => [...container.querySelectorAll<HTMLElement>('[data-item-kind="text"]')].map((el) => el.textContent ?? '')

describe('a reply that has finished typing out', () => {
  /** A whole turn, live: the question, a step, the reply streamed in chunks and typed out to its end. */
  function liveTurn(n: number) {
    status('running')
    entry({ type: 'user.message', text: `question ${n}` })
    entry({ type: 'tool.started', toolId: `t${n}`, name: 'Bash', kind: 'shell', summary: `t${n}`, input: {} })
    entry({ type: 'tool.completed', toolId: `t${n}`, output: 'ok', isError: false })
    dispatch({ type: 'chat.delta', chatId: 'c1', text: `answer ${n}` })
    settle()
    dispatch({ type: 'chat.delta', chatId: 'c1', text: ' is here' })
    settle()
    entry({ type: 'text.completed', text: `answer ${n} is here` })
    entry({ type: 'turn.completed' })
    status('idle')
    settle()
  }
  const allWhole = () => {
    for (const text of replies()) expect(text).toMatch(/answer \d+ is here/)
  }

  test('never types out again as older messages are let go of above it, or as the next turn runs', () => {
    open([], 'idle')
    render()
    for (let n = 0; n < 8; n++) liveTurn(n)
    expect(replies()).toHaveLength(8)
    allWhole()
    // The view lets go of the first three turns (five log entries each), far above (chat/transcript-window.ts).
    dispatch({ type: 'chat.unload', chatId: 'c1', from: 0, to: 15 })
    expect(replies()).toHaveLength(5)
    allWhole()
    // The user sends, and the next turn streams in.
    status('running')
    entry({ type: 'user.message', text: 'question 8' })
    allWhole()
    entry({ type: 'tool.started', toolId: 't8', name: 'Bash', kind: 'shell', summary: 't8', input: {} })
    allWhole()
    dispatch({ type: 'chat.delta', chatId: 'c1', text: 'answer 8' })
    allWhole()
    entry({ type: 'text.completed', text: 'answer 8 is here' })
    // Every reply but the newest is whole the moment it's drawn.
    for (const text of replies().slice(0, -1)) expect(text).toMatch(/answer \d+ is here/)
    settle()
    allWhole()
    // More is let go of, with the newest reply still there.
    dispatch({ type: 'chat.unload', chatId: 'c1', from: 15, to: 25 })
    expect(replies()).toHaveLength(4)
    allWhole()
  })

  test('the streaming reply carries on from where it was once it finishes, without starting over', () => {
    open(Array.from({ length: 3 }, (_, n) => turn(n)).flat(), 'running')
    render()
    entry({ type: 'user.message', text: 'question 3' })
    dispatch({ type: 'chat.delta', chatId: 'c1', text: 'answer 3' })
    settle()
    // A note logged mid-reply (an extension's card) moves where the reply will land in the log.
    entry({ type: 'extension.note', extension: 'memory', text: 'Saved to memory' })
    dispatch({ type: 'chat.delta', chatId: 'c1', text: ' is here' })
    expect(container.textContent).toContain('answer 3')
    settle()
    entry({ type: 'text.completed', text: 'answer 3 is here' })
    expect(replies().at(-1)).toMatch(/answer 3 is here/)
  })
})
