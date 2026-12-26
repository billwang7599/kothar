// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Chat } from './chat.tsx'
import type { ChatView, Item } from './state.ts'
import { forgetHeights } from './chat/row-heights.ts'
import { stubResizeObserver } from './test-layout.ts'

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
let words = ''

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

/** One more streamed word: the transcript grows and the view renders it. */
async function delta() {
  words += 'word '
  contentPx += DELTA_PX
  await render([USER, { kind: 'text', text: words }])
}

/** The user scrolls by px (negative is up): a wheel event when it's a wheel, then the scroll it makes. */
function scrollBy(px: number, wheel = true) {
  act(() => {
    if (wheel) list().dispatchEvent(new WheelEvent('wheel', { deltaY: px, bubbles: true }))
    list().scrollTop += px
    list().dispatchEvent(new Event('scroll'))
  })
}

async function streamAtBottom() {
  words = ''
  await render([USER])
  await delta()
  expect(list().scrollTop).toBe(bottom())
}

test('at the bottom, the view follows the stream', async () => {
  await streamAtBottom()
  for (let i = 0; i < 5; i++) await delta()
  expect(list().scrollTop).toBe(bottom())
})

test('a small trackpad step up while it streams stays where the user put it', async () => {
  await streamAtBottom()
  scrollBy(-6)
  const top = list().scrollTop
  expect(top).toBe(bottom() - 6)
  for (let i = 0; i < 5; i++) await delta()
  expect(list().scrollTop).toBe(top)
  // More small steps keep going up; nothing pulls them back.
  for (let i = 0; i < 4; i++) {
    scrollBy(-4)
    await delta()
  }
  expect(list().scrollTop).toBe(top - 16)
})

test('a step up without a wheel (a dragged scrollbar or a key) lets go too', async () => {
  await streamAtBottom()
  scrollBy(-8, false)
  const top = list().scrollTop
  for (let i = 0; i < 5; i++) await delta()
  expect(list().scrollTop).toBe(top)
})

/** A key pressed on the transcript (or on `on` in it), or a wheel step up; the browser scrolls for it later. */
const pushUp = (how: string, on: HTMLElement = list()) =>
  act(() => {
    const [key = '', shiftKey] = how === 'Shift+Space' ? [' ', true] : [how, false]
    on.dispatchEvent(how === 'wheel' ? new WheelEvent('wheel', { deltaY: -100, bubbles: true }) : new KeyboardEvent('keydown', { key, shiftKey, bubbles: true }))
  })
/** The browser reports the view at top. */
const reports = (top: number) =>
  act(() => {
    list().scrollTop = top
    list().dispatchEvent(new Event('scroll'))
  })

test.each(['Home', 'PageUp', 'ArrowUp', 'Shift+Space', 'wheel'])('%s while it streams: output before its scroll, or after a first step of a pixel (Safari), never pulls the view back', async (how) => {
  await streamAtBottom()
  const top = list().scrollTop
  pushUp(how)
  // The scroll Kothar's last follow made is only reported now, then a line comes in.
  reports(top)
  await delta()
  expect(list().scrollTop).toBe(top)
  // The transcript is as long as the view goes again, and the scroll eases in: a pixel, then the rest.
  contentPx -= DELTA_PX
  reports(top - 1)
  await delta()
  expect(list().scrollTop).toBe(top - 1)
  reports(top - 60)
  await delta()
  expect(list().scrollTop).toBe(top - 60)
  // What's below getting shorter clamps the view to the end: still not the user coming back to it.
  contentPx = top - 80 + VIEW_PX
  reports(top - 80)
  await delta()
  expect(list().scrollTop).toBe(top - 80)
  // Back down at the end, it follows again.
  scrollBy(200)
  await delta()
  expect(list().scrollTop).toBe(bottom())
})

test('an up key that goes to a field in the transcript, not to the view, keeps following', async () => {
  await streamAtBottom()
  pushUp('ArrowUp', list().firstElementChild!.appendChild(document.createElement('textarea')))
  await delta()
  expect(list().scrollTop).toBe(bottom())
})

test('scrolling back down to the bottom follows the stream again', async () => {
  await streamAtBottom()
  scrollBy(-200)
  await delta()
  scrollBy(200 + DELTA_PX)
  expect(list().scrollTop).toBe(bottom())
  for (let i = 0; i < 3; i++) await delta()
  expect(list().scrollTop).toBe(bottom())
})

test('at the bottom, a moment of shorter content between renders never leaves the view low for a frame', async () => {
  // A reply's end trades its Working… row for its own foot, the transcript 26 px shorter for a moment. Rows coming and
  // going are followed after the next layout, never straight after React's commit, so nothing reads the layout in
  // between and the scroll isn't clamped there (it was, when following ran on the commit). By the time the frame is
  // laid out the height is back, so no resize is reported.
  await streamAtBottom()
  for (let i = 0; i < 3; i++) await delta()
  const end = bottom()
  for (let frame = 0; frame < 8; frame++) {
    contentPx -= 26
    await render([USER, { kind: 'text', text: words }], frame % 2 ? 'running' : 'idle', false)
    await act(async () => {})
    contentPx += 26
    expect(list().scrollTop).toBe(end)
    await layoutChanged()
    expect(list().scrollTop).toBe(end)
  }
  // A layout laid out in that moment still sees it, and Kothar's scroll to the bottom is clamped there: the scroll that
  // clamp makes goes back to the end right then, before the frame is drawn, and stays there frame after frame.
  for (let frame = 0; frame < 4; frame++) {
    contentPx -= 26
    await layoutChanged()
    contentPx += 26
    expect(list().scrollTop).toBe(end - 26)
    act(() => void list().dispatchEvent(new Event('scroll')))
    expect(list().scrollTop).toBe(end)
    await layoutChanged()
  }
  // Still following: the stream keeps it at the bottom.
  for (let i = 0; i < 3; i++) await delta()
  expect(list().scrollTop).toBe(bottom())
})

test("a row drawn whole a moment after its kept height still ends the frame at the bottom", async () => {
  // A reply's end: its row is marked measured with the height it had a moment before its foot went in. The browser
  // lays it out once at that kept height (the transcript 26 px shorter, the scroll clamped there, reported as a scroll
  // while it's short), then whole in the same frame. The transcript ends the frame as tall as before, so only the row
  // reports a new size: that report must bring the view back to the end before the frame is drawn.
  forgetHeights()
  const rowPx = new WeakMap<Element, number>()
  layoutChanged = stubResizeObserver({
    size: (el) => (el.hasAttribute('data-item-kind') ? String(rowPx.get(el) ?? 100) : [el.scrollHeight, el.clientHeight].join()),
  })
  await streamAtBottom()
  for (let i = 0; i < 3; i++) await delta()
  const end = bottom()
  const reply = [...list().querySelectorAll('[data-item-kind="text"]')].at(-1)!
  for (let frame = 0; frame < 6; frame++) {
    contentPx -= 26
    act(() => {
      list().scrollTop = list().scrollTop
      list().dispatchEvent(new Event('scroll'))
    })
    expect(list().scrollTop).toBe(end - 26)
    contentPx += 26
    rowPx.set(reply, (rowPx.get(reply) ?? 100) + 26 * (frame % 2 ? -1 : 1))
    await layoutChanged()
    expect(list().scrollTop).toBe(end)
  }
  forgetHeights()
})

test('a clamp while the user reads above the bottom moves nothing back down', async () => {
  await streamAtBottom()
  scrollBy(-200)
  const top = list().scrollTop
  act(() => void list().dispatchEvent(new Event('scroll')))
  await delta()
  expect(list().scrollTop).toBe(top)
})

test("Kothar's own scroll to the bottom, reported after a big card went in below, keeps following", async () => {
  // A browser reports a scroll on the next frame, before that frame's layout. Kothar scrolled to the bottom; then a
  // plan card or a subagent's report went in (far more than FOLLOW_PX) before the scroll was reported. The view is
  // where Kothar put it, so it isn't the user leaving the bottom: the layout that follows still brings the card in.
  await streamAtBottom()
  const kept = list().scrollTop
  words += 'and a plan card '
  contentPx += 600
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <Chat
              chat={{ id: 'c1', name: 'demo', folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00.000Z', status: 'running', items: [USER, { kind: 'text', text: words }], draft: '', queue: [] }}
              chats={[]}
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
  expect(list().scrollTop).toBe(kept)
  act(() => void list().dispatchEvent(new Event('scroll')))
  await layoutChanged()
  expect(list().scrollTop).toBe(bottom())
  for (let i = 0; i < 3; i++) await delta()
  expect(list().scrollTop).toBe(bottom())
})
