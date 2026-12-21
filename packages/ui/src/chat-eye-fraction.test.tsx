// @vitest-environment jsdom
// At a page zoom like 110%, rows are fractions of a pixel tall and the browser puts the scroll only on whole device
// pixels, while offsetTop counts whole CSS pixels. Keeping the row being read in place when a row above it changes size
// (or a page of older messages goes in) measured that row by offsetTop, so it was put back by a whole pixel more or
// less than it moved: text jumped up to 1.7px against the scroll on a Mac at 90-175% zoom. In a fake layout with
// fractional rows, rounded offsets and a scroll that snaps to device pixels, the row in view moves by less than half a
// device pixel, which is as close as a scroll on whole device pixels can put it.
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

const VIEW_PX = 500
/** Device pixels per CSS pixel: 110% zoom on a 1x screen. */
const DPR = 1.1
const ROW_PX = 200.3
const heights = new Map<string, number>()
let container: HTMLElement
let root: Root
let layoutChanged: () => Promise<void>

const list = () => container.querySelector<HTMLElement>('main .overflow-y-auto')!
const content = () => list().querySelector<HTMLElement>('[role="feed"]')!
const heightOf = (el: Element) => {
  // A reply's text that hasn't typed itself in yet takes no room.
  if (!el.textContent) return 0
  const key = [...heights.keys()].find((k) => el.textContent?.includes(k))
  return key === undefined ? ROW_PX : heights.get(key)!
}
/** A row's real (fractional) top in the content. */
const realTop = (el: Element) => {
  let px = 0
  for (let at = el.previousElementSibling; at; at = at.previousElementSibling) px += heightOf(at)
  return px
}
const tops = new WeakMap<Element, number>()
const total = () => {
  let px = 0
  for (let el = content().firstElementChild; el; el = el.nextElementSibling) px += heightOf(el)
  return px
}
const isRow = (el: Element) => el.parentElement === content()
const layout = {
  scrollHeight: { configurable: true, get(this: HTMLElement) { return this === list() ? Math.round(total()) : 0 } },
  clientHeight: { configurable: true, get: () => VIEW_PX },
  offsetHeight: { configurable: true, get(this: HTMLElement) { return isRow(this) ? Math.round(heightOf(this)) : 0 } },
  // Whole CSS pixels, as a browser's offsetTop is.
  offsetTop: { configurable: true, get(this: HTMLElement) { return isRow(this) ? Math.round(realTop(this)) : 0 } },
  scrollTop: {
    configurable: true,
    get(this: Element) { return tops.get(this) ?? 0 },
    // The browser scrolls by whole device pixels.
    set(this: HTMLElement, top: number) {
      const end = total() - VIEW_PX
      tops.set(this, Math.round(Math.max(0, Math.min(top, end)) * DPR) / DPR)
    },
  },
}
const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 720, width: 720, x: 0, y: top, toJSON() {} }) as DOMRect

beforeEach(() => {
  heights.clear()
  Object.defineProperties(HTMLElement.prototype, layout)
  // Layout boxes, to the fraction: the view at the page's top, a row where its real top is less the scroll.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this === list()) return rect(0, VIEW_PX)
    if (isRow(this)) return rect(realTop(this) - list().scrollTop, heightOf(this))
    return rect(0, 0)
  })
  HTMLElement.prototype.scrollTo = vi.fn(function (this: HTMLElement, options?: ScrollToOptions | number) {
    if (typeof options === 'object' && options.top !== undefined) this.scrollTop = options.top
  }) as HTMLElement['scrollTo']
  layoutChanged = stubResizeObserver()
  forgetHeights()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  for (const key of [...Object.keys(layout), 'scrollTo']) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key]
})

const items: Item[] = Array.from({ length: 12 }, (_, n): Item[] => [
  { kind: 'user', text: `question ${n}` },
  { kind: 'text', text: `answer ${n}` },
]).flat()

async function render(status: ChatView['status'] = 'idle', shown: Item[] = items) {
  const view: ChatView = {
    id: 'c1',
    name: 'demo',
    folders: [],
    files: [],
    engine: 'fake',
    archived: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    status,
    items: shown,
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
  await layoutChanged()
}

function scrollBy(px: number) {
  act(() => {
    list().dispatchEvent(new WheelEvent('wheel', { deltaY: px, bubbles: true }))
    list().scrollTop += px
    list().dispatchEvent(new Event('scroll'))
  })
}
const texts = () => [...content().children].map((el) => el.textContent?.match(/(answer|question) \d+/)?.[0] ?? '')
const row = (text: string) => [...content().children].find((el) => el.textContent?.includes(text))!
/** Where a row's top really is on screen, to the fraction. */
const onScreen = (text: string) => realTop(row(text)) - list().scrollTop
const firstInView = () => {
  const top = list().scrollTop
  return [...content().children].findIndex((el) => realTop(el) + heightOf(el) > top)
}

test('a row above changing by a fraction-sized amount leaves the row in view within half a device pixel', async () => {
  await render()
  scrollBy(-2000)
  const worst: number[] = []
  // Changes like a reply above drawn again (a line more or less, its foot's room), each a fraction of a pixel off whole.
  for (const change of [26.4, -14.6, 41.36, 7.7, -33.45, 18.55]) {
    scrollBy(-3.3)
    const at = firstInView()
    const eye = texts()[at]!
    const seen = onScreen(eye)
    const above = texts()[at - 1]!
    heights.set(above, (heights.get(above) ?? ROW_PX) + change)
    await layoutChanged()
    worst.push(Math.abs(onScreen(eye) - seen))
  }
  expect(Math.max(...worst)).toBeLessThanOrEqual(0.5 / DPR + 1e-9)
})

test('a row above changing by less than a pixel, as at 175% zoom on a Retina screen, is made up for too', async () => {
  // 175% on a 2x screen: 3.5 device pixels to the CSS pixel.
  vi.stubGlobal('devicePixelRatio', 3.5)
  await render()
  scrollBy(-2000)
  for (const change of [0.6, -0.7, 0.9]) {
    scrollBy(-3.3)
    const at = firstInView()
    const eye = texts()[at]!
    const seen = onScreen(eye)
    const above = texts()[at - 1]!
    heights.set(above, (heights.get(above) ?? ROW_PX) + change)
    await layoutChanged()
    // This fake scroll snaps to 1.1 device pixels, so within half of one of those.
    expect(Math.abs(onScreen(eye) - seen)).toBeLessThanOrEqual(0.5 / DPR + 1e-9)
  }
})

// The end of the scroll at 90%-110% zoom isn't on a device pixel: setting the scroll puts the view on the device pixel
// nearest the end, while the browser's own scrolling (a wheel push at the bottom) clamps it to the one below. Kothar put
// it back on every streamed line, so pushing down at the bottom while a reply streamed shook the text a pixel up and down.
test('at the bottom, a push that leaves the view a device pixel short of the end is left there as lines come in', async () => {
  // An end that setting the scroll rounds up to the next device pixel.
  heights.set('Working', 200.6)
  await render('running')
  const end = () => total() - VIEW_PX
  expect(Math.round(end() * DPR)).toBe(Math.floor(end() * DPR) + 1)
  // The browser's own clamp of a wheel push at the bottom: a device pixel under where setting the scroll put it.
  act(() => {
    list().dispatchEvent(new WheelEvent('wheel', { deltaY: 60, bubbles: true }))
    tops.set(list(), Math.floor(end() * DPR) / DPR)
    list().dispatchEvent(new Event('scroll'))
  })
  const pushed = list().scrollTop
  expect(end() - pushed).toBeGreaterThan(0)
  expect(end() - pushed).toBeLessThan(1)
  // A step of the reply goes in with no height yet (its text types itself in after): the transcript follows the bottom
  // again, with nothing below grown.
  await render('running', [...items, { kind: 'text', text: 'step 0' }])
  expect(list().scrollTop).toBe(pushed)
})
