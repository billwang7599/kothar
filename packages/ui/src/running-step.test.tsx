// @vitest-environment jsdom
// A running step says how long it has run, ticking in place, and its name carries the Working… shimmer. The time is
// checked by counting renders of the row, not by timing anything.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Chat } from './chat.tsx'
import type { ChatView, Item } from './state.ts'

// Every tool row works out its label (toolLabel) as it renders, so its calls count tool-row renders.
const counted = vi.hoisted(() => ({ rows: 0 }))
vi.mock('./tool-labels.ts', async (original) => {
  const actual = await original<typeof import('./tool-labels.ts')>()
  return {
    ...actual,
    toolLabel: (...args: Parameters<typeof actual.toolLabel>) => {
      counted.rows++
      return actual.toolLabel(...args)
    },
  }
})

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const START = Date.parse('2026-12-17T12:00:00.000Z')
let root: Root
let container: HTMLElement

beforeEach(() => {
  // Only the clock's interval and the date: the chat's own timers and Motion run as usual.
  vi.useFakeTimers({ now: START, toFake: ['setInterval', 'clearInterval', 'Date'] })
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  HTMLElement.prototype.scrollTo = vi.fn()
  HTMLElement.prototype.scrollIntoView = vi.fn()
  counted.rows = 0
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function render(items: Item[], status: ChatView['status'] = 'running') {
  const view: ChatView = {
    id: 'c1', name: 'billing-api', folders: [], files: [], engine: 'fake', archived: false,
    createdAt: '2026-01-01T00:00:00.000Z', status, items, draft: '', queue: [],
  }
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <Chat
              chat={view} chats={[view]} engines={[{ id: 'fake', enabled: true, installed: true, signedIn: true }]}
              connected send={() => {}} openSettings={() => {}} sidebarOpen toggleSidebar={() => {}}
              contextOpen={false} contextOverlay={false} toggleContext={() => {}} columnPx={720} notify={() => {}}
              workFolder={{ defaultPath: '/work', canSandbox: true }}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const USER: Item = { kind: 'user', text: 'Check the scroll too.' }
const running = (since?: number): Item => ({
  kind: 'tool', toolId: 't1', name: 'Bash', toolKind: 'shell', summary: 'npm run bench:scroll', state: 'running', output: '',
  ...(since !== undefined && { since }),
})
const time = () => container.querySelector('[data-running-time]')

test('a running step’s time counts from its start and ticks without its row rendering again', () => {
  render([USER, running(START - 12_000)])
  expect(time()!.textContent).toBe('Running for 12s')
  const rows = counted.rows
  act(() => void vi.advanceTimersByTime(5_000))
  expect(time()!.textContent).toBe('Running for 17s')
  act(() => void vi.advanceTimersByTime(60_000))
  expect(time()!.textContent).toBe('Running for 1m 17s')
  expect(counted.rows).toBe(rows)
})

test('a running step with no start of its own counts from when the window first saw it', () => {
  render([USER, running()])
  expect(time()!.textContent).toBe('Running for 0s')
  act(() => void vi.advanceTimersByTime(3_000))
  render([USER, running()])
  expect(time()!.textContent).toBe('Running for 3s')
})

test('the running step’s name shimmers; once it’s done the time and the shimmer go', () => {
  render([USER, running(START)])
  const name = [...container.querySelectorAll('span')].find((s) => s.textContent === 'Bash')!
  expect(name.className).toContain('shimmer')
  render([USER, { ...running(START), state: 'done', output: 'ok' } as Item], 'idle')
  expect(time()).toBeNull()
  expect([...container.querySelectorAll('span')].find((s) => s.textContent === 'Bash')!.className).not.toContain('shimmer')
})

test('while it thinks, the row shows its newest line beside Thinking…; once over, just Thought', () => {
  const thinking = (text: string): Item => ({ kind: 'thinking', text })
  render([USER, thinking('**Reading the code**\nFirst the handler.')])
  expect(container.querySelector('[data-thought-line]')!.textContent).toBe('Reading the code')
  render([USER, thinking('**Reading the code**\nFirst the handler.\n\n**Planning the fix**\nThen')])
  expect(container.querySelector('[data-thought-line]')!.textContent).toBe('Planning the fix')
  render([USER, thinking('**Planning the fix**\nThen'), { kind: 'text', text: 'Done.' }], 'idle')
  expect(container.querySelector('[data-thought-line]')).toBeNull()
})
