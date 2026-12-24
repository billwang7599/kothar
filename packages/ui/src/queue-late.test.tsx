// @vitest-environment jsdom
// The queue above the message box loads late (chat.tsx). When its code can't load (the phone lost its connection first,
// or a new build replaced the files), only the queue's place says so: the chat and its message box stay.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { QueuedMessage } from '@kothar/core/shared'
import { LATE_FAILED_TEXT } from './late-failed.tsx'
import { LATE_RETRY_MS } from './late.ts'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const OFFLINE_LINE = "You're offline. Sends when you're back."
const view = (change: Partial<ChatView> = {}): ChatView => ({
  id: 'space',
  name: 'Website',
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [{ kind: 'user', text: 'An earlier message' }],
  draft: '',
  queue: [],
  ...change,
})

let root: Root
let host: HTMLDivElement
let onLine: boolean
// How many more loads of the queue's code fail, and how many were asked for.
let fails: number
let loads: number

beforeEach(() => {
  // Each test imports the chat afresh, so the queue's code isn't in yet, as at launch.
  vi.resetModules()
  localStorage.clear()
  sessionStorage.clear()
  onLine = true
  fails = 0
  loads = 0
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => onLine)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  HTMLElement.prototype.scrollTo = vi.fn()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  vi.doMock('./chat/queued-messages.tsx', async (original) => {
    loads++
    if (fails-- > 0) throw new Error('Failed to fetch dynamically imported module')
    return original()
  })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  sessionStorage.clear()
  vi.doUnmock('./chat/queued-messages.tsx')
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** The chat as main.tsx draws it, inside what catches a chat that can't be drawn. */
async function showChat(change: Partial<ChatView> = {}) {
  const { Chat } = await import('./chat.tsx')
  const { Contained } = await import('./contained.tsx')
  const chat = view(change)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <Contained key={chat.id} text="This chat couldn't be shown.">
              <Chat
                chat={chat}
                chats={[chat]}
                engines={[{ id: 'fake', name: 'Fake', enabled: true, installed: true, signedIn: true }]}
                connected
                send={() => {}}
                openSettings={() => {}}
                sidebarOpen
                toggleSidebar={() => {}}
                contextOpen={false}
                contextOverlay={false}
                toggleContext={() => {}}
                columnPx={720}
                notify={() => {}}
                workFolder={{ defaultPath: '/work', canSandbox: true }}
              />
            </Contained>
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const box = () => host.querySelector<HTMLTextAreaElement>('textarea')
const queueText = () => host.querySelector('[aria-label="Queued messages"]')?.textContent ?? ''
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label)
const times = (text: string) => host.textContent!.split(text).length - 1

function goOfflineAndSend(text: string) {
  onLine = false
  act(() => void window.dispatchEvent(new Event('offline')))
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box()!, text)
    box()!.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => void box()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
}

// A failed import takes as long as it takes, and only then starts the wait: step past the wait until `check` holds.
const settled = (check: () => void) =>
  vi.waitFor(async () => {
    await act(async () => void (await vi.advanceTimersByTimeAsync(LATE_RETRY_MS)))
    check()
  })

test('a message held offline whose queue can’t load leaves the chat and its message box; Try again shows the queue', async () => {
  fails = 2
  await showChat()
  goOfflineAndSend('Still there?')
  // Still on its way: the held message says it's waiting, rather than vanishing.
  expect(host.textContent).toContain(OFFLINE_LINE)
  await settled(() => expect(host.textContent).toContain(LATE_FAILED_TEXT))
  expect(loads).toBe(2)
  expect(host.textContent).toContain('An earlier message')
  expect(box()).not.toBeNull()
  expect(box()!.disabled).toBe(false)
  expect(host.textContent).toContain(OFFLINE_LINE)
  // In the queue's place, never a sheet over the window.
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  act(() => button('Try again')!.click())
  await settled(() => expect(queueText()).toContain('Still there?'))
  expect(host.textContent).not.toContain(LATE_FAILED_TEXT)
  // The queue's own last line says it now, once.
  expect(times(OFFLINE_LINE)).toBe(1)
})

test('a queue that fails to load once is tried again by itself, and shows', async () => {
  fails = 1
  await showChat()
  goOfflineAndSend('Still there?')
  await settled(() => expect(queueText()).toContain('Still there?'))
  expect(loads).toBe(2)
  expect(host.textContent).not.toContain(LATE_FAILED_TEXT)
  expect(box()).not.toBeNull()
})

test('a message queued behind a turn whose queue can’t load (a new build replaced the files) leaves the chat too', async () => {
  fails = 2
  const queue: QueuedMessage[] = [{ id: 'q1', text: 'And then this', byUser: true }]
  await showChat({ status: 'running', queue })
  await settled(() => expect(host.textContent).toContain(LATE_FAILED_TEXT))
  expect(host.textContent).toContain('An earlier message')
  expect(box()).not.toBeNull()
  // Not offline, so nothing says it is.
  expect(host.textContent).not.toContain(OFFLINE_LINE)
  act(() => button('Try again')!.click())
  await settled(() => expect(queueText()).toContain('And then this'))
})

test('with nothing queued the queue’s code isn’t asked for, and nothing shows in its place', async () => {
  await showChat()
  await act(async () => {})
  expect(loads).toBe(0)
  expect(queueText()).toBe('')
})
