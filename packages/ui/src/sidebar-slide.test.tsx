// @vitest-environment jsdom
// Sidebar rows slide into a new order that didn't come from a drag (a space written to, ⌥↑ / ⌥↓ once the core answers):
// ReorderSlide in reorder.ts. jsdom lays nothing out and has no Web Animations, so the rows are stacked 30 px apart by
// stackRows and `animate` is a stand-in that records what each row was asked to do.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { reloadFolded } from './folded.ts'
import { REORDER_TRAVEL } from './motion-tokens.ts'
import { reordered, slideStart } from './reorder.ts'
import { stackRows } from './reorder-test-rows.ts'
import { ChatNav } from './sidebar.tsx'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const chat = (id: string, change: Partial<ChatView> = {}): ChatView => ({
  id,
  name: id,
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
  ...change,
})
// Spaces in this order, top to bottom: the first written to last.
const spaces = (...ids: string[]) => ids.map((id, i) => chat(id, { wroteAt: `2026-01-01T00:00:${59 - i}.000Z` }))

type Slide = { el: HTMLElement; keyframes: Keyframe[] }
let slides: Slide[]
let root: Root
let host: HTMLDivElement

beforeEach(() => {
  localStorage.clear()
  reloadFolded()
  Element.prototype.scrollIntoView = vi.fn()
  slides = []
  HTMLElement.prototype.animate = vi.fn(function (this: HTMLElement, keyframes: Keyframe[]) {
    // Motion animates some things the same way (with keyframes as an object); only the slides' are kept.
    if (Array.isArray(keyframes) && ('translate' in keyframes[0]! || 'filter' in keyframes[0]!)) slides.push({ el: this, keyframes })
    return { cancel: () => {} } as Animation
  }) as unknown as HTMLElement['animate']
  stackRows()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
  delete (HTMLElement.prototype as { animate?: unknown }).animate
  vi.restoreAllMocks()
})

function nav(chats: ChatView[], reducedMotion: 'never' | 'always' = 'never') {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }} reducedMotion={reducedMotion}>
          <Tooltip.Provider delayDuration={0}>
            <ChatNav chats={chats} selectedId="" connected send={() => {}} select={() => {}} askName={() => {}} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const rowEl = (id: string) => host.querySelector<HTMLElement>(`[data-reorder-row="${id}"]`)!
/** Where each row that slid starts, by its id (or a header's group), e.g. { a: -30, b: 30 }. */
const starts = () =>
  Object.fromEntries(
    slides
      .filter((s) => 'translate' in s.keyframes[0]!)
      .map((s) => [s.el.dataset.reorderRow ?? `fixed:${s.el.dataset.reorderFixed}`, Number(String(s.keyframes[0]!.translate).split(' ')[1]!.replace('px', ''))]),
  )
const faded = () => slides.filter((s) => 'filter' in s.keyframes[0]!).map((s) => s.el.dataset.reorderRow)

test('when a space is written to (b), the two rows that swapped slide from where they were', () => {
  nav(spaces('a', 'b', 'c'))
  expect(slides).toEqual([])
  nav(spaces('b', 'a', 'c'))
  expect(starts()).toEqual({ a: -30, b: 30 })
  // Each slides home: it ends where the list put it.
  for (const s of slides) expect(s.keyframes.at(-1)!.translate).toBe('0px 0px')
  expect(slides.every((s) => s.el === rowEl(s.el.dataset.reorderRow!))).toBe(true)
  expect(faded()).toEqual([])
})

test("a long jump slides only the last stretch and fades in, so it doesn't fly across the list", () => {
  nav(spaces('a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'))
  nav(spaces('h', 'a', 'b', 'c', 'd', 'e', 'f', 'g'))
  const from = starts()
  // h was 7 rows down (210 px): it starts REORDER_TRAVEL away. The rest each move one row.
  expect(from.h).toBe(REORDER_TRAVEL)
  expect(Object.entries(from).filter(([id]) => id !== 'h').every(([, dy]) => dy === -30)).toBe(true)
  expect(faded()).toEqual(['h'])
})

test('going to another section, a row slides across the heading between, and the headings slide too', () => {
  const now = new Date().toISOString()
  nav([chat('a', { wroteAt: now }), chat('p', { pinned: true }), chat('b', { wroteAt: new Date(Date.now() - 3 * 86_400_000).toISOString() }), chat('c', { wroteAt: new Date(Date.now() - 4 * 86_400_000).toISOString() })])
  // Pinned, p, Today, a, Last 7 days, b, c: c goes to the top of Today.
  nav([chat('a', { wroteAt: now }), chat('p', { pinned: true }), chat('b', { wroteAt: new Date(Date.now() - 3 * 86_400_000).toISOString() }), chat('c', { wroteAt: new Date(Date.now() + 1).toISOString() })])
  expect(starts()).toEqual({ a: -30, 'fixed:week': -30, b: -30, c: 90 })
})

test('rows that only arrive or leave (a new space) make nothing slide; they open and close as before', () => {
  nav(spaces('a', 'b'))
  nav([chat('new', { wroteAt: '2026-01-01T00:01:00.000Z' }), ...spaces('a', 'b')])
  nav(spaces('a', 'b'))
  expect(slides).toEqual([])
})

test('under Reduce motion the new order shows at once', () => {
  nav(spaces('a', 'b', 'c'), 'always')
  nav(spaces('c', 'b', 'a'), 'always')
  expect(slides).toEqual([])
})

test('reordered compares only the ids both orders keep; slideStart caps the travel', () => {
  expect(reordered(['a', 'b', 'c'], ['a', 'b', 'c'])).toBe(false)
  expect(reordered(['a', 'b'], ['new', 'a', 'b'])).toBe(false)
  expect(reordered(['a', 'gone', 'b'], ['a', 'b'])).toBe(false)
  expect(reordered(['a', 'b'], ['b', 'a'])).toBe(true)
  expect(slideStart(-30, 120)).toEqual({ from: -30, fade: false })
  expect(slideStart(-300, 120)).toEqual({ from: -120, fade: true })
  expect(slideStart(121, 120)).toEqual({ from: 120, fade: true })
})
