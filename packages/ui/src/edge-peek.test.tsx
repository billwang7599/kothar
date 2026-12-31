// @vitest-environment jsdom
// The closed left sidebar peeks out while the mouse rests at the window's left edge or on its button (edge-peek.tsx).
// The whole window is drawn (main.tsx) with the open chat stubbed and counted: a peek must never draw it. What a real
// browser decides (where things sit, the slide) is only checked by its classes here: jsdom lays nothing out.
import { act, createElement } from 'react'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import type { CoreMessage } from '@kothar/core/shared'
import { BUTTON_REST_MS, EDGE_REST_MS, GRACE_MS, PAST_EDGE_MS } from './edge-peek.tsx'
import { showInbox } from './inbox-shown.ts'
import type { Action } from './state.ts'

// Before anything is imported, as Motion keeps the requestAnimationFrame it finds then: the slides run on this clock too.
vi.hoisted(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] }))
const drawn = vi.hoisted(() => ({ chat: 0 }))
const core = vi.hoisted(() => ({ receive: undefined as undefined | ((action: Action) => void) }))
vi.mock('./connection.ts', async (original) => ({
  ...(await original<typeof import('./connection.ts')>()),
  useCore: (receive: (action: Action) => void) => {
    core.receive = receive
    return () => {}
  },
}))
// The open chat: its header's button, as chat/header.tsx has it, and a message box.
vi.mock('./chat.tsx', async () => {
  const { PanelToggle } = await import('./controls.tsx')
  return {
    Chat: ({ chat, sidebarOpen, toggleSidebar }: { chat: { id: string }; sidebarOpen: boolean; toggleSidebar: () => void }) => {
      drawn.chat++
      return createElement(
        'div',
        { 'data-test-chat': chat.id },
        createElement('header', null, createElement(PanelToggle, { side: 'left', label: 'Left sidebar', noun: 'left sidebar', open: sidebarOpen, toggle: toggleSidebar, action: 'toggleSidebar' })),
        createElement('textarea', { 'aria-label': 'Message' }),
      )
    },
  }
})
// The intro, over at once.
vi.mock('./setup-views.tsx', async (original) => ({
  ...(await original<typeof import('./setup-views.tsx')>()),
  SetupScreen: ({ open, close }: { open: boolean; close: () => void }) => {
    if (open) queueMicrotask(close)
    return null
  },
}))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const info = (id: string, name: string) => ({ id, name, folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00.000Z' })
const SIDEBAR_OPEN_KEY = 'kothar.sidebarOpen'

const peek = () => document.querySelector<HTMLElement>('[data-peek]')
const docked = () => document.querySelector<HTMLElement>('[data-side-panel="left"]')
const chat = () => document.querySelector<HTMLElement>('[data-test-chat]')!
const box = () => document.querySelector<HTMLTextAreaElement>('textarea')!
const toggle = () => chat().querySelector<HTMLButtonElement>('[aria-label="Left sidebar"]')!
const row = (id: string) => document.querySelector<HTMLButtonElement>(`button[data-chat-id="${id}"]`)!

const mouse = (type: string, on: Element, clientX: number, init: PointerEventInit = {}) =>
  act(() => void on.dispatchEvent(new PointerEvent(type, { bubbles: type !== 'pointerleave', cancelable: true, pointerType: 'mouse', clientX, clientY: 300, ...init })))
const move = (on: Element, x: number, init?: PointerEventInit) => mouse('pointermove', on, x, init)
const away = () => move(chat(), 600)
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const key = (k: string, init: KeyboardEventInit = {}, on: Element = document.activeElement ?? document.body) =>
  act(() => void on.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })))
const shortcut = () => {
  const mac = /Mac/.test(navigator.platform)
  key('[', { code: 'BracketLeft', metaKey: mac, ctrlKey: !mac })
}
/** Long enough for any slide to end. */
const slid = () => wait(1000)

async function peekOut() {
  away()
  move(chat(), 2)
  await wait(EDGE_REST_MS)
  expect(peek()).not.toBeNull()
}
/** Stands in for a popup some part of the window opened. */
function layer(role: string) {
  const el = document.body.appendChild(document.createElement('div'))
  el.setAttribute('role', role)
  el.dataset.state = 'open'
  return el
}
const resize = (px: number) =>
  act(() => {
    vi.stubGlobal('innerWidth', px)
    window.dispatchEvent(new Event('resize'))
  })

beforeAll(async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('innerWidth', 1200)
  Element.prototype.scrollIntoView = vi.fn()
  localStorage.setItem('kothar.selectedChat', 's1')
  localStorage.setItem(SIDEBAR_OPEN_KEY, 'false')
  document.body.appendChild(document.createElement('div')).id = 'root'
  await act(async () => void (await import('./main.tsx')))
  act(() => core.receive!({ type: 'connection', connected: true } as Action))
  act(() =>
    core.receive!({
      type: 'snapshot',
      chats: ['s1', 's2'].map((id) => ({ ...info(id, `Space ${id}`), status: 'idle', entries: [], from: 0, draft: '', queue: [] })),
      engines: [],
      accounts: [],
      extensions: [],
      modelLists: { chat: [], workers: [] },
      groups: [],
      memory: {},
      workers: {},
      corePrompts: [],
      workFolder: { path: '/tmp/work', defaultPath: '/tmp/work', canSandbox: true },
      themes: [],
      installed: [],
      communityExtensions: false,
      marketplace: false,
      restart: { changes: [], canRestart: true },
    } as unknown as CoreMessage as Action),
  )
  // The window opens on Home; these are about a chat's.
  act(() => showInbox(false))
}, 120_000)

afterEach(async () => {
  for (const el of document.querySelectorAll('body > [role]')) el.remove()
  resize(1200)
  if (localStorage.getItem(SIDEBAR_OPEN_KEY) === 'true') shortcut()
  away()
  key('Escape')
  await slid()
  expect(peek() ?? docked()).toBeNull()
})

afterAll(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.clear()
})

test('resting at the left edge slides the sidebar out over the chat; leaving it slides it away', async () => {
  act(() => box().focus())
  away()
  const before = drawn.chat
  move(chat(), 2)
  await wait(EDGE_REST_MS - 1)
  expect(peek()).toBeNull()
  await wait(1)
  // Out of the row, so the chat keeps its place and width; no scrim, and nothing goes inert.
  expect(peek()!.className).toContain('absolute')
  expect(peek()!.contains(row('s2'))).toBe(true)
  expect(document.querySelector('[data-sheet-keep], [inert], [data-sheet]')).toBeNull()
  expect(document.activeElement).toBe(box())

  move(row('s2'), 100)
  await wait(PAST_EDGE_MS * 2)
  expect(peek()).not.toBeNull()
  away()
  await wait(GRACE_MS - 1)
  expect(peek()!.className).not.toContain('pointer-events-none')
  await wait(1)
  expect(peek()!.className).toContain('pointer-events-none')
  await slid()
  // Gone from the page, so Tab can't reach it.
  expect(peek()).toBeNull()
  expect(document.activeElement).toBe(box())
  expect(drawn.chat).toBe(before)
  expect(localStorage.getItem(SIDEBAR_OPEN_KEY)).toBe('false')
})

test('passing by opens nothing, and a small overshoot keeps it open', async () => {
  away()
  move(chat(), 2)
  await wait(EDGE_REST_MS - 20)
  away()
  await slid()
  expect(peek()).toBeNull()

  await peekOut()
  away()
  await wait(GRACE_MS - 50)
  move(peek()!, 200)
  await slid()
  expect(peek()).not.toBeNull()

  // Gone while the mouse was elsewhere: a flick straight back to the edge, with no move between, opens it again.
  away()
  await slid()
  expect(peek()).toBeNull()
  move(chat(), 2)
  await wait(EDGE_REST_MS)
  expect(peek()).not.toBeNull()
  // Esc with the mouse still at the edge: it stays away until the mouse has been elsewhere.
  key('Escape')
  await slid()
  move(chat(), 3)
  await slid()
  expect(peek()).toBeNull()
})

test('going past the window’s left edge and back keeps it out; staying away closes it', async () => {
  await peekOut()
  mouse('pointerleave', document.documentElement, -3)
  await wait(PAST_EDGE_MS - 50)
  move(peek()!, 1)
  await slid()
  expect(peek()).not.toBeNull()
  mouse('pointerleave', document.documentElement, -3)
  await wait(PAST_EDGE_MS)
  await slid()
  expect(peek()).toBeNull()
  // Coming back in by the edge and resting there opens it again.
  move(chat(), 1)
  await wait(EDGE_REST_MS)
  expect(peek()).not.toBeNull()
})

test('on its way out through the edge, the mouse opens nothing', async () => {
  away()
  move(chat(), 2)
  mouse('pointerleave', document.documentElement, -3)
  await slid()
  expect(peek()).toBeNull()
})

test('the header’s button opens it after a longer rest; pressed first, it only clicks', async () => {
  away()
  move(toggle(), 24)
  await wait(BUTTON_REST_MS - 1)
  expect(peek()).toBeNull()
  await wait(1)
  expect(peek()).not.toBeNull()
  away()
  await wait(GRACE_MS)
  await slid()

  move(toggle(), 24)
  mouse('pointerdown', toggle(), 24, { buttons: 1 })
  await slid()
  expect(peek() ?? docked()).toBeNull()
})

test.each(['button', 'shortcut'])('its %s pins a peek open: the same panel, beside the chat', async (how) => {
  await peekOut()
  const panel = peek()!
  const list = row('s2')
  if (how === 'button') act(() => toggle().click())
  else shortcut()
  expect(peek()).toBeNull()
  expect(docked()).toBe(panel)
  expect(row('s2')).toBe(list)
  expect(panel.className).toContain('shrink-0')
  expect(panel.className).not.toContain('absolute')
  // Over the chat until the chat has made room, then an ordinary docked sidebar.
  expect(panel.className).toContain('z-30')
  await slid()
  expect(panel.className).not.toContain('z-30')
  expect(panel.style.marginRight).toBe('0px')
  expect(panel.style.marginTop).toBe('0px')
  expect(localStorage.getItem(SIDEBAR_OPEN_KEY)).toBe('true')
  away()
  await slid()
  expect(docked()).toBe(panel)
  // Closed with the mouse at the edge, it doesn't come straight back.
  move(panel, 3)
  shortcut()
  await slid()
  move(chat(), 4)
  await slid()
  expect(peek() ?? docked()).toBeNull()
})

test('picking a space opens it and puts the peek away', async () => {
  await peekOut()
  act(() => row('s2').click())
  await slid()
  expect(chat().dataset.testChat).toBe('s2')
  expect(peek()).toBeNull()
  await peekOut()
  act(() => row('s1').click())
  await slid()
  expect(chat().dataset.testChat).toBe('s1')
})

test('Esc closes it and gives focus back; an Esc a menu takes first leaves it', async () => {
  act(() => box().focus())
  await peekOut()
  const menu = layer('menu')
  key('Escape')
  await slid()
  expect(peek()).not.toBeNull()
  menu.remove()
  act(() => row('s2').focus())
  key('Escape')
  await slid()
  expect(peek()).toBeNull()
  expect(document.activeElement).toBe(box())
})

test('it stays while something in it is in use: a menu, the keyboard, a drag', async () => {
  await peekOut()
  const menu = layer('listbox')
  away()
  await slid()
  expect(peek()).not.toBeNull()
  // The menu goes with no move of the mouse: letting go of its button is enough.
  menu.remove()
  mouse('pointerup', chat(), 600)
  await wait(GRACE_MS)
  await slid()
  expect(peek()).toBeNull()

  // Under an open menu the page isn't hit: a mouse back over the sidebar still counts as on it once the menu goes.
  await peekOut()
  vi.spyOn(peek()!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 44, 232, 756))
  const list = layer('listbox')
  away()
  move(document.documentElement, 100)
  key('Escape')
  list.remove()
  act(() => void document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', bubbles: true })))
  await slid()
  expect(peek()).not.toBeNull()
  away()
  await slid()
  expect(peek()).toBeNull()

  await peekOut()
  key('Tab')
  act(() => row('s2').focus())
  away()
  await slid()
  expect(peek()).not.toBeNull()
  act(() => box().focus())
  await wait(GRACE_MS)
  await slid()
  expect(peek()).toBeNull()

  // Focus a click left on a row, or a menu gave back to its button on Esc, doesn't hold it.
  await peekOut()
  mouse('pointerdown', row('s2'), 100)
  act(() => row('s2').focus())
  key('Escape', {}, layer('menu'))
  document.querySelector('body > [role="menu"]')!.remove()
  away()
  await slid()
  expect(peek()).toBeNull()

  await peekOut()
  move(chat(), 700, { buttons: 1 })
  await slid()
  expect(peek()).not.toBeNull()
})

test('it never opens with a button down, under a dialog or menu, behind Settings, or by touch', async () => {
  away()
  move(chat(), 2, { buttons: 1 })
  await slid()
  move(chat(), 3)
  await slid()
  expect(peek()).toBeNull()

  for (const role of ['dialog', 'alertdialog', 'menu']) {
    const el = layer(role)
    away()
    move(chat(), 2)
    await slid()
    expect(peek()).toBeNull()
    el.remove()
  }

  away()
  move(chat(), 2, { pointerType: 'touch' })
  await slid()
  expect(peek()).toBeNull()
})

test('with the sidebar open, or no reason to listen, the edge does nothing', async () => {
  shortcut()
  await slid()
  away()
  move(docked()!, 2)
  await slid()
  expect(peek()).toBeNull()
  expect(docked()).not.toBeNull()
})

test('in a window too narrow to dock it, it peeks the same, and its button opens the usual sheet in place', async () => {
  resize(560)
  await peekOut()
  // No close button of its own: the header's stays in reach.
  expect(peek()!.querySelector('[aria-label="Left sidebar"]')).toBeNull()
  act(() => toggle().click())
  const sheet = document.querySelector<HTMLElement>('[data-sheet]')!
  expect(sheet.contains(row('s2'))).toBe(true)
  // Already out, so it doesn't slide in again.
  expect(sheet.style.transform).not.toContain('-100%')
  expect(peek()).toBeNull()
  await slid()
  key('Escape')
  await slid()
  expect(document.querySelector('[data-sheet]')).toBeNull()
  expect(localStorage.getItem(SIDEBAR_OPEN_KEY)).toBe('false')
})
