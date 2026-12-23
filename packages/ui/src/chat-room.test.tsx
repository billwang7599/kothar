// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Chat, PIN_TOP_PX, roomBelow } from './chat.tsx'
import type { ClientMessage } from '@kothar/core/shared'
import type { ChatView, Item } from './state.ts'
import { stubResizeObserver } from './test-layout.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const VIEW_PX = 500
const PAD_PX = 24
const SENT_TOP = 1200
const END = 1300
/** The transcript's own height, past its padding; the list's scrollHeight adds the room under it. */
const CONTENT_PX = END + PAD_PX

const room = () => container.querySelector<HTMLElement>('[data-room]')!
const roomPx = () => parseFloat(room().style.height || '0')
const list = () => container.querySelector<HTMLElement>('main .overflow-y-auto')!
const tops = new WeakMap<Element, number>()
const isSent = (el: HTMLElement) => el.dataset.itemKind === 'user' && !!el.textContent?.includes('Next')
const isLast = (el: HTMLElement) => !!el.parentElement?.getAttribute('role') && el === el.parentElement.lastElementChild
/** How much the reply grew past END, in the tests that stream more of it. */
let grown = 0
/** Where the sent message sits (SENT_TOP, unless a row above it changed size). */
let sentTop = SENT_TOP
const layout = {
  scrollHeight: { configurable: true, get: () => CONTENT_PX + grown + roomPx() },
  clientHeight: { configurable: true, get: () => VIEW_PX },
  offsetTop: {
    configurable: true,
    get(this: HTMLElement) {
      return isSent(this) ? sentTop : isLast(this) ? END + grown - 50 : 0
    },
  },
  offsetHeight: {
    configurable: true,
    get(this: HTMLElement) {
      return isLast(this) ? 50 : this.getAttribute('role') === 'feed' ? END + grown : 0
    },
  },
  scrollTop: {
    configurable: true,
    get(this: Element) {
      return tops.get(this) ?? 0
    },
    set(this: HTMLElement, top: number) {
      // Setting scrollTop ends a smooth scroll still on its way, as in Chromium.
      smooth = null
      tops.set(this, Math.max(0, Math.min(top, this.scrollHeight - VIEW_PX)))
    },
  },
}

/** A smooth scrollTo still on its way (only with smoothly on): where it goes. */
let smooth: { el: HTMLElement; top: number } | null = null
let smoothly = false
/** Animation frames asked for and not run yet, and the clock they run on (performance.now). */
const frames = new Map<number, FrameRequestCallback>()
let frameId = 0
let now = 0
/** Runs animation frames 16 ms apart, `times` of them or until none is asked for (a glide landed). */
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
  Object.defineProperties(HTMLElement.prototype, layout)
  smooth = null
  smoothly = false
  grown = 0
  sentTop = SENT_TOP
  frames.clear()
  now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => (frames.set(++frameId, run), frameId))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  HTMLElement.prototype.scrollTo = vi.fn(function (this: HTMLElement, options?: ScrollToOptions | number) {
    if (typeof options !== 'object' || options.top === undefined) return
    if (smoothly && options.behavior === 'smooth') smooth = { el: this, top: options.top }
    else this.scrollTop = options.top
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
const ROOM_PX = roomBelow(VIEW_PX, END + PAD_PX - SENT_TOP)

/** Sends "Next" while idle, so it's held at the top with room under its short reply. */
async function sendWhileIdle() {
  await render({ items: [USER, REPLY] })
  await type('Next')
  await render({ status: 'running', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }] })
  runFrames()
  expect(roomPx()).toBe(ROOM_PX)
  expect(list().scrollTop).toBe(SENT_TOP - PIN_TOP_PX)
}

test('sending from far up shows the message at once and lands on it within 0.2 s, not a slow browser smooth scroll', async () => {
  // The browser's smooth scroll took longer the farther it went (1.4 s from 7,000 px up), slow at first: here it never
  // arrives by itself, as one still on its way.
  smoothly = true
  await render({ items: [USER, REPLY] })
  scrollBy(-list().scrollTop, true)
  expect(list().scrollTop).toBe(0)
  await type('Next')
  await render({ status: 'running', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }] })
  const to = SENT_TOP - PIN_TOP_PX
  // The first frame: within half a screen of it, so the message is in view.
  runFrames(1)
  expect(to - list().scrollTop).toBeLessThanOrEqual(VIEW_PX / 2)
  // Twelve frames, 192 ms: there.
  runFrames(11)
  expect(list().scrollTop).toBe(to)
  expect(smooth).toBeNull()
})

test("the glide to the sent message re-aims as rows on the way change size, landing where the message is now", async () => {
  await render({ items: [USER, REPLY] })
  await type('Next')
  await render({ status: 'running', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }] })
  runFrames(2)
  // A row above it drew 40px taller on the way: the message, and where it's held, moved down 40px.
  sentTop = SENT_TOP + 40
  grown += 40
  await layoutChanged()
  runFrames()
  expect(list().scrollTop).toBe(SENT_TOP + 40 - PIN_TOP_PX)
})

test('a message queued while the reply runs takes the room away, so the view ends at the transcript', async () => {
  await sendWhileIdle()
  await type('And the totals')
  expect(roomPx()).toBe(0)
  expect(list().scrollTop).toBe(CONTENT_PX - VIEW_PX)
  await render({ status: 'running', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }, { kind: 'user', text: 'And the totals' }] })
  await layoutChanged()
  expect(roomPx()).toBe(0)
  expect(list().scrollTop).toBe(CONTENT_PX - VIEW_PX)
  await render({ status: 'idle', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }, { kind: 'user', text: 'And the totals' }] })
  expect(roomPx()).toBe(0)
  expect(list().scrollTop).toBe(CONTENT_PX - VIEW_PX)
})

test('the room stays under a short reply while its message is held, through the turn ending', async () => {
  await sendWhileIdle()
  await render({ status: 'idle', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }] })
  await layoutChanged()
  expect(roomPx()).toBe(ROOM_PX)
  expect(list().scrollTop).toBe(SENT_TOP - PIN_TOP_PX)
})

test('the room goes once the held message leaves the transcript', async () => {
  await sendWhileIdle()
  await render({ status: 'idle', items: [USER, REPLY] })
  expect(roomPx()).toBe(0)
})

/**
 * The user scrolls by px (negative is up): a wheel event when it's a wheel, then the scroll it makes. Like Chromium's,
 * a user's scroll doesn't end a smooth scroll on its way; only setting scrollTop does.
 */
function scrollBy(px: number, wheel: boolean) {
  act(() => {
    if (wheel) list().dispatchEvent(new WheelEvent('wheel', { deltaY: px, bubbles: true }))
    tops.set(list(), Math.max(0, list().scrollTop + px))
    list().dispatchEvent(new Event('scroll'))
  })
}

test('a scroll up with no wheel or key (a dragged scrollbar) lets go of the held message, and the view stays there', async () => {
  await sendWhileIdle()
  // The scroll to the message arrived.
  act(() => list().dispatchEvent(new Event('scroll')))
  scrollBy(-300, false)
  const top = SENT_TOP - PIN_TOP_PX - 300
  expect(list().scrollTop).toBe(top)
  for (const text of ['Short and', 'Short and growing', 'Short and growing more']) {
    grown += 40
    await render({ status: 'running', items: [USER, REPLY, SENT, { kind: 'text', text }] })
    await layoutChanged()
    expect(list().scrollTop).toBe(top)
  }
})

test('a small step up while sending still glides to the message stops that glide, and nothing pulls the view down', async () => {
  await render({ items: [USER, REPLY] })
  await type('Next')
  await render({ status: 'running', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }] })
  // On its way: a few frames of it went down, then the user's trackpad steps up.
  runFrames(3)
  const at = list().scrollTop
  expect(at).toBeLessThan(SENT_TOP - PIN_TOP_PX)
  act(() => list().dispatchEvent(new Event('scroll')))
  scrollBy(-8, true)
  runFrames()
  const top = at - 8
  expect(list().scrollTop).toBe(top)
  for (const text of ['Short and', 'Short and growing']) {
    grown += 40
    await render({ status: 'running', items: [USER, REPLY, SENT, { kind: 'text', text }] })
    await layoutChanged()
    expect(list().scrollTop).toBe(top)
  }
})

test('dragging a scrollbar grabbed before Enter, while the glide to the sent message runs, stops the glide there', async () => {
  await render({ items: [USER, REPLY] })
  // The thumb is pressed before Enter, so the drag during the glide brings no new press, wheel or key.
  act(() => list().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
  await type('Next')
  await render({ status: 'running', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }] })
  runFrames(3)
  const at = list().scrollTop
  expect(at).toBeLessThan(SENT_TOP - PIN_TOP_PX)
  scrollBy(-200, false)
  runFrames()
  expect(list().scrollTop).toBe(at - 200)
  act(() => window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true })))
  grown += 40
  await render({ status: 'running', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short and' }] })
  await layoutChanged()
  expect(list().scrollTop).toBe(at - 200)
})

test("a wheel's scroll the browser applies after the send's jump, with nothing pressed (Safari), doesn't stop the send landing", async () => {
  await render({ items: [USER, REPLY] })
  await type('Next')
  await render({ status: 'running', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }] })
  runFrames(1)
  scrollBy(-400, false)
  runFrames()
  expect(list().scrollTop).toBe(SENT_TOP - PIN_TOP_PX)
})

test("the glide's own scroll events, a frame late, and a row above growing on the way don't stop it: it lands on the message", async () => {
  await render({ items: [USER, REPLY] })
  await type('Next')
  await render({ status: 'running', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }] })
  for (let i = 0; i < 12; i++) {
    runFrames(1)
    if (i === 2) {
      sentTop = SENT_TOP + 40
      grown += 40
      await layoutChanged()
    }
    act(() => list().dispatchEvent(new Event('scroll')))
  }
  runFrames()
  expect(list().scrollTop).toBe(SENT_TOP + 40 - PIN_TOP_PX)
  expect(roomPx()).toBeGreaterThan(0)
})

const STOPPED: Item = { kind: 'error', text: 'Interrupted', errorKind: 'interrupted' }

test('Esc stopping the reply lets the room go, and the view eases down to end at the transcript', async () => {
  await sendWhileIdle()
  act(() => list().dispatchEvent(new Event('scroll')))
  // The Interrupted row lands while the chat still says it's stopping.
  await render({ status: 'stopping', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }, STOPPED] })
  await layoutChanged()
  expect(roomPx()).toBe(0)
  expect(room().style.transition).toContain('height')
  expect(list().scrollTop).toBe(CONTENT_PX - VIEW_PX)
  // Once the chat is idle, sending again holds the next message with room under it, grown at once, not eased.
  await render({ status: 'idle', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }, STOPPED] })
  await type('Again')
  await render({ status: 'running', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }, STOPPED, { kind: 'user', text: 'Again' }] })
  await layoutChanged()
  expect(room().style.transition).toBe('')
})

test('Esc lets the room go when a move let go of the held message but the view came back to it', async () => {
  await sendWhileIdle()
  act(() => list().dispatchEvent(new Event('scroll')))
  // A move that wasn't Kothar's (a clamp, a nudge) lets go of the message, and the view ends where it was.
  scrollBy(5, false)
  scrollBy(-5, false)
  await render({ status: 'stopping', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }, STOPPED] })
  await layoutChanged()
  expect(roomPx()).toBe(0)
  expect(list().scrollTop).toBe(CONTENT_PX - VIEW_PX)
})

test('Esc after the user scrolled away moves nothing they see', async () => {
  await sendWhileIdle()
  act(() => list().dispatchEvent(new Event('scroll')))
  scrollBy(-300, true)
  const top = SENT_TOP - PIN_TOP_PX - 300
  await render({ status: 'idle', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }, STOPPED] })
  await layoutChanged()
  expect(list().scrollTop).toBe(top)
  // Only the room in view is left (the scroll ends where the view is); what was out of sight below it is gone.
  expect(roomPx()).toBe(top + VIEW_PX - CONTENT_PX)
  expect(list().scrollHeight - VIEW_PX).toBe(top)
  await render({ status: 'idle', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }, STOPPED] })
  await layoutChanged()
  expect(roomPx()).toBe(top + VIEW_PX - CONTENT_PX)
  // Scrolling on down at the end lets the rest go, easing, and the view ends at the transcript.
  scrollBy(40, true)
  expect(roomPx()).toBe(0)
  expect(room().style.transition).toContain('height')
  // (A browser clamps the scroll as the room goes; here the next layout pass puts it at the end, following.)
  await layoutChanged()
  expect(list().scrollTop).toBe(CONTENT_PX - VIEW_PX)
})

test('a key that scrolls down lets the room left after Esc go too', async () => {
  await sendWhileIdle()
  act(() => list().dispatchEvent(new Event('scroll')))
  scrollBy(-300, true)
  await render({ status: 'idle', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }, STOPPED] })
  await layoutChanged()
  expect(roomPx()).toBeGreaterThan(0)
  act(() => list().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })))
  expect(roomPx()).toBeGreaterThan(0)
  act(() => list().dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true })))
  expect(roomPx()).toBe(0)
})

test('Esc after a small stray step up still lets the room go', async () => {
  await sendWhileIdle()
  act(() => list().dispatchEvent(new Event('scroll')))
  // A trackpad brushed while reading the reply: a few px up, less than following's own slack.
  scrollBy(-6, true)
  await render({ status: 'stopping', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }, STOPPED] })
  await layoutChanged()
  expect(roomPx()).toBe(0)
  expect(list().scrollTop).toBe(CONTENT_PX - VIEW_PX)
})

test('Esc: the room first takes in the Interrupted row at once, so the view never steps up for it, then eases away', async () => {
  await sendWhileIdle()
  act(() => list().dispatchEvent(new Event('scroll')))
  // Each style the room had, in order: a mutation record holds the one before it.
  const styles: string[] = []
  const watch = new MutationObserver((records) => styles.push(...records.map((r) => r.oldValue ?? '')))
  watch.observe(room(), { attributes: true, attributeFilter: ['style'], attributeOldValue: true })
  // The Interrupted row adds 34 px under the reply.
  grown = 34
  await render({ status: 'stopping', items: [USER, REPLY, SENT, { kind: 'text', text: 'Short' }, STOPPED] })
  await layoutChanged()
  styles.push(...watch.takeRecords().map((r) => r.oldValue ?? ''), room().getAttribute('style') ?? '')
  watch.disconnect()
  const heights = [...new Set(styles.map((s) => `${/height: ([\d.]+px)/.exec(s)?.[1]}|${s.includes('transition') ? 'eased' : 'at once'}`))]
  expect(heights).toEqual([`${ROOM_PX}px|at once`, `${ROOM_PX - 34}px|at once`, `${ROOM_PX - 34}px|eased`, '0px|eased'])
})
