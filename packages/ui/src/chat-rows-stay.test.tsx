// @vitest-environment jsdom
// What stays put in a long chat while it runs: a keystroke in the message box and a streamed chunk redraw no row of the
// transcript, and a new step, a sent message or a turn starting or ending redraws only the rows it changes.
import { act, memo, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ChatEntry, ClientMessage, CoreMessage } from '@kothar/core/shared'

// Each transcript row drawn, by what it shows.
const drawn: string[] = []
vi.mock('./chat/transcript-items.tsx', async (original) => {
  const mod = await original<typeof import('./chat/transcript-items.tsx')>()
  const Real = mod.ItemView
  const Counted = (props: Parameters<typeof Real>[0]) => {
    drawn.push(`${props.item.kind}@${props.at}`)
    return <Real {...props} />
  }
  // Memoized as the real row is, so only a row that does draw counts.
  return { ...mod, ItemView: memo(Counted, mod.sameRow) }
})
const { Chat } = await import('./chat.tsx')
const { initialState, reduce } = await import('./state.ts')
const { resetReveals } = await import('./smooth.ts')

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
      accounts: [],
    } as unknown as CoreMessage),
    { type: 'select', chatId: 'c1' },
  )
}

beforeEach(() => {
  resetReveals()
  drawn.length = 0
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
      accounts={state.accounts[0]}
      connected
      send={noop as (m: ClientMessage) => void}
      openSettings={noop}
      sidebarOpen
      toggleSidebar={noop}
      contextOpen={false}
      contextOverlay={false}
      toggleContext={noop}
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
describe('a keystroke and a streamed chunk', () => {
  test('redraw no row of the transcript', () => {
    open(Array.from({ length: 40 }, (_, n) => turn(n)).flat(), 'running')
    render()
    const box = container.querySelector<HTMLTextAreaElement>('textarea')!
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    drawn.length = 0
    for (const value of ['h', 'he', 'hel', 'hell', 'hello']) {
      act(() => {
        set.call(box, value)
        box.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    dispatch({ type: 'chat.delta', chatId: 'c1', text: 'Some' })
    dispatch({ type: 'chat.delta', chatId: 'c1', text: ' more' })
    expect(drawn).toEqual([])
  })
})

describe('the usage limits moving during a turn', () => {
  test('moves the meter and redraws no row of the transcript', () => {
    open(Array.from({ length: 40 }, (_, n) => turn(n)).flat(), 'running')
    const used = (usedFraction: number) =>
      dispatch({ type: 'accounts.updated', accounts: { engine: 'fake', active: 'a', apiKeys: false, accounts: [{ id: 'a', kind: 'login', limits: { at, windows: [{ kind: 'short', usedFraction }] } }] } })
    used(0.04)
    const percent = () => container.querySelector('[data-usage-percent]')?.textContent
    expect(percent()).toBe('4%')
    drawn.length = 0
    used(0.05)
    expect(percent()).toBe('5%')
    expect(drawn).toEqual([])
  })
})

describe('a new step or message', () => {
  test('redraws only the rows it changes, however long the chat', () => {
    open(Array.from({ length: 40 }, (_, n) => turn(n)).flat(), 'running')
    render()
    drawn.length = 0
    entry({ type: 'tool.started', toolId: 'z', name: 'Bash', kind: 'shell', summary: 'z', input: {} })
    // The new step, and at most the one before it, whose place as the newest changed.
    expect(drawn.length).toBeLessThanOrEqual(2)
    drawn.length = 0
    entry({ type: 'tool.completed', toolId: 'z', output: 'ok', isError: false })
    expect(drawn.length).toBeLessThanOrEqual(2)
    drawn.length = 0
    entry({ type: 'text.completed', text: 'the reply' })
    expect(drawn.length).toBeLessThanOrEqual(3)
  })

  test('sending, and the turn starting and ending, redraw only the newest rows', () => {
    open(Array.from({ length: 40 }, (_, n) => turn(n)).flat(), 'idle')
    render()
    drawn.length = 0
    status('running')
    entry({ type: 'user.message', text: 'question 40' })
    entry({ type: 'turn.completed' })
    status('idle')
    // The newest turn's rows (the last reply loses its place as the last word, then the new message), not all 120.
    expect(drawn.length).toBeLessThanOrEqual(12)
  })

  test("a message's Edit still waits for the chat to stop, though the message didn't redraw when it started", () => {
    open(Array.from({ length: 3 }, (_, n) => turn(n)).flat(), 'idle')
    render()
    status('running')
    const more = container.querySelectorAll('[aria-label="More for this message"]')[0]!
    act(() => (more as HTMLElement).click())
    const edit = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((i) => i.textContent === 'Edit')!
    expect(edit.getAttribute('aria-disabled')).toBe('true')
  })

  test('the streaming reply starts without redrawing the rows above it', () => {
    open(Array.from({ length: 40 }, (_, n) => turn(n)).flat(), 'running')
    render()
    drawn.length = 0
    dispatch({ type: 'chat.delta', chatId: 'c1', text: 'First words' })
    expect(drawn).toEqual([])
  })
})
