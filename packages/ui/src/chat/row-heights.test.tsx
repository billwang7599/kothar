// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ChatEntry, ChatState, CoreMessage } from '@kothar/core/shared'
import { Chat } from '../chat.tsx'
import { stubResizeObserver } from '../test-layout.ts'
import { initialState, reduce, type ChatView } from '../state.ts'
import { forgetHeights, KEPT_ROWS, keepHeight, rowFrames, rowHeight, rowStyle } from './row-heights.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const at = '2026-01-01T00:00:00.000Z'
const log: ChatEntry[] = Array.from({ length: 6 }, (_, n) => [
  { at, type: 'user.message' as const, text: `question ${n}` },
  { at, type: 'text.completed' as const, text: `answer ${n}` },
]).flat()
const chat = (): ChatView =>
  reduce(initialState, {
    type: 'snapshot',
    chats: [
      { id: 'c1', name: 'demo', folders: [], files: [], engine: 'fake', archived: false, createdAt: at, status: 'idle', entries: log, draft: '', queue: [] } as ChatState,
    ],
  } as unknown as CoreMessage).chats[0]!

let root: Root
let container: HTMLElement
let layout: () => Promise<void>
const ROW_PX = 80
// The frames rows wait for to be marked: run by nextFrame().
let frames: (() => void)[] = []
const realFrames = { ...rowFrames }
const nextFrame = () => {
  const due = frames
  frames = []
  act(() => due.forEach((run) => run()))
}

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute('data-item-kind') ? ROW_PX : 0
    },
  })
  HTMLElement.prototype.scrollTo = vi.fn()
  layout = stubResizeObserver()
  forgetHeights()
  frames = []
  rowFrames.request = (run) => frames.push(run)
  rowFrames.cancel = () => {}
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  Object.assign(rowFrames, realFrames)
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetHeight
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollTo
})

const render = (view: ChatView) =>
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
const rows = () => [...container.querySelectorAll<HTMLElement>('[data-item-kind]')]

describe('transcript rows off screen', () => {
  test('are drawn in full until measured, then skip drawing at their measured height', async () => {
    render(chat())
    expect(rows().length).toBe(12)
    expect(rows().some((r) => r.hasAttribute('data-measured'))).toBe(false)
    expect(rows()[0]!.className).toContain('data-measured:[content-visibility:auto]')
    await layout()
    nextFrame()
    for (const row of rows()) {
      expect(row.hasAttribute('data-measured')).toBe(true)
      expect(row.style.getPropertyValue('--row-px')).toBe(`${ROW_PX}px`)
    }
  })

  test("are marked on the next frame, never while the browser is still reporting sizes", async () => {
    // Marking a row changes its layout: inside the observer's report, that resized the transcript mid-report, a
    // "ResizeObserver loop" error in the console, and the transcript's follower a frame behind.
    render(chat())
    await layout()
    expect(rows().some((r) => r.hasAttribute('data-measured'))).toBe(false)
    expect(frames.length).toBe(1)
    nextFrame()
    expect(rows().every((r) => r.hasAttribute('data-measured'))).toBe(true)
  })

  test('keep their height exactly as drawn, not rounded', () => {
    const node = document.createElement('div')
    keepHeight(node, 'c3', 'text:0', 80.4)
    nextFrame()
    expect(node.style.getPropertyValue('--row-px')).toBe('80.4px')
    expect(rowStyle('c3', 'text:0')?.style).toEqual({ '--row-px': '80.4px' })
  })

  test("don't shrink by the browser's rounding of their kept height at a page zoom like 110%", () => {
    // Skipping drawing, a row is as tall as its kept height, which at 110% the browser lays out a 64th of a pixel
    // smaller. Kept again, it shrank by that much every frame, and the text in view shook a pixel up and down.
    const node = document.createElement('div')
    keepHeight(node, 'c4', 'steps:0', 28.046875)
    nextFrame()
    for (let frame = 0; frame < 30; frame++) {
      keepHeight(node, 'c4', 'steps:0', parseFloat(node.style.getPropertyValue('--row-px')) - 1 / 64)
      nextFrame()
    }
    expect(node.style.getPropertyValue('--row-px')).toBe('28.046875px')
    expect(rowHeight('c4', 'steps:0')).toBe(28.046875)
  })

  test("aren't marked again for the browser's rounding of their kept height, so nothing is laid out each frame", () => {
    const node = document.createElement('div')
    keepHeight(node, 'c5', 'text:0', 351.6875)
    nextFrame()
    keepHeight(node, 'c5', 'text:0', 351.671875)
    expect(frames.length).toBe(0)
    // A height that really changed is kept.
    keepHeight(node, 'c5', 'text:0', 372.6875)
    nextFrame()
    expect(node.style.getPropertyValue('--row-px')).toBe('372.6875px')
  })

  test('take a new drawn height at once once marked, before the browser can skip them at the old one', () => {
    // A row of a page just loaded starts at its kept height, which can be stale (an image's row drawn at another size
    // since), and is drawn once in full. Left for next frame, the browser skipped it off screen at the old height later
    // in the same frame, after the observers had run: what's below moved by the difference for one frame, and keeping
    // the row being read in place for the growth it had just heard of jumped the text in view by as much, then back.
    const node = document.createElement('div')
    keepHeight(node, 'c6', 'tool:0', 65.390625)
    nextFrame()
    expect(node.hasAttribute('data-measured')).toBe(true)
    keepHeight(node, 'c6', 'tool:0', 98)
    expect(node.style.getPropertyValue('--row-px')).toBe('98px')
    expect(frames.length).toBe(0)
    expect(rowHeight('c6', 'tool:0')).toBe(98)
  })

  test('start at their known height when they come back', async () => {
    render(chat())
    await layout()
    nextFrame()
    act(() => root.unmount())
    root = createRoot(container)
    render(chat())
    // Before any measuring: the style comes from the kept height.
    expect(rows().every((r) => r.hasAttribute('data-measured') && r.style.getPropertyValue('--row-px') === `${ROW_PX}px`)).toBe(true)
  })

  test('keep a bounded number of heights per chat', () => {
    const node = document.createElement('div')
    for (let i = 0; i < KEPT_ROWS + 10; i++) keepHeight(node, 'c2', `text:${i}`, 50)
    expect(rowHeight('c2', 'text:0')).toBeUndefined()
    expect(rowHeight('c2', `text:${KEPT_ROWS + 9}`)).toBe(50)
    expect(rowStyle('c2', 'nope')).toBeUndefined()
  })
})
