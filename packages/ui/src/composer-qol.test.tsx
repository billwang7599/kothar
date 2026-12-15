// @vitest-environment jsdom
// The message box's keyboard helpers: ↑/↓ through the messages sent in the chat.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Composer } from './chat/composer.tsx'
import { historyStep, sentMessages } from './chat/message-history.ts'
import type { ChatView, Item, modelMenu } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  localStorage.clear()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const MENU = { value: undefined, choices: [], levels: [], thinking: undefined, runnable: true } as unknown as ReturnType<typeof modelMenu>
const chat = (items: Item[] = []): ChatView =>
  ({ id: 'c1', name: 'demo', folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00.000Z', status: 'idle', items, draft: '', queue: [] }) as unknown as ChatView

type Extra = { pending?: Parameters<typeof Composer>[0]['pending']; attach?: (files: File[]) => Promise<void>; unattach?: Parameters<typeof Composer>[0]['unattach'] }

function renderComposer(items: Item[] = [], extra: Extra = {}) {
  const submit = vi.fn((_text: string, _steer?: boolean) => true)
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <Composer
              chat={chat(items)}
              connected
              pending={extra.pending ?? []}
              unattach={extra.unattach ?? (() => {})}
              attach={extra.attach ?? (async () => {})}
              canSend
              canQueue={false}
              canChange
              steers={false}
              questionWaits={false}
              menu={MENU}
              setModel={() => {}}
              stop={() => {}}
              submit={submit}
              interrupt={() => {}}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  return { submit }
}

const box = () => container.querySelector<HTMLTextAreaElement>('textarea')!
function type(text: string, caret = text.length) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), text)
    box().setSelectionRange(caret, caret)
    box().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const press = (key: string, more: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more })
  act(() => {
    box().dispatchEvent(event)
  })
  return event
}
const caretAt = (at: number) => act(() => box().setSelectionRange(at, at))
const quoteCards = () => [...container.querySelectorAll('[data-quote-card]:not([data-leaving])')].map((c) => c.textContent)

const SENT: Item[] = [
  { kind: 'user', text: 'first' },
  { kind: 'note', text: 'ok' },
  { kind: 'user', text: 'second\nwith two lines' },
  { kind: 'user', text: 'second\nwith two lines' },
  { kind: 'user', text: '   ' },
  { kind: 'user', text: 'third' },
]

test('sentMessages keeps what the user sent, oldest first, without blanks or back-to-back repeats', () => {
  expect(sentMessages(SENT)).toEqual(['first', 'second\nwith two lines', 'third'])
})

test('historyStep goes back from the newest, stops at the oldest and comes forward to the draft', () => {
  expect(historyStep(3, undefined, -1)).toBe(2)
  expect(historyStep(3, undefined, 1)).toBeUndefined()
  expect(historyStep(3, 0, -1)).toBe(0)
  expect(historyStep(3, 1, 1)).toBe(2)
  expect(historyStep(3, 2, 1)).toBe('draft')
  expect(historyStep(0, undefined, -1)).toBeUndefined()
})

test('↑ in an empty box brings back earlier messages, and ↓ steps forward to the empty box', () => {
  renderComposer(SENT)
  expect(press('ArrowUp').defaultPrevented).toBe(true)
  expect(box().value).toBe('third')
  expect(box().selectionStart).toBe(0)
  press('ArrowUp')
  expect(box().value).toBe('second\nwith two lines')
  press('ArrowUp')
  expect(box().value).toBe('first')
  // At the oldest, ↑ stays there.
  press('ArrowUp')
  expect(box().value).toBe('first')
  // ↓ needs the caret at the end; at the start it moves the caret as usual.
  expect(press('ArrowDown').defaultPrevented).toBe(false)
  expect(box().value).toBe('first')
  caretAt(box().value.length)
  press('ArrowDown')
  expect(box().value).toBe('second\nwith two lines')
  caretAt(box().value.length)
  press('ArrowDown')
  caretAt(box().value.length)
  press('ArrowDown')
  expect(box().value).toBe('')
})

test('↑ with something typed, or anywhere but the start, moves the caret and never replaces the draft', () => {
  renderComposer(SENT)
  type('my draft\nsecond line')
  expect(press('ArrowUp').defaultPrevented).toBe(false)
  caretAt(0)
  expect(press('ArrowUp').defaultPrevented).toBe(false)
  expect(box().value).toBe('my draft\nsecond line')
})

test('↑ with a modifier is left alone, and a chat with nothing sent leaves ↑ to the caret', () => {
  renderComposer(SENT)
  expect(press('ArrowUp', { metaKey: true }).defaultPrevented).toBe(false)
  expect(press('ArrowUp', { altKey: true }).defaultPrevented).toBe(false)
  expect(box().value).toBe('')
  renderComposer([])
  expect(press('ArrowUp').defaultPrevented).toBe(false)
})

test('editing a past message keeps the edit: ↓ no longer steps, and Enter sends the edited text', () => {
  const { submit } = renderComposer(SENT)
  press('ArrowUp')
  type('third, edited')
  expect(press('ArrowDown').defaultPrevented).toBe(false)
  expect(box().value).toBe('third, edited')
  press('Enter')
  expect(submit).toHaveBeenCalledWith('third, edited', false)
})

test('a past message with quotes comes back with its quotes as cards, and ↓ brings back the draft quotes', () => {
  renderComposer([{ kind: 'user', text: '> quoted bit\n\nmy reply' }])
  press('ArrowUp')
  expect(box().value).toBe('my reply')
  expect(quoteCards()).toHaveLength(1)
  caretAt(box().value.length)
  press('ArrowDown')
  expect(box().value).toBe('')
  expect(quoteCards()).toHaveLength(0)
})
