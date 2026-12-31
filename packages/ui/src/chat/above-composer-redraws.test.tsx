// @vitest-environment jsdom
// The lines above the message box draw again only when what they show changes, not on every streamed chunk (which
// gives the chat a new draft, and a new chat object, many times a second).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Connectivity, QueuedMessage } from '@kothar/core/shared'
import { OfflineNote } from './above-composer.tsx'
import { QueuedMessages } from './queued-messages.tsx'
import type { ChatView } from '../state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// Both draw a Hint (the offline line's for its reason, the queue's for each row): counted, each drawing is seen.
const hints = vi.hoisted(() => ({ n: 0 }))
vi.mock('../controls.tsx', async (original) => {
  const controls = await original<typeof import('../controls.tsx')>()
  return { ...controls, Hint: (props: Parameters<typeof controls.Hint>[0]) => (hints.n++, controls.Hint(props)) }
})

let root: Root
let container: HTMLElement
beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const QUEUE: QueuedMessage[] = [{ id: 'q1', text: 'Fix the build' }]
// Offline by network errors: the line shows (with its Hint) and the queue still sends.
const ERRORS: Connectivity = { offline: true, reason: 'errors' }
const send = () => {}
const viewOf = (chat: Partial<ChatView>): ChatView =>
  ({
    id: 'c1',
    name: 'demo',
    folders: [],
    files: [],
    engine: 'fake',
    archived: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    status: 'running',
    items: [],
    draft: '',
    queue: QUEUE,
    ...chat,
  }) as ChatView

function render(chat: ChatView, offline: Connectivity = ERRORS) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <OfflineNote chat={chat} offline={offline} />
            <QueuedMessages chat={chat} connected send={send} offline={offline} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

test('a streamed chunk draws neither the offline line nor the queued messages again', () => {
  render(viewOf({ draft: 'Some' }))
  expect(hints.n).toBeGreaterThanOrEqual(2)
  hints.n = 0
  for (const draft of ['Some words', 'Some words arrive', 'Some words arrive one by one']) render(viewOf({ draft }))
  expect(hints.n).toBe(0)
  expect(container.textContent).toContain('Fix the build')
})

test('a change to the queue, the status or the connection still shows at once', () => {
  render(viewOf({}))
  render(viewOf({ queue: [...QUEUE, { id: 'q2', text: 'Then run the tests' }] }))
  expect(container.textContent).toContain('Then run the tests')
  expect(container.textContent).toContain('Sends when this reply is done')
  // The computer goes offline with the turn over: the queue's last line says they go once it's back.
  render(viewOf({ status: 'idle', queue: [...QUEUE] }), { offline: true, reason: 'os' })
  expect(container.textContent).not.toContain('Sends when this reply is done')
  expect(container.textContent).toContain("Sends when you're back")
})

// U-05: a queued Arabic or Hebrew message reads right to left in its row, its ellipsis on the side it ends.
test("a queued message's text takes its direction from the text", () => {
  render(viewOf({ queue: [{ id: 'q2', text: 'مرحبا بالعالم' }] }))
  const text = [...container.querySelectorAll('[aria-label="Queued messages"] [dir="auto"]')]
  expect(text.map((t) => t.textContent)).toEqual(['مرحبا بالعالم'])
})
