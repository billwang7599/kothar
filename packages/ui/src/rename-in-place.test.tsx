// @vitest-environment jsdom
// Renaming in place (name-field.tsx, PATTERNS.md → Renaming): a space's name turns into a field in its row,
// opened from the ⋯, F2 or (spaces) a double-click, with no dialog. Enter or clicking away saves, Esc cancels.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage } from '@kothar/core/shared'
import { setToastSink } from './controls.tsx'
import { NAME_MAX, NameField } from './name-field.tsx'
import { ChatNav } from './sidebar.tsx'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
let sent: ClientMessage[]
let asked: number

beforeEach(() => {
  localStorage.clear()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  sent = []
  asked = 0
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
})

const chat = (change: Partial<ChatView>): ChatView => ({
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
  ...change,
})
const SITE = chat({ id: 's', name: 'website', order: 0 })
const TAXES = chat({ id: 't', name: 'taxes', order: 0 })

function render(connected = true) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <ChatNav
              chats={[SITE, TAXES]}
              selectedId=""
              connected={connected}
              send={(m) => sent.push(m)}
              select={() => {}}
              askName={() => void asked++}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const key = (el: Element, k: string, init: KeyboardEventInit = {}) =>
  act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })))
const rowOf = (id: string) => container.querySelector<HTMLButtonElement>(`button[data-chat-id="${id}"]`)!
const field = () => container.querySelector<HTMLInputElement>('input[data-name-field]')
const type = (input: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const pickRename = (label: string) => {
  act(() => container.querySelector<HTMLButtonElement>(`[aria-label="More for ${label}"]`)!.click())
  act(() => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent === 'Rename')!.click())
}

test('Rename on a space’s ⋯ turns its name into a field in the row, selected; Enter saves, with no dialog', async () => {
  render()
  pickRename('taxes')
  const input = field()!
  expect(input.getAttribute('aria-label')).toBe('Rename taxes')
  expect(input.closest('[data-renaming="t"]')).not.toBeNull()
  expect(document.activeElement).toBe(input)
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'taxes'.length])
  expect(input.maxLength).toBe(NAME_MAX)
  type(input, '  taxes 2026 ')
  key(input, 'Enter')
  expect(sent).toEqual([{ type: 'chat.rename', chatId: 't', name: 'taxes 2026' }])
  expect(field()).toBeNull()
  expect(asked).toBe(0)
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  // Focus goes back to the row, so the keyboard carries on from where it was.
  expect(document.activeElement).toBe(rowOf('t'))
})

test('a name being typed as the connection goes stays in its field, is saved only once it’s back, and never takes the cursor again', () => {
  const toasts: string[] = []
  setToastSink((t) => toasts.push(t.message))
  const other = document.body.appendChild(document.createElement('textarea'))
  render()
  key(rowOf('t'), 'F2')
  const input = field()!
  type(input, 'receipts')
  render(false)
  expect(field()).toBe(input)
  expect(document.activeElement).toBe(input)
  key(input, 'Enter')
  expect([sent, field()?.value, toasts.length]).toEqual([[], 'receipts', 1])
  expect(toasts[0]).toContain('Not renamed')
  // The user goes on to write a message; the connection comes back, and rows are drawn again.
  act(() => other.focus())
  expect([sent, field()?.value]).toEqual([[], 'receipts'])
  render(true)
  render(true)
  expect(document.activeElement).toBe(other)
  expect(field()).toBe(input)
  act(() => input.focus())
  key(input, 'Enter')
  expect(sent).toEqual([{ type: 'chat.rename', chatId: 't', name: 'receipts' }])
  expect(field()).toBeNull()
  setToastSink()
  other.remove()
})

test('offline, a name left as it was closes its field, and no new one opens', () => {
  render()
  key(rowOf('t'), 'F2')
  render(false)
  act(() => field()!.blur())
  expect([field(), sent]).toEqual([null, []])
  key(rowOf('t'), 'F2')
  expect(field()).toBeNull()
})

test('Esc puts the name back; clicking away saves; an empty or unchanged name saves nothing', () => {
  render()
  key(rowOf('t'), 'F2')
  type(field()!, 'gone')
  key(field()!, 'Escape')
  expect(field()).toBeNull()
  key(rowOf('t'), 'F2')
  type(field()!, 'receipts')
  act(() => field()!.blur())
  expect(sent).toEqual([{ type: 'chat.rename', chatId: 't', name: 'receipts' }])
  key(rowOf('t'), 'F2')
  type(field()!, '   ')
  key(field()!, 'Enter')
  key(rowOf('t'), 'F2')
  key(field()!, 'Enter')
  expect(sent).toHaveLength(1)
})

test('F2 or a double-click on a space starts it; Enter while composing (Japanese, Chinese) doesn’t save', () => {
  render()
  act(() => void rowOf('s').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true })))
  expect(field()?.getAttribute('aria-label')).toBe('Rename website')
  key(field()!, 'Escape')
  expect(rowOf('t').getAttribute('aria-keyshortcuts')).toContain('F2')
  key(rowOf('t'), 'F2')
  type(field()!, '税金')
  key(field()!, 'Enter', { isComposing: true })
  expect(field()).not.toBeNull()
  expect(sent).toEqual([])
})

test('offline, a space’s name can’t be opened for renaming', () => {
  render(false)
  key(rowOf('t'), 'F2')
  expect(field()).toBeNull()
})

test('the field keeps its keys and clicks to itself, and saves once', () => {
  const done = vi.fn()
  const cancel = vi.fn()
  const onKeyDown = vi.fn()
  const onClick = vi.fn()
  act(() =>
    root.render(
      // oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- a stand-in row
      <div onKeyDown={onKeyDown} onClick={onClick}>
        <NameField label="Rename note" initial="Draft" done={done} cancel={cancel} />
      </div>,
    ),
  )
  const input = field()!
  key(input, 'ArrowDown', { altKey: true })
  act(() => input.click())
  expect(onKeyDown).not.toHaveBeenCalled()
  expect(onClick).not.toHaveBeenCalled()
  type(input, 'Plan')
  key(input, 'Enter')
  act(() => input.blur())
  expect(done.mock.calls).toEqual([['Plan']])
  expect(cancel).not.toHaveBeenCalled()
})
