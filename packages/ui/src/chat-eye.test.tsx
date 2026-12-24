// @vitest-environment jsdom
// The row the reader is looking at stays put when a row above it changes size: a row skipping drawing off screen keeps
// its last height (chat/row-heights.ts), and one drawn again at a different height as it nears the view (drawn at another
// width since, or a reply that moved into the window part) moved everything below it. On a flick up that pulled the view
// down a row's difference at a time, against the flick. In a fake layout where each row's height is set by the test.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Chat } from './chat.tsx'
import type { ChatView, Item } from './state.ts'
import { forgetHeights } from './chat/row-heights.ts'
import { stubResizeObserver } from './test-layout.ts'
import { showNearest } from './chat/view-owner.ts'
import { stopRecording } from './chat/scroll-recorder.ts'
import type { ClientMessage } from '@kothar/core/shared'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const VIEW_PX = 500
const ROW_PX = 200
// Rows' heights by their text; others are ROW_PX.
const heights = new Map<string, number>()
let container: HTMLElement
let root: Root
let layoutChanged: () => Promise<void>

const list = () => container.querySelector<HTMLElement>('main .overflow-y-auto')!
const content = () => list().querySelector<HTMLElement>('[role="feed"]')!
const heightOf = (el: Element) => {
  const key = [...heights.keys()].find((k) => el.textContent?.includes(k))
  return key === undefined ? ROW_PX : heights.get(key)!
}
const tops = new WeakMap<Element, number>()
const layout = {
  scrollHeight: {
    configurable: true,
    get(this: HTMLElement) {
      if (this !== list()) return 0
      let px = 0
      for (let el = content().firstElementChild; el; el = el.nextElementSibling) px += heightOf(el)
      return px
    },
  },
  clientHeight: { configurable: true, get: () => VIEW_PX },
  offsetHeight: {
    configurable: true,
    get(this: HTMLElement) {
      return this.parentElement === content() ? heightOf(this) : 0
    },
  },
  offsetTop: {
    configurable: true,
    get(this: HTMLElement) {
      if (this.parentElement !== content()) return 0
      let px = 0
      for (let el = this.previousElementSibling; el; el = el.previousElementSibling) px += heightOf(el)
      return px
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

beforeEach(() => {
  heights.clear()
  Object.defineProperties(HTMLElement.prototype, layout)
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
  vi.unstubAllGlobals()
  for (const key of [...Object.keys(layout), 'scrollTo']) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key]
})

const items: Item[] = Array.from({ length: 12 }, (_, n): Item[] => [
  { kind: 'user', text: `question ${n}` },
  { kind: 'text', text: `answer ${n}` },
]).flat()

async function render(status: ChatView['status'] = 'idle', send: (m: ClientMessage) => void = () => {}, debugMode?: true) {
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
              send={send}
              openSettings={() => {}}
              sidebarOpen
              toggleSidebar={() => {}}
              contextOpen={false}
              contextOverlay={false}
              toggleContext={() => {}}
              columnPx={720}
              notify={() => {}}
              workFolder={{ defaultPath: '/work', canSandbox: true, ...(debugMode && { debugMode }) }}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  await layoutChanged()
}

/** The user scrolls by px (negative is up): the wheel event, then the scroll it makes. */
function scrollBy(px: number) {
  act(() => {
    list().dispatchEvent(new WheelEvent('wheel', { deltaY: px, bubbles: true }))
    list().scrollTop += px
    list().dispatchEvent(new Event('scroll'))
  })
}
const row = (text: string) => [...content().children].find((el) => el.textContent?.includes(text)) as HTMLElement
/** Where a row's top is on screen, from the view's top. */
const onScreen = (text: string) => row(text).offsetTop - list().scrollTop

/** The rows' texts, top to bottom, and the first one reaching into the view. */
const texts = () => [...content().children].map((el) => el.textContent?.match(/(answer|question) \d+/)?.[0] ?? '')
const firstInView = () => {
  const top = list().scrollTop
  return [...content().children].findIndex((el) => (el as HTMLElement).offsetTop + heightOf(el) > top)
}

test('a row above the view drawn shorter than its kept height leaves the row in view where it was', async () => {
  await render()
  scrollBy(-2000)
  const at = firstInView()
  const eye = texts()[at]!
  const seen = onScreen(eye)
  // A reply two rows above the view is drawn again 26 px shorter (its kept height was stale).
  heights.set(texts()[at - 2]!, ROW_PX - 26)
  await layoutChanged()
  expect(onScreen(eye)).toBe(seen)
})

test('so does one drawn taller, and a few in a row, as a flick up keeps going', async () => {
  await render()
  scrollBy(-2000)
  for (const px of [260, 174, 120]) {
    scrollBy(-40)
    const at = firstInView()
    const eye = texts()[at]!
    const seen = onScreen(eye)
    heights.set(texts()[at - 1]!, px)
    await layoutChanged()
    expect(onScreen(eye)).toBe(seen)
  }
})

test('at the bottom, following, a row above changing size leaves the view at the bottom', async () => {
  await render('running')
  const end = () => list().scrollHeight - VIEW_PX
  expect(list().scrollTop).toBe(end())
  heights.set('answer 2', ROW_PX - 26)
  await layoutChanged()
  expect(list().scrollTop).toBe(end())
})

test("a row in view changing size doesn't move the view", async () => {
  await render()
  scrollBy(-2000)
  const top = list().scrollTop
  const first = [...content().children].find((el) => (el as HTMLElement).offsetTop + heightOf(el) > top) as HTMLElement
  // The row at the top of the view grows at its foot: its own top stays, and so does the view.
  const text = first.textContent!.match(/(answer|question) \d+/)![0]
  heights.set(text, ROW_PX + 50)
  await layoutChanged()
  expect(list().scrollTop).toBe(top)
})

// The view has one owner (chat/view-owner.ts): code elsewhere that brings a row into view (the message keys, a waiting
// card's key, Find) moves it through the transcript. A browser smooth scroll it didn't know of was cut short by following
// the bottom on the next streamed line, the view snapping back down.
test('a smooth move asked through the view owner while a reply streams lands on the row and stays there', async () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  await render('running')
  expect(list().scrollTop).toBe(list().scrollHeight - VIEW_PX)
  act(() => showNearest(row('answer 6'), true))
  for (let i = 1; i <= 40; i++) {
    // A streamed line, its layout, then the next frame and the scroll event it brings.
    heights.set('answer 11', ROW_PX + 20 * i)
    await layoutChanged()
    now += 16
    act(() => {
      for (const frame of frames.splice(0)) frame(now)
      list().dispatchEvent(new Event('scroll'))
    })
  }
  // It was above the view, so it lands at the view's top, and the stream below doesn't take the view back.
  expect(onScreen('answer 6')).toBe(0)
})

test('outside a transcript, showNearest is the browser\'s scrollIntoView', () => {
  const el = document.body.appendChild(document.createElement('div'))
  el.scrollIntoView = vi.fn()
  showNearest(el, true)
  expect(el.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' })
  el.remove()
})

test("the transcript doesn't bounce at its ends, so a push past the bottom leaves the newest reply still", async () => {
  await render()
  expect(list().className.split(' ')).toContain('overscroll-y-none')
})

// Debug mode's scroll recorder (chat/scroll-recorder.ts): what moved the view, for a bug only a real trackpad shows.
const recorded = (sent: ClientMessage[]) =>
  sent.flatMap((m) => (m.type === 'debug.scroll' ? m.lines.map((line) => JSON.parse(line) as Record<string, unknown>) : []))

test('Debug mode on: the wheel, the scroll and the view Kothar put back, with why, go to the core', async () => {
  const sent: ClientMessage[] = []
  await render('idle', (m) => void sent.push(m), true)
  scrollBy(-2000)
  const at = firstInView()
  heights.set(texts()[at - 2]!, ROW_PX - 26)
  await layoutChanged()
  stopRecording()
  const lines = recorded(sent)
  expect(lines.map((l) => l.k)).toEqual(expect.arrayContaining(['start', 'wheel', 'scroll', 'eye', 'put']))
  expect(lines.find((l) => l.k === 'wheel')).toMatchObject({ dy: -2000 })
  expect(lines.find((l) => l.k === 'scroll')).toMatchObject({ holder: 'reader', following: false })
  expect(lines.find((l) => l.k === 'put')).toMatchObject({ why: 'eye' })
  expect(sent.every((m) => m.type !== 'debug.scroll' || m.chatId === 'c1')).toBe(true)
})

test('Debug mode off: nothing about scrolling is sent', async () => {
  const sent: ClientMessage[] = []
  await render('idle', (m) => void sent.push(m))
  scrollBy(-2000)
  heights.set(texts()[firstInView() - 2]!, ROW_PX - 26)
  await layoutChanged()
  stopRecording()
  expect(sent.filter((m) => m.type === 'debug.scroll')).toEqual([])
})
