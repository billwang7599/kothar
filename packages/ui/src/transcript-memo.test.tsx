// @vitest-environment jsdom
// The transcript's rows are memoized: a streamed chunk redraws the streaming reply, not every loaded row.
import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Chat } from './chat.tsx'
import type { ChatView, ExtensionUi, Item } from './state.ts'
import { resetReveals } from './smooth.ts'
import { stubResizeObserver } from './test-layout.ts'

// Every reply and report with a log entry builds its ⋯ menu's Delete as it renders, so its calls count row renders (a
// message of yours builds its menu as it opens, from the chat as it is then).
// steps counts draws of a thought's or tool call's row.
const rendered = vi.hoisted(() => ({ rows: 0, steps: 0 }))
vi.mock('./chat/parts.tsx', async (original) => {
  const actual = await original<typeof import('./chat/parts.tsx')>()
  return {
    ...actual,
    Row: (props: Parameters<typeof actual.Row>[0]) => {
      rendered.steps++
      return actual.Row(props)
    },
  }
})
vi.mock('./chat/message-menu.tsx', async (original) => {
  const actual = await original<typeof import('./chat/message-menu.tsx')>()
  return {
    ...actual,
    deleteItem: (...args: Parameters<typeof actual.deleteItem>) => {
      rendered.rows++
      return actual.deleteItem(...args)
    },
  }
})

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement

beforeEach(() => {
  resetReveals()
  stubResizeObserver()
  HTMLElement.prototype.scrollTo = vi.fn()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollTo
})

const history: Item[] = Array.from({ length: 40 }, (_, i): Item[] => [
  { kind: 'user', text: `Question ${i}`, entry: i * 2 },
  { kind: 'text', text: `Answer ${i}`, entry: i * 2 + 1 },
]).flat()

// As the app's reducer does, a streamed chunk makes a new chat object around the same folders, files and queue.
const base: ChatView = {
  id: 'c1',
  name: 'demo',
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'running',
  items: history,
  draft: '',
  queue: [],
}

function render(chat: Partial<ChatView>, chats?: (view: ChatView) => ChatView[], more: Partial<ComponentProps<typeof Chat>> = {}) {
  const view: ChatView = { ...base, ...chat }
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <Chat
              chat={view}
              chats={chats ? chats(view) : [view]}
              engines={[{ id: 'fake', enabled: true, installed: true, signedIn: true }]}
              connected
              send={send}
              openSettings={openSettings}
              sidebarOpen
              toggleSidebar={noop}
              contextOpen={false}
              contextOverlay={false}
              toggleContext={noop}
              columnPx={720}
              notify={noop}
              workFolder={workFolder}
              {...more}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}
// The app's own props are stable (main.tsx's callbacks and state), so the test's are too.
const noop = () => {}
const send = () => {}
const openSettings = () => {}
const workFolder = { defaultPath: '/work', canSandbox: true }

test('a streamed chunk redraws no transcript row', () => {
  render({ draft: 'The' })
  // A row whose ⋯ offers more than Delete builds its list only as it opens, so it isn't counted here.
  expect(rendered.rows).toBeGreaterThanOrEqual(39)
  rendered.rows = 0
  for (const draft of ['The reply', 'The reply grows', 'The reply grows word by word']) render({ draft })
  expect(rendered.rows).toBe(0)
  expect(container.textContent).toContain('Answer 39')
})

test('a thought is over once the reply after it begins, which redraws it once and no other row', () => {
  const thought: Item = { kind: 'thinking', text: 'Weighing it up' }
  const steps = () => [...container.querySelectorAll('button[aria-expanded]')].map((b) => b.textContent!).filter((text) => text.startsWith('Th'))
  const shimmers = () => [...container.querySelectorAll('.shimmer')].filter((s) => s.textContent === 'Thinking…').length
  render({ items: [...history, thought] })
  expect(steps()).toEqual(['Thinking…Weighing it up'])
  expect(shimmers()).toBe(1)

  rendered.rows = rendered.steps = 0
  // Blank text shows nothing yet, so the thought isn't over.
  render({ items: [...history, thought], draft: '\n' })
  expect(steps()).toEqual(['Thinking…Weighing it up'])
  expect(rendered.steps).toBe(0)
  render({ items: [...history, thought], draft: '\nThe' })
  expect(steps()).toEqual(['Thought'])
  expect(shimmers()).toBe(0)
  expect(rendered.steps).toBe(1)
  for (const draft of ['\nThe reply', '\nThe reply grows', '\nThe reply grows word by word']) render({ items: [...history, thought], draft })
  expect(rendered).toEqual({ rows: 0, steps: 1 })

  // The reply is logged, and the turn thinks again: only the new thought is arriving, until the next words.
  const said: Item[] = [...history, thought, { kind: 'text', text: 'The reply', entry: 80 }]
  const again: Item[] = [...said, { kind: 'thinking', text: 'One more check' }]
  render({ items: said })
  render({ items: again })
  expect(steps()).toEqual(['Thought', 'Thinking…One more check'])
  rendered.steps = 0
  for (const draft of ['And', 'And this', 'And this too']) render({ items: again, draft })
  expect(steps()).toEqual(['Thought', 'Thought'])
  expect(rendered.steps).toBe(1)
})

test('a new item, or a change to the chats a row can name, still redraws the rows', () => {
  render({ draft: 'The' })
  rendered.rows = 0
  // Its turn over, so the new reply draws its ⋯ (where the count comes from; a running reply has none).
  render({ draft: '', status: 'idle', items: [...history, { kind: 'text', text: 'The reply', entry: 80 }] })
  expect(rendered.rows).toBeGreaterThan(0)
  rendered.rows = 0
  const other: ChatView = { id: 'c2', name: 'Other', folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00.000Z', status: 'idle', items: [], draft: '', queue: [] }
  render({ items: [...history, { kind: 'text', text: 'The reply', entry: 80 }] }, (view) => [view, { ...other, name: 'Renamed' }])
  expect(rendered.rows).toBeGreaterThan(0)
})

test("a chat just opened redraws no row as its own context and extension buttons arrive, the same as the last chat's", () => {
  // Shown first with the last chat's, borrowed (state.ts follow): the same buttons, and details for that chat's messages.
  const ui = (entries: number[], stale?: true): ExtensionUi => ({
    chatId: 'c1',
    panels: [],
    commands: [],
    messageActions: [{ extension: 'bookmarks', id: 'mark', label: 'Bookmark', icon: 'bookmark', kinds: ['user', 'talk'], marked: [] }],
    messageDetails: [{ extension: 'inspector', id: 'sent', label: 'What was sent', kinds: ['user'], entries }],
    ...(stale && { stale }),
  })
  render({ status: 'idle' }, undefined, { contextStale: true, extensionUi: ui([500, 502], true) })
  rendered.rows = 0
  render({ status: 'idle' }, undefined, { contextItems: [], extensionUi: ui([500, 502], true) })
  render({ status: 'idle' }, undefined, { contextItems: [], extensionUi: ui([78]) })
  // Only the message the new details are for draws again.
  expect(rendered.rows).toBeLessThanOrEqual(1)
  expect(container.textContent).toContain('Answer 39')
})
