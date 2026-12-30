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
import { showInbox } from './inbox-shown.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const VIEW_PX = 500
let PAD_PX = 24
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

// In a chat, not on the Inbox, where a window opens.
beforeEach(() => showInbox(false))
beforeEach(() => {
  END = 1300
  PAD_PX = 24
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

test('at the very end no ↓ shows, nor its fade over the buttons, where the transcript’s padding is a phone’s', async () => {
  PAD_PX = 16
  await sendWhileIdle()
  END = 1900
  await render({ status: 'waiting', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }, ASKED] })
  runFrames()
  expect(list().scrollTop).toBe(contentPx() - VIEW_PX)
  expect(list().hasAttribute('data-jump-lane')).toBe(false)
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

const ask = (requestId: string, outcome: 'pending' | 'allowed' = 'pending'): Item => ({
  kind: 'permission', requestId, name: 'Bash', toolKind: 'shell', summary: requestId, command: requestId, input: {}, outcome,
})
const TALK: Item = { kind: 'text', text: 'Short' }
const approve = () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Approve')!
const end = () => contentPx() - VIEW_PX
/** Presses Approve as a pointer does: the press on the transcript first, then the click; Safari leaves focus alone. */
function pressApprove() {
  act(() => {
    approve().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    window.dispatchEvent(new MouseEvent('pointerup'))
    approve().click()
  })
}
const wheelTo = (top: number) =>
  act(() => {
    list().dispatchEvent(new WheelEvent('wheel', { deltaY: top - list().scrollTop, bubbles: true }))
    list().scrollTop = top
    list().dispatchEvent(new Event('scroll'))
  })

test('the next approval after one answered here scrolls into view, though the press let go of the held message', async () => {
  await sendWhileIdle()
  await render({ status: 'waiting', items: [USER, REPLY, SENT, TALK, ask('r1')] })
  expect(list().scrollTop).toBe(SENT_TOP - PIN_TOP_PX)
  pressApprove()
  await render({ status: 'running', items: [USER, REPLY, SENT, TALK, ask('r1', 'allowed')] })
  END = 1900
  await render({ status: 'waiting', items: [USER, REPLY, SENT, TALK, ask('r1', 'allowed'), ask('r2')] })
  runFrames()
  expect(list().scrollTop).toBe(end())
  // The words above it are still typing out: its buttons stay in view.
  END = 1960
  await layoutChanged()
  expect(list().scrollTop).toBe(end())
})

test('a card that fits at first is kept in view as the words above it type out', async () => {
  await sendWhileIdle()
  await render({ status: 'waiting', items: [USER, REPLY, SENT, TALK, ask('r1')] })
  expect(list().scrollTop).toBe(SENT_TOP - PIN_TOP_PX)
  END = 1900
  await layoutChanged()
  expect(list().scrollTop).toBe(end())
})

test('scrolling up to read after answering keeps the view and the keyboard where they are when the next card comes', async () => {
  await sendWhileIdle()
  await render({ status: 'waiting', items: [USER, REPLY, SENT, TALK, ask('r1')] })
  pressApprove()
  await render({ status: 'running', items: [USER, REPLY, SENT, TALK, ask('r1', 'allowed')] })
  expect(document.activeElement).toBe(container.querySelector('textarea'))
  wheelTo(900)
  END = 1900
  await render({ status: 'waiting', items: [USER, REPLY, SENT, TALK, ask('r1', 'allowed'), ask('r2')] })
  runFrames()
  expect(list().scrollTop).toBe(900)
  expect(document.activeElement).toBe(container.querySelector('textarea'))
})

test('answered while reading further up, the next card comes into view only if it comes soon', async () => {
  for (const [wait, moves] of [[1_000, true], [60_000, false]] as const) {
    END = 1300
    await sendWhileIdle()
    await render({ status: 'waiting', items: [USER, REPLY, SENT, TALK, ask('r1')] })
    wheelTo(1000)
    pressApprove()
    await render({ status: 'running', items: [USER, REPLY, SENT, TALK, ask('r1', 'allowed')] })
    now += wait
    END = 1900
    await render({ status: 'waiting', items: [USER, REPLY, SENT, TALK, ask('r1', 'allowed'), ask('r2')] })
    runFrames()
    expect(list().scrollTop, `${wait} ms later`).toBe(moves ? end() : 1000)
    act(() => root.unmount())
    root = createRoot(container)
  }
})

test('the view moved up by the answered card folding away is not read as the user scrolling up', async () => {
  await sendWhileIdle()
  END = 1900
  await render({ status: 'waiting', items: [USER, REPLY, SENT, TALK, ask('r1')] })
  expect(list().scrollTop).toBe(end())
  pressApprove()
  // The card folds: the browser clamps the view to the shorter end, and reports it only on the next frame.
  END = 1800
  list().scrollTop = end()
  await render({ status: 'running', items: [USER, REPLY, SENT, TALK, ask('r1', 'allowed')] })
  // More output is in by then.
  END = 1900
  act(() => void list().dispatchEvent(new Event('scroll')))
  await render({ status: 'waiting', items: [USER, REPLY, SENT, TALK, ask('r1', 'allowed'), ask('r2')] })
  runFrames()
  expect(list().scrollTop).toBe(end())
})
