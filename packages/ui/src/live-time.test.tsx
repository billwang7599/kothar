// @vitest-environment jsdom
// Live times tick in place: the clock writes their text, and nothing around them renders again. These count renders
// rather than time anything, so they don't depend on how fast the machine is.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { LiveTime } from './live-time.tsx'
import { InboxPopup } from './inbox-popup.tsx'
import { INBOX_ID } from './inbox.ts'
import { openPopup } from './panel-tab.ts'
import type { ChatView } from './state.ts'

// The Inbox works out its cards (inboxEntries) once per render of the popup, so its calls count the popup's renders.
const counted = vi.hoisted(() => ({ inbox: 0 }))
vi.mock('./inbox.ts', async (original) => {
  const actual = await original<typeof import('./inbox.ts')>()
  return {
    ...actual,
    inboxEntries: (...args: Parameters<typeof actual.inboxEntries>) => {
      counted.inbox++
      return actual.inboxEntries(...args)
    },
  }
})

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const START = Date.parse('2026-12-17T12:00:00.000Z')
let root: Root
let host: HTMLElement

beforeEach(() => {
  vi.useFakeTimers({ now: START })
  counted.inbox = 0
  openPopup(null)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  openPopup(null)
  vi.useRealTimers()
})

const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms))

test('a live time counts up in place while the component around it renders once', () => {
  let renders = 0
  function Row() {
    renders++
    return (
      <div>
        Running <LiveTime since={START - 3_000} data-testid="time" />
      </div>
    )
  }
  act(() => root.render(<Row />))
  const time = host.querySelector('[data-testid="time"]')!
  expect(time.textContent).toBe('3s')
  expect(time.className).toContain('tabular-nums')
  advance(9_000)
  expect(time.textContent).toBe('12s')
  advance(60_000)
  expect(time.textContent).toBe('1m 12s')
  expect(renders).toBe(1)
})

test('a live time stops ticking once its node is gone', () => {
  act(() => root.render(<LiveTime since={START} data-testid="time" />))
  expect(vi.getTimerCount()).toBe(1)
  act(() => root.render(<span />))
  expect(vi.getTimerCount()).toBe(0)
})

test('the Inbox’s “waiting” time ages without the popup rendering again', () => {
  const asked = new Date(START - 3 * 60_000).toISOString()
  const chat: ChatView = {
    id: 'a',
    name: 'Payments',
    folders: [],
    files: [],
    engine: 'fake',
    archived: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    status: 'waiting',
    items: [{ kind: 'permission', requestId: 'r1', name: 'Bash', toolKind: 'shell', summary: 'ls', input: {}, outcome: 'pending' }],
    entries: [{ type: 'permission.requested', at: asked, requestId: 'r1', name: 'Bash', kind: 'shell', summary: 'ls', input: {} } as never],
    draft: '',
    queue: [],
  }
  act(() => openPopup(INBOX_ID))
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }} reducedMotion="always">
          <Tooltip.Provider delayDuration={0}>
            <InboxPopup extensions={[]} chats={[chat]} selectedId="a" connected send={() => {}} select={() => {}} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  const waited = () => document.querySelector('[data-inbox-entry] [data-waited]')?.textContent
  // The row's short time column (inbox-popup.tsx waitedShort).
  expect(waited()).toBe('3m')
  const before = counted.inbox
  advance(2 * 60_000)
  expect(waited()).toBe('5m')
  expect(counted.inbox).toBe(before)
})
