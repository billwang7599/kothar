// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Chat } from './chat.tsx'
import type { ChatView, Item } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// Scrolling while a reply streams: a small step up must let go of the bottom, so the next delta doesn't pull it back.
const VIEW_PX = 500
/** The transcript grows by this much per streamed delta. */
const DELTA_PX = 40
let contentPx = 2000

const list = () => container.querySelector<HTMLElement>('main .overflow-y-auto')!
const tops = new WeakMap<Element, number>()
const layout = {
  scrollHeight: { configurable: true, get: () => contentPx },
  clientHeight: { configurable: true, get: () => VIEW_PX },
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
const bottom = () => contentPx - VIEW_PX

let root: Root
let container: HTMLElement

beforeEach(() => {
  contentPx = 2000
  Object.defineProperties(HTMLElement.prototype, layout)
  HTMLElement.prototype.scrollTo = vi.fn(function (this: HTMLElement, options?: ScrollToOptions | number) {
    if (typeof options === 'object' && options.top !== undefined) this.scrollTop = options.top
  }) as HTMLElement['scrollTo']
  vi.stubGlobal(
    'ResizeObserver',
    class {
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

const USER: Item = { kind: 'user', text: 'Walk me through the parser' }
let words = ''

function render(items: Item[]) {
  const view: ChatView = {
    id: 'c1',
    name: 'demo',
    folders: [],
    files: [],
    engine: 'fake',
    archived: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    status: 'running',
    items,
    draft: '',
    queue: [],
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
              send={() => {}}
              openSettings={() => {}}
              sidebarOpen
              toggleSidebar={() => {}}
              contextOpen={false}
              contextOverlay={false}
              toggleContext={() => {}}
              contextDefaults={{ agents: true, folders: true, files: true }}
              columnPx={720}
              notify={() => {}}
              workFolder={{ defaultPath: '/work', canSandbox: true }}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

/** One more streamed word: the transcript grows and the view renders it. */
function delta() {
  words += 'word '
  contentPx += DELTA_PX
  render([USER, { kind: 'text', text: words }])
}

/** The user scrolls by px (negative is up): a wheel event when it's a wheel, then the scroll it makes. */
function scrollBy(px: number, wheel = true) {
  act(() => {
    if (wheel) list().dispatchEvent(new WheelEvent('wheel', { deltaY: px, bubbles: true }))
    list().scrollTop += px
    list().dispatchEvent(new Event('scroll'))
  })
}

function streamAtBottom() {
  words = ''
  render([USER])
  delta()
  expect(list().scrollTop).toBe(bottom())
}

test('at the bottom, the view follows the stream', () => {
  streamAtBottom()
  for (let i = 0; i < 5; i++) delta()
  expect(list().scrollTop).toBe(bottom())
})

test('a small trackpad step up while it streams stays where the user put it', () => {
  streamAtBottom()
  scrollBy(-6)
  const top = list().scrollTop
  expect(top).toBe(bottom() - 6)
  for (let i = 0; i < 5; i++) delta()
  expect(list().scrollTop).toBe(top)
  // More small steps keep going up; nothing pulls them back.
  for (let i = 0; i < 4; i++) {
    scrollBy(-4)
    delta()
  }
  expect(list().scrollTop).toBe(top - 16)
})

test('a step up without a wheel (a dragged scrollbar or a key) lets go too', () => {
  streamAtBottom()
  scrollBy(-8, false)
  const top = list().scrollTop
  for (let i = 0; i < 5; i++) delta()
  expect(list().scrollTop).toBe(top)
})

test('scrolling back down to the bottom follows the stream again', () => {
  streamAtBottom()
  scrollBy(-200)
  delta()
  scrollBy(200 + DELTA_PX)
  expect(list().scrollTop).toBe(bottom())
  for (let i = 0; i < 3; i++) delta()
  expect(list().scrollTop).toBe(bottom())
})
