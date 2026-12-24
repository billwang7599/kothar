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

// Reading where things sit makes a browser style and lay out whatever changed since, on the spot (a forced reflow).
// Right after React commits new rows nothing is laid out yet, so a read then pays for the whole new layout in the middle
// of the task, and again after each commit. These tests count the transcript's layout reads at those moments.
const VIEW_PX = 500
let contentPx = 2000

const list = () => container.querySelector<HTMLElement>('main .overflow-y-auto')!
const tops = new WeakMap<Element, number>()
/** Layout reads since the count was last zeroed. */
let reads = 0
const counted = <T,>(get: (el: HTMLElement) => T) => ({
  configurable: true,
  get(this: HTMLElement) {
    reads++
    return get(this)
  },
})
const layout = {
  scrollHeight: counted(() => contentPx),
  clientHeight: counted(() => VIEW_PX),
  offsetTop: counted(() => 0),
  offsetHeight: counted(() => 0),
  scrollTop: {
    configurable: true,
    get(this: Element) {
      reads++
      return tops.get(this) ?? 0
    },
    set(this: HTMLElement, top: number) {
      tops.set(this, Math.max(0, Math.min(top, contentPx - VIEW_PX)))
    },
  },
}

let root: Root
let layoutChanged: () => Promise<void>
let container: HTMLElement

beforeEach(() => {
  contentPx = 2000
  Object.defineProperties(HTMLElement.prototype, layout)
  layoutChanged = stubResizeObserver()
  // No frames run: the check of what's loaded that a chat makes once its first frame is drawn stays out of the counts.
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  for (const key of Object.keys(layout)) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key]
})

function render(items: Item[], status: ChatView['status'] = 'running') {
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
}

const bottom = () => contentPx - VIEW_PX
const USER: Item = { kind: 'user', text: 'Walk me through the parser' }

test("rows going in aren't measured until the browser lays them out, and are followed once it has", async () => {
  render([USER, { kind: 'text', text: 'First answer' }], 'idle')
  await layoutChanged()
  expect(list().scrollTop).toBe(bottom())
  // Sending: the message, then the turn's Working… row and its reply, in three commits before the next frame.
  reads = 0
  contentPx += 80
  render([USER, { kind: 'text', text: 'First answer' }, { kind: 'user', text: 'Next' }], 'idle')
  render([USER, { kind: 'text', text: 'First answer' }, { kind: 'user', text: 'And more' }], 'running')
  render([USER, { kind: 'text', text: 'First answer' }, { kind: 'user', text: 'And more' }, { kind: 'text', text: 'Sure' }], 'running')
  // The commits' own work (and their microtasks) read nothing of the layout: it isn't laid out yet.
  await act(async () => {})
  expect(reads).toBe(0)
  // Once it is, the view follows the new rows down, before the frame is drawn.
  await layoutChanged()
  expect(reads).toBeGreaterThan(0)
  expect(list().scrollTop).toBe(bottom())
})

test('a row going in while the transcript is shorter than the view (its size the same) is still followed', async () => {
  // The transcript fills the view (flex-1) while it's short, so a new row leaves its size as it was: nothing else
  // reports it, yet it's followed once laid out.
  contentPx = VIEW_PX
  render([USER], 'running')
  await layoutChanged()
  reads = 0
  render([USER, { kind: 'text', text: 'Sure' }], 'running')
  await act(async () => {})
  expect(reads).toBe(0)
  await layoutChanged()
  // Followed: it read where the rows end.
  expect(reads).toBeGreaterThan(0)
})
