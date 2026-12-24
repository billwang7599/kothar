// @vitest-environment jsdom
// One saved message of a shape the window can't draw shows a short notice in its place; every other row and the message
// box stay (contained.tsx in chat.tsx's TranscriptRow). Kothar reopens the last chat at launch, so without this one bad
// message blanked the whole window on every start. And a late part of the sidebar whose code fails to load says so in
// its place, with Try again, rather than taking the window down (late.ts).
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ChatEntry, ClientMessage, CoreMessage } from '@kothar/core/shared'

// The Computers section's code, gone after a build swap (late.ts explains why).
vi.mock('./computers/section.tsx', () => {
  throw new TypeError('Failed to fetch dynamically imported module')
})

const { Chat } = await import('./chat.tsx')
const { initialState, reduce } = await import('./state.ts')
const { resetReveals } = await import('./smooth.ts')
const { SidebarFooter } = await import('./sidebar.tsx')
const { LATE_RETRY_MS } = await import('./late.ts')

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const at = '2026-01-01T00:00:00.000Z'
const turn: ChatEntry[] = [
  { at, type: 'user.message', text: 'question 1' },
  { at, type: 'tool.started', toolId: 't1', name: 'Bash', kind: 'shell', summary: 'ls', input: {} },
  { at, type: 'tool.completed', toolId: 't1', output: 'ok', isError: false },
  { at, type: 'text.completed', text: 'answer 1 is here' },
]
const after: ChatEntry[] = [
  { at, type: 'user.message', text: 'question 2' },
  { at, type: 'text.completed', text: 'answer 2 is here' },
]
const ENGINES = [{ id: 'fake', enabled: true, installed: true, signedIn: true }] as never
const noop = () => {}
const NO_MOTION = { duration: 0 }
const WORK = { defaultPath: '/work', canSandbox: true }

let root: Root
let container: HTMLElement
beforeEach(() => {
  resetReveals()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', noop)
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const inApp = (children: React.ReactNode) => (
  <LazyMotion features={domAnimation} strict>
    <MotionConfig transition={NO_MOTION}>
      <Tooltip.Provider delayDuration={0}>{children}</Tooltip.Provider>
    </MotionConfig>
  </LazyMotion>
)

function openChat(entries: unknown[]) {
  const state = reduce(
    reduce(initialState, {
      type: 'snapshot',
      chats: [{ id: 'c1', name: 'long', folders: [], files: [], engine: 'fake', archived: false, createdAt: at, status: 'idle', entries, from: 0, draft: '', queue: [] }],
    } as unknown as CoreMessage),
    { type: 'select', chatId: 'c1' },
  )
  function Live() {
    useSyncExternalStore(() => noop, () => 0)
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
        columnPx={720}
        notify={noop}
        workFolder={WORK}
      />
    )
  }
  act(() => root.render(inApp(<Live />)))
}

describe('a saved message of a shape the window can\'t draw', () => {
  const shapes: [string, unknown][] = [
    ['a reply whose text is null', { at, type: 'text.completed', text: null }],
    ['a message with no text', { at, type: 'user.message' }],
    ['a tool call with no input and no name', { at, type: 'tool.started', toolId: 'x', kind: 'shell', input: null }],
  ]
  test.each(shapes)('%s: the notice shows in its place, and every other row and the message box stay', (_, bad) => {
    openChat([...turn, bad, ...after])
    expect(container.textContent).toContain("This message couldn't be shown.")
    expect(container.textContent).toContain('question 1')
    expect(container.textContent).toContain('answer 1 is here')
    expect(container.textContent).toContain('question 2')
    expect(container.textContent).toContain('answer 2 is here')
    expect(container.querySelector('textarea')).not.toBeNull()
  })
})

test("the sidebar's Computers section whose code fails to load says so in its place, with Try again; Settings stays", async () => {
  vi.useFakeTimers()
  localStorage.setItem('kothar.computers', '1')
  vi.stubGlobal('kothar', { servers: {} })
  try {
    act(() => root.render(inApp(<SidebarFooter openSettings={noop} />)))
    // The one quiet retry, then the notice.
    await act(async () => void (await vi.advanceTimersByTimeAsync(LATE_RETRY_MS)))
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)))
    expect(container.querySelector('[data-late-failed]')?.textContent).toContain("didn't load")
    expect(Array.from(container.querySelectorAll('button')).some((b) => b.textContent === 'Try again')).toBe(true)
    expect(container.querySelector('[data-settings-row]')).not.toBeNull()
  } finally {
    localStorage.removeItem('kothar.computers')
    vi.useRealTimers()
  }
})
