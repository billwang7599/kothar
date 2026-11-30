// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Chat, PIN_TOP_PX } from './chat.tsx'
import type { ClientMessage } from '@kothar/core/shared'
import type { ChatView, Item } from './state.ts'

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

let resizeCallbacks: (() => void)[]
let root: Root
let container: HTMLElement

beforeEach(() => {
  END = 1300
  resizeCallbacks = []
  Object.defineProperties(HTMLElement.prototype, layout)
  HTMLElement.prototype.scrollTo = vi.fn(function (this: HTMLElement, options?: ScrollToOptions | number) {
    if (typeof options === 'object' && options.top !== undefined) this.scrollTop = options.top
  }) as HTMLElement['scrollTo']
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: (entries: ResizeObserverEntry[]) => void) {
        resizeCallbacks.push(() => callback([]))
      }
      observe() {}
      disconnect() {}
    },
  )
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  for (const key of [...Object.keys(layout), 'scrollTo']) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key]
})

function render(chat: Partial<ChatView>, send: (m: ClientMessage) => void = () => {}) {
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
              contextDefaults={{ agents: true, folders: true, files: true }}
              columnPx={720}
              setColumnPx={() => {}}
              notify={() => {}}
              workFolder={{ defaultPath: '/work', canSandbox: true }}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  list().style.paddingBottom = `${PAD_PX}px`
}

function type(text: string) {
  const area = container.querySelector('textarea')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, text)
    area.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => {
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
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
function sendWhileIdle() {
  render({ items: [USER, REPLY] })
  type('Next')
  render({ status: 'running', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }] })
  expect(list().scrollTop).toBe(SENT_TOP - PIN_TOP_PX)
}

test('a question that lands below the held message scrolls into view with its buttons', () => {
  sendWhileIdle()
  END = 1900
  render({ status: 'waiting', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }, ASKED] })
  expect(roomPx()).toBe(0)
  expect(list().scrollTop).toBe(contentPx() - VIEW_PX)
  act(() => resizeCallbacks.forEach((callback) => callback()))
  expect(list().scrollTop).toBe(contentPx() - VIEW_PX)
})

test('a question that already fits leaves the held message where it is', () => {
  sendWhileIdle()
  render({ status: 'waiting', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }, ASKED] })
  expect(list().scrollTop).toBe(SENT_TOP - PIN_TOP_PX)
  expect(jump()).toBeNull()
})

test('a user scrolled up to read stays put, and the jump button says a card is waiting', () => {
  sendWhileIdle()
  act(() => {
    list().dispatchEvent(new WheelEvent('wheel', { bubbles: true }))
    list().scrollTop = 1000
    list().dispatchEvent(new Event('scroll'))
  })
  END = 1600
  render({ status: 'waiting', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }, ASKED] })
  expect(list().scrollTop).toBe(1000)
  expect(jump()?.getAttribute('aria-label')).toBe('Scroll to the question')
})
