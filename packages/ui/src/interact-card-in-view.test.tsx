// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Chat, PIN_TOP_PX } from './chat.tsx'
import type { ClientMessage } from '@kothar/core/shared'
import type { ChatView, Item } from './state.ts'
import { stubResizeObserver } from './test-layout.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const VIEW_PX = 500
const PAD_PX = 24
const SENT_TOP = 1200
let END = 1300
/** The transcript's own height, past its padding; the list's scrollHeight adds the room under it. */
const contentPx = () => END + PAD_PX

const room = () => container.querySelector<HTMLElement>('[data-room]')!
const roomPx = () => parseFloat(room().style.height || '0')
const list = () => container.querySelector<HTMLElement>('main .overflow-y-auto')!
const tops = new WeakMap<Element, number>()
const isSent = (el: HTMLElement) => el.dataset.itemKind === 'user' && !!el.textContent?.includes('Next')
const isLast = (el: HTMLElement) => !!el.parentElement?.getAttribute('role') && el === el.parentElement.lastElementChild
const layout = {
  scrollHeight: { configurable: true, get: () => contentPx() + roomPx() },
  clientHeight: { configurable: true, get: () => VIEW_PX },
  offsetTop: {
    configurable: true,
    get(this: HTMLElement) {
      return isSent(this) ? SENT_TOP : isLast(this) ? END - 50 : 0
    },
  },
  offsetHeight: {
    configurable: true,
    get(this: HTMLElement) {
      return isLast(this) ? 50 : 0
    },
  },
  scrollTop: {
    configurable: true,
    get(this: Element) {
      return tops.get(this) ?? 0
    },
    set(this: HTMLElement, top: number) {
      tops.set(this, Math.max(0, Math.min(top, this.scrollHeight - VIEW_PX)))
    },
  },
}

/** Animation frames asked for and not run yet, and the clock they run on (performance.now). */
const frames = new Map<number, FrameRequestCallback>()
let frameId = 0
let now = 0
/** Runs animation frames 16 ms apart until none is asked for (the glide to the sent message landed). */
function runFrames(times = 60) {
  for (let i = 0; i < times && frames.size; i++) {
    now += 16
    const due = [...frames.values()]
    frames.clear()
    act(() => due.forEach((run) => run(now)))
  }
}

let layoutChanged: () => Promise<void>
let root: Root
let container: HTMLElement

beforeEach(() => {
  END = 1300
  frames.clear()
  now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => (frames.set(++frameId, run), frameId))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  Object.defineProperties(HTMLElement.prototype, layout)
  HTMLElement.prototype.scrollTo = vi.fn(function (this: HTMLElement, options?: ScrollToOptions | number) {
    if (typeof options === 'object' && options.top !== undefined) this.scrollTop = options.top
  }) as HTMLElement['scrollTo']
  layoutChanged = stubResizeObserver()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const key of [...Object.keys(layout), 'scrollTo']) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key]
})

async function render(chat: Partial<ChatView>, send: (m: ClientMessage) => void = () => {}) {
  const view: ChatView = {
    id: 'c1',
    name: 'demo',
    folders: [],
    files: [],
    engine: 'fake',
    archived: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    status: 'idle',
    items: [],
    draft: '',
    queue: [],
    ...chat,
  }
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <Chat
              chat={view}
              chats={[view]}
              engines={[{ id: 'fake', enabled: true, installed: true, signedIn: true }]}
              connected
              send={send}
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
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  list().style.paddingBottom = `${PAD_PX}px`
  await layoutChanged()
}

async function type(text: string) {
  const area = container.querySelector('textarea')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, text)
    area.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => {
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  await layoutChanged()
}

const USER: Item = { kind: 'user', text: 'Hi' }
const REPLY: Item = { kind: 'text', text: 'Hello' }
const SENT: Item = { kind: 'user', text: 'Next' }
const ASKED: Item = {
  kind: 'question',
  requestId: 'q1',
  outcome: 'pending',
  questions: [{ header: 'Storage', question: 'Where should the cart live?', multiSelect: false, options: [{ label: 'Local storage', description: '' }, { label: 'Server session', description: '' }] }],
}
const jump = () => container.querySelector<HTMLElement>('[data-asking]')

/** Sends "Next" while idle, so it's held at the top while its reply runs. */
async function sendWhileIdle() {
  await render({ items: [USER, REPLY] })
  await type('Next')
  await render({ status: 'running', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }] })
  runFrames()
  expect(list().scrollTop).toBe(SENT_TOP - PIN_TOP_PX)
}

test('a question that lands below the held message scrolls into view with its buttons', async () => {
  await sendWhileIdle()
  END = 1900
  await render({ status: 'waiting', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }, ASKED] })
  expect(roomPx()).toBe(0)
  expect(list().scrollTop).toBe(contentPx() - VIEW_PX)
  await layoutChanged()
  expect(list().scrollTop).toBe(contentPx() - VIEW_PX)
})

test('a question that already fits leaves the held message where it is', async () => {
  await sendWhileIdle()
  await render({ status: 'waiting', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }, ASKED] })
  expect(list().scrollTop).toBe(SENT_TOP - PIN_TOP_PX)
  // The question's row is followed once it's laid out (the layout render() ends with): the button the glide's room
  // showed goes then, its fade out finishing a moment later.
  await act(async () => {})
  expect(jump()).toBeNull()
})

test('a user scrolled up to read stays put, and the jump button says a card is waiting', async () => {
  await sendWhileIdle()
  act(() => {
    list().dispatchEvent(new WheelEvent('wheel', { bubbles: true }))
    list().scrollTop = 1000
    list().dispatchEvent(new Event('scroll'))
  })
  END = 1600
  await render({ status: 'waiting', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }, ASKED] })
  expect(list().scrollTop).toBe(1000)
  expect(jump()?.getAttribute('aria-label')).toBe('Scroll to the question')
})
