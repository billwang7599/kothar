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
import { forgetHeights, KEPT_ROWS, keepHeight, rowHeight, rowStyle } from './row-heights.ts'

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
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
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
const rows = () => [...container.querySelectorAll<HTMLElement>('[data-item-kind]')]

describe('transcript rows off screen', () => {
  test('are drawn in full until measured, then skip drawing at their measured height', async () => {
    render(chat())
    expect(rows().length).toBe(12)
    expect(rows().some((r) => r.hasAttribute('data-measured'))).toBe(false)
    expect(rows()[0]!.className).toContain('data-measured:[content-visibility:auto]')
    await layout()
    for (const row of rows()) {
      expect(row.hasAttribute('data-measured')).toBe(true)
      expect(row.style.getPropertyValue('--row-px')).toBe(`${ROW_PX}px`)
    }
  })

  test('start at their known height when they come back', async () => {
    render(chat())
    await layout()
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
