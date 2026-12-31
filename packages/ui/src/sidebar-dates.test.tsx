// @vitest-environment jsdom
// The sidebar sorts spaces by itself (space-order.ts): Pinned in the user's own order, then Today, Last 7 days, Last 30
// days and Older by when they last wrote to each, holding still under the pointer and while a space is being named.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ClientMessage } from '@kothar/core/shared'
import { nthSpace, spaceOrder, stepSpace } from './nav.ts'
import { ChatNav } from './sidebar.tsx'
import { openOlder, reloadOlder } from './space-order.ts'
import { dragOnto, pointer, stackRows } from './reorder-test-rows.ts'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
let sent: ClientMessage[]

// A Thursday, midday, by the computer's own clock.
const NOW = new Date(2026, 11, 31, 12)
const ago = (days: number, hour = 9) => new Date(2026, 11, 31 - days, hour).toISOString()

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW })
  localStorage.clear()
  reloadOlder()
  Element.prototype.scrollIntoView = vi.fn()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  sent = []
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const chat = (id: string, wroteAt: string, change: Partial<ChatView> = {}): ChatView => ({
  id,
  name: id,
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: ago(300),
  wroteAt,
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
  ...change,
})

const TODAY = chat('today', ago(0))
const WEEK = chat('week', ago(3))
const MONTH = chat('month', ago(20))
const OLD = chat('old', ago(60))
const OLDER = chat('older', ago(90))
const PIN = chat('pin', ago(200), { pinned: true, order: 0 })
const PIN2 = chat('pin2', ago(1), { pinned: true, order: 1 })
const ALL = [OLDER, MONTH, PIN2, TODAY, OLD, PIN, WEEK]

function render(chats: ChatView[], { selectedId = '', connected = true } = {}) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <ChatNav chats={chats} selectedId={selectedId} connected={connected} send={(m) => sent.push(m)} select={() => {}} askName={() => {}} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const nav = () => host.querySelector('nav')!
const row = (id: string) => host.querySelector<HTMLButtonElement>(`button[data-chat-id="${id}"]`)
/** The list top to bottom: headings as "# Today", rows by id. */
const listed = () =>
  [...nav().querySelectorAll<HTMLElement>('h2, button[data-chat-id]')].map((el) =>
    el.tagName === 'H2' ? `# ${el.querySelector('button span')?.textContent ?? el.textContent}` : el.dataset.chatId!,
  )
const older = () => host.querySelector<HTMLButtonElement>('[data-older]')!
const over = (el: Element, type = 'pointerover', pointerType = 'mouse') =>
  act(() => void el.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: type !== 'pointerleave' }), { pointerType })))
const key = (el: Element, k: string, init: KeyboardEventInit = {}) =>
  act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })))
const menuItems = (name: string) => {
  act(() => host.querySelector<HTMLButtonElement>(`[aria-label="More for ${name}"]`)!.click())
  return [...document.querySelectorAll<HTMLElement>('[role="option"]')]
}

describe('sections', () => {
  test('Pinned in the user’s order, then by when they last wrote; Older is folded, and only sections with spaces show', async () => {
    render(ALL)
    expect(listed()).toEqual(['# Pinned', 'pin', 'pin2', '# Today', 'today', '# Last 7 days', 'week', '# Last 30 days', 'month', '# Older'])
    act(() => older().click())
    expect(listed().slice(-3)).toEqual(['# Older', 'old', 'older'])
    render([TODAY, MONTH])
    await vi.waitFor(() => expect(listed()).toEqual(['# Today', 'today', '# Last 30 days', 'month']))
  })

  test('days are the calendar’s: last night is not today, however few hours ago', () => {
    render([chat('late', ago(1, 23)), chat('early', ago(0, 0)), chat('seven', ago(7, 0)), chat('eight', ago(8, 23)), chat('thirty', ago(30, 0)), chat('ahead', ago(-1))])
    expect(listed()).toEqual(['# Today', 'ahead', 'early', '# Last 7 days', 'late', 'seven', '# Last 30 days', 'eight', 'thirty'])
  })

  test('a finished answer, a subagent and a running turn move nothing; writing to a space does', () => {
    const helper = chat('helper', ago(0, 11), { parentId: 'week', worker: true })
    render([TODAY, { ...WEEK, doneAt: ago(0, 11), status: 'running' }, helper])
    expect(listed()).toEqual(['# Today', 'today', '# Last 7 days', 'week', 'helper'])
    const node = row('week')
    render([TODAY, { ...WEEK, wroteAt: ago(0, 11) }, helper])
    expect(listed().slice(0, 4)).toEqual(['# Today', 'week', 'helper', 'today'])
    // The same row, so focus in it stays and it can glide there.
    expect(row('week')).toBe(node)
  })

  test('a core from before the date was sent: when it last finished, else when it was made', () => {
    const { wroteAt: _, ...none } = WEEK
    render([{ ...none, id: 'made', createdAt: ago(2) }, { ...none, id: 'done', doneAt: ago(0) }])
    expect(listed()).toEqual(['# Today', 'done', '# Last 7 days', 'made'])
  })
})

describe('Older', () => {
  test('is a heading that folds, and stays as the user left it after a reload', () => {
    render(ALL)
    expect(older().closest('h2')).not.toBeNull()
    expect(older().getAttribute('aria-expanded')).toBe('false')
    expect(older().textContent).toContain('2')
    act(() => older().click())
    expect(older().getAttribute('aria-expanded')).toBe('true')
    reloadOlder()
    render([...ALL])
    expect(row('old')).not.toBeNull()
    act(() => older().click())
    expect(older().getAttribute('aria-expanded')).toBe('false')
  })

  test('with nothing above it, it’s open until folded: a folded list would look empty', () => {
    render([OLD, OLDER])
    expect(listed()).toEqual(['# Older', 'old', 'older'])
    act(() => older().click())
    expect(older().getAttribute('aria-expanded')).toBe('false')
  })

  test('folded, it says when something in it needs the user, runs or is unread, a subagent’s too', () => {
    const dot = () => host.querySelector('[data-older-dot]')
    render(ALL)
    expect(dot()).toBeNull()
    render([TODAY, OLD, { ...OLDER, doneAt: ago(0) }])
    expect(dot()!.getAttribute('aria-label')).toBe('unread')
    render([TODAY, { ...OLD, status: 'running' }, { ...OLDER, doneAt: ago(0) }])
    expect(dot()!.getAttribute('aria-label')).toBe('running')
    render([TODAY, { ...OLD, status: 'running' }, OLDER, chat('sub', ago(0), { parentId: 'older', worker: true, status: 'waiting' })])
    expect(dot()!.getAttribute('aria-label')).toBe('waiting on you')
    act(() => older().click())
    expect(dot()).toBeNull()
  })

  test('folded, it still shows the open space, whose dot is then its own', async () => {
    render([TODAY, { ...OLD, status: 'running' }, OLDER], { selectedId: 'old' })
    expect(listed()).toEqual(['# Today', 'today', '# Older', 'old'])
    expect(host.querySelector('[data-older-dot]')).toBeNull()
    render([TODAY, OLD, OLDER], { selectedId: 'today' })
    vi.useRealTimers()
    await vi.waitFor(() => expect(row('old')).toBeNull())
  })

  test('→ and ← open and fold it from the keyboard', () => {
    render(ALL)
    act(() => older().focus())
    key(older(), 'ArrowRight')
    expect(older().getAttribute('aria-expanded')).toBe('true')
    key(older(), 'ArrowLeft')
    expect(older().getAttribute('aria-expanded')).toBe('false')
  })
})

describe('the list holds still', () => {
  const written = [TODAY, { ...WEEK, wroteAt: ago(0, 11) }]
  const before = ['# Today', 'today', '# Last 7 days', 'week']
  const after = ['# Today', 'week', 'today']

  test('while the pointer is over it, and catches up once it leaves; a new space still shows, and pinning still moves', async () => {
    render([TODAY, WEEK])
    over(row('today')!)
    render(written)
    expect(listed()).toEqual(before)
    render([...written, chat('new', ago(0, 12))])
    expect(listed()).toEqual(['# Today', 'new', 'today', '# Last 7 days', 'week'])
    render([TODAY, { ...WEEK, wroteAt: ago(0, 11), pinned: true, order: 0 }])
    expect(listed().slice(0, 2)).toEqual(['# Pinned', 'week'])
    render(written)
    over(nav(), 'pointerleave')
    await vi.waitFor(() => expect(listed()).toEqual(after))
  })

  test('also when the pointer was there before the spaces were, and for a space that comes while it is', async () => {
    render([])
    over(nav())
    render([TODAY, WEEK])
    render(written)
    expect(listed()).toEqual(before)
    const late = chat('late', ago(2))
    render([...written, late])
    render([...written, { ...late, wroteAt: ago(0, 12) }])
    expect(listed()).toEqual(['# Today', 'today', '# Last 7 days', 'late', 'week'])
    over(nav(), 'pointerleave')
    await vi.waitFor(() => expect(listed()).toEqual(['# Today', 'late', 'week', 'today']))
  })

  test('not for a finger, which doesn’t rest there, nor for a menu the list opened elsewhere on the page', () => {
    render([TODAY, WEEK])
    over(row('today')!, 'pointerover', 'touch')
    render(written)
    expect(listed()).toEqual(after)
    render([TODAY, WEEK])
    const option = menuItems('today')[0]!
    over(option)
    render(written)
    expect(listed()).toEqual(after)
  })

  test('while a space is being named: its field, what’s typed and the focus stay', () => {
    render([TODAY, WEEK])
    key(row('week')!, 'F2')
    const field = host.querySelector<HTMLInputElement>('[data-name-field]')!
    field.value = 'half typed'
    render(written)
    expect(listed()).toEqual(['# Today', 'today', '# Last 7 days'])
    expect(host.querySelector('[data-name-field]')).toBe(field)
    expect(document.activeElement).toBe(field)
    expect(field.value).toBe('half typed')
    key(field, 'Enter')
    expect(sent).toEqual([{ type: 'chat.rename', chatId: 'week', name: 'half typed' }])
    expect(listed()).toEqual(after)
    expect(document.activeElement).toBe(row('week'))
  })

  test('the number keys and next/previous space follow what it shows, not what it will', () => {
    render([TODAY, WEEK])
    over(row('today')!)
    render(written)
    expect(nthSpace(written, 1)).toBe('today')
    expect(stepSpace(written, 'today', 1)).toBe('week')
    over(nav(), 'pointerleave')
    expect(nthSpace(written, 1)).toBe('week')
  })
})

describe('a new day', () => {
  test('moves spaces on at midnight, with one timer that rarely looks', () => {
    vi.setSystemTime(new Date(2026, 11, 31, 23, 50))
    render([TODAY, WEEK])
    expect(listed()).toEqual(['# Today', 'today', '# Last 7 days', 'week'])
    act(() => void vi.advanceTimersByTime(10 * 60_000))
    expect(listed()).toEqual(['# Last 7 days', 'today', 'week'])
    // Through the next day: twice an hour, no more.
    const timers = vi.spyOn(globalThis, 'setTimeout')
    act(() => void vi.advanceTimersByTime(10 * 3_600_000))
    expect(timers.mock.calls.length).toBeLessThanOrEqual(21)
  })

  test('also when the computer slept through it: as the window is looked at again', () => {
    render([TODAY, WEEK])
    vi.setSystemTime(new Date(2027, 0, 1, 8))
    act(() => void window.dispatchEvent(new Event('focus')))
    expect(listed()).toEqual(['# Last 7 days', 'today', 'week'])
  })

  test('waits for the pointer to leave, and leaves no timer once the sidebar is gone', () => {
    render([TODAY, WEEK])
    over(row('today')!)
    vi.setSystemTime(new Date(2027, 0, 1, 8))
    act(() => void window.dispatchEvent(new Event('focus')))
    expect(listed()).toContain('# Today')
    over(nav(), 'pointerleave')
    expect(listed()).toEqual(['# Last 7 days', 'today', 'week'])
    act(() => root.unmount())
    const left = vi.getTimerCount()
    act(() => void vi.advanceTimersByTime(3_600_000))
    expect(vi.getTimerCount()).toBeLessThanOrEqual(left)
    root = createRoot(host)
  })
})

describe('Pinned', () => {
  const PINS = [PIN, PIN2, chat('pin3', ago(0), { pinned: true, order: 2 }), WEEK]

  test('only the pinned ones are dragged or moved with ⌥↑ / ⌥↓', () => {
    stackRows()
    render(PINS)
    expect(['pin', 'pin2', 'pin3', 'week'].map((id) => row(id)!.hasAttribute('data-movable'))).toEqual([true, true, true, false])
    dragOnto(row('pin3')!, row('pin')!, 'before')()
    expect(sent).toEqual([{ type: 'chat.move', chatId: 'pin3', pinned: true, index: 0 }])
    sent = []
    dragOnto(row('week')!, row('pin')!, 'before')()
    key(row('week')!, 'ArrowUp', { altKey: true })
    expect(sent).toEqual([])
  })

  test('⌥↑ / ⌥↓ move one place, saying where, and stop at the ends', () => {
    render(PINS)
    key(row('pin2')!, 'ArrowUp', { altKey: true })
    key(row('pin')!, 'ArrowUp', { altKey: true })
    expect(sent).toEqual([{ type: 'chat.move', chatId: 'pin2', pinned: true, index: 0 }])
    expect(host.querySelector('[data-reorder-said]')!.textContent).toBe('pin is already first')
  })

  test('Escape mid-drag puts it back; offline nothing is dragged', () => {
    stackRows()
    render(PINS)
    dragOnto(row('pin3')!, row('pin')!, 'before')
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(host.querySelector('[data-dragging]')).toBeNull()
    pointer(row('pin3')!, 'pointerup', 0)
    render(PINS, { connected: false })
    expect(row('pin')!.hasAttribute('data-movable')).toBe(false)
    expect(sent).toEqual([])
  })

  test('a space’s menu: Rename, Pin or Unpin, Delete…, and nothing about groups or an archive', () => {
    render(PINS)
    const items = menuItems('week')
    expect(items.map((i) => i.textContent)).toEqual(['Rename', 'Pin', 'Delete…'])
    act(() => items[1]!.click())
    expect(sent).toEqual([{ type: 'chat.move', chatId: 'week', pinned: true, index: 3 }])
    const pinned = menuItems('pin').slice(-3)
    act(() => pinned[1]!.click())
    expect(pinned[1]!.textContent).toBe('Unpin')
    expect(sent.at(-1)).toEqual({ type: 'chat.move', chatId: 'pin', pinned: false })
  })
})

test('shortcuts step through what the sidebar shows: a folded Older is skipped but for the open space', () => {
  const ids = (chats: ChatView[]) => spaceOrder(chats).map((c) => c.id)
  expect(ids(ALL)).toEqual(['pin', 'pin2', 'today', 'week', 'month', 'old', 'older'])
  expect(nthSpace(ALL, 5)).toBe('month')
  expect(nthSpace(ALL, 6)).toBeUndefined()
  expect(stepSpace(ALL, 'month', 1)).toBeUndefined()
  expect(stepSpace(ALL, 'older', -1)).toBe('month')
  act(() => openOlder(true))
  expect(nthSpace(ALL, 6)).toBe('old')
  expect(stepSpace(ALL, 'month', 1)).toBe('old')
})
