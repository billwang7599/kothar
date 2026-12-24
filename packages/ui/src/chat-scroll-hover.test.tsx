// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Chat } from './chat.tsx'
import type { ChatView, Item } from './state.ts'
import { stubResizeObserver } from './test-layout.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// Rows ignore a still pointer while the transcript scrolls (chat.tsx holdHover), and take it back for a move, a press
// or a click right as the scroll stops.
const VIEW_PX = 500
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

let root: Root
let layoutChanged: () => Promise<void>
let container: HTMLElement

beforeEach(() => {
  contentPx = 2000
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
  for (const key of [...Object.keys(layout), 'scrollTo']) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key]
})

const USER: Item = { kind: 'user', text: 'Walk me through the parser' }

async function render(items: Item[], status: ChatView['status'] = 'running', layout = true) {
  const view: ChatView = {
    id: 'c1',
    name: 'demo',
    folders: [],
    files: [],
    engine: 'fake',
    archived: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    status,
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
              columnPx={720}
              notify={() => {}}
              workFolder={{ defaultPath: '/work', canSandbox: true }}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  if (layout) await layoutChanged()
}

const feed = () => container.querySelector<HTMLElement>('[role="feed"]')!
const shield = () => container.querySelector<HTMLElement>('[data-hover-shield]')!
const scrolling = () => shield().style.pointerEvents === 'auto'
function scroll(px = -100) {
  act(() => {
    list().scrollTop += px
    list().dispatchEvent(new Event('scroll'))
  })
}
function pointer(type: string, target: Element, init: { x?: number; y?: number; moved?: boolean } = {}) {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: init.x ?? 0, clientY: init.y ?? 0 })
  Object.defineProperties(e, { movementX: { value: init.moved ? 3 : 0 }, movementY: { value: 0 } })
  act(() => void target.dispatchEvent(e))
}
const items: Item[] = [USER, { kind: 'text', text: 'An answer' }]

test('a scroll under a still pointer makes the rows ignore it until shortly after the scroll stops', async () => {
  await render(items, 'idle')
  list().style.padding = '24px'
  expect(scrolling()).toBe(false)
  scroll()
  expect(scrolling()).toBe(true)
  // Over the view inside its padding, and no room to scroll into: as tall as that, and as much taken back below.
  expect(shield().style.height).toBe(`${500 - 48}px`)
  expect(shield().style.marginBottom).toBe(`-${500 - 48}px`)
  await vi.waitFor(() => expect(scrolling()).toBe(false))
})

test('moving the pointer gives the rows it back at once, and a scroll just after leaves them alone', async () => {
  await render(items, 'idle')
  scroll()
  pointer('pointermove', list(), { moved: true })
  expect(scrolling()).toBe(false)
  scroll()
  expect(scrolling()).toBe(false)
})

test("a move the browser makes up for what slid under the pointer doesn't count as the pointer moving", async () => {
  await render(items, 'idle')
  scroll()
  pointer('pointermove', list())
  expect(scrolling()).toBe(true)
})

test('while a button is down (a selection being dragged) the rows keep the pointer through any scroll', async () => {
  await render(items, 'idle')
  pointer('pointerdown', feed())
  scroll()
  expect(scrolling()).toBe(false)
  pointer('pointerup', feed())
  scroll()
  expect(scrolling()).toBe(true)
})

test('a click as the scroll stops, which landed on the transcript itself, reaches the row under the pointer', async () => {
  await render(items, 'idle')
  const row = feed().querySelector<HTMLElement>('[data-part]')!
  const onClick = vi.fn()
  row.addEventListener('click', onClick)
  const at = vi.fn(() => row)
  document.elementFromPoint = at
  scroll()
  pointer('pointerdown', shield(), { x: 40, y: 60 })
  expect(scrolling()).toBe(false)
  pointer('pointerup', list(), { x: 40, y: 60 })
  pointer('click', list(), { x: 40, y: 60 })
  expect(at).toHaveBeenCalledWith(40, 60)
  expect(onClick).toHaveBeenCalledTimes(1)
  expect(onClick.mock.calls[0]![0]).toMatchObject({ clientX: 40, clientY: 60 })
  // A click with nothing passed over goes nowhere else.
  pointer('pointerdown', list())
  pointer('click', list())
  expect(onClick).toHaveBeenCalledTimes(1)
})

test('a sideways swipe over a code block as the scroll stops scrolls the code block, for the rest of the swipe', async () => {
  await render(items, 'idle')
  const row = feed().querySelector<HTMLElement>('[data-part]')!
  const code = row.appendChild(document.createElement('pre'))
  const inner = code.appendChild(document.createElement('span'))
  Object.defineProperties(code, { scrollWidth: { value: 900 }, clientWidth: { value: 300 } })
  document.elementFromPoint = vi.fn(() => inner)
  const swipe = (dx: number, dy = 0) => act(() => void shield().dispatchEvent(new WheelEvent('wheel', { deltaX: dx, deltaY: dy, bubbles: true, clientX: 50, clientY: 50 })))
  // Rows taking the pointer: the browser sends the swipe to the code block itself, so nothing is passed on.
  act(() => void code.dispatchEvent(new WheelEvent('wheel', { deltaX: 30, bubbles: true })))
  expect(code.scrollLeft).toBe(0)
  scroll()
  swipe(30)
  expect(scrolling()).toBe(false)
  expect(code.scrollLeft).toBe(30)
  swipe(20)
  expect(code.scrollLeft).toBe(50)
  // A step down isn't sideways.
  swipe(5, 40)
  expect(code.scrollLeft).toBe(50)
})

test('the view going away mid-scroll leaves no timer behind to fire into it', async () => {
  await render(items, 'idle')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    scroll()
    expect(scrolling()).toBe(true)
    expect(vi.getTimerCount()).toBe(1)
    act(() => root.unmount())
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
    root = createRoot(container)
  }
})

test('the view going away while a button is down removes the window listeners the press added', async () => {
  await render(items, 'idle')
  const added = vi.spyOn(window, 'addEventListener')
  const removed = vi.spyOn(window, 'removeEventListener')
  try {
    pointer('pointerdown', feed())
    const up = added.mock.calls.find(([type]) => type === 'pointerup')?.[1]
    expect(up).toBeTypeOf('function')
    act(() => root.unmount())
    expect(removed).toHaveBeenCalledWith('pointerup', up, true)
    expect(removed).toHaveBeenCalledWith('pointercancel', up, true)
  } finally {
    added.mockRestore()
    removed.mockRestore()
    root = createRoot(container)
  }
})
