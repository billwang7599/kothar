// @vitest-environment jsdom
// Kothar on a phone or tablet (DESIGN.md → Touch): Return on a touch keyboard, the list over the chat filling a phone,
// the chat header's back button, and the keyboard's insets. matchMedia is faked per test: jsdom has none.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Composer } from './chat/composer.tsx'
import { PanelToggle, KeptSheet, SidePanel } from './controls.tsx'
import { PHONE_QUERY, POPUP_INSET, typesByTouch, usePhone } from './layout.ts'
import { followKeyboard, keyboardInsets, pageHeight, rootInset, shownArea, showFocusedField } from './viewport.ts'
import type { ChatView, modelMenu } from './state.ts'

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
  vi.unstubAllGlobals()
})

/** A device whose media queries answer as listed: 'touch' (no hover, a finger) and 'phone' (PHONE_QUERY). */
function device(...what: ('touch' | 'phone')[]) {
  const matches = (query: string) =>
    (query === PHONE_QUERY && what.includes('phone')) ||
    ((query === '(hover: none) and (pointer: coarse)' || query === '(pointer: coarse)') && what.includes('touch'))
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: matches(query), media: query, addEventListener() {}, removeEventListener() {} }))
}

const MENU = { value: undefined, choices: [], levels: [], thinking: undefined, runnable: true } as unknown as ReturnType<typeof modelMenu>
const chat = { id: 'c1', name: 'demo', folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00.000Z', status: 'idle', items: [], draft: '', queue: [] } as unknown as ChatView

function renderComposer() {
  const submit = vi.fn((_text: string, _steer?: boolean) => true)
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <Composer chat={chat} connected pending={[]} unattach={() => {}} attach={async () => {}} canSend canQueue={false} canChange steers={false} questionWaits={false} menu={MENU} setModel={() => {}} stop={() => {}} submit={submit} interrupt={() => {}} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  return { submit }
}
const box = () => container.querySelector<HTMLTextAreaElement>('textarea')!
function type(text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), text)
    box().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const press = (key: string, more: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more })
  act(() => void box().dispatchEvent(event))
  return event
}

test('on a touch keyboard Return adds a line and leaves sending to Send; ⌘Return still sends', () => {
  device('touch')
  expect(typesByTouch()).toBe(true)
  const { submit } = renderComposer()
  type('two lines')
  const enter = press('Enter')
  expect(enter.defaultPrevented).toBe(false)
  expect(submit).not.toHaveBeenCalled()
  press('Enter', { metaKey: true })
  expect(submit).toHaveBeenCalledWith('two lines', false)
})

test('with a mouse and a keyboard Return sends, as before', () => {
  device()
  const { submit } = renderComposer()
  type('one line')
  expect(press('Enter').defaultPrevented).toBe(true)
  expect(submit).toHaveBeenCalledWith('one line', false)
})

test('Send and Stop take a finger around them on a touch screen (touch-hit), keeping their size', () => {
  renderComposer()
  const send = container.querySelector('[data-send-or-stop]')!
  expect(send.className).toMatch(/\btouch-hit\b/)
  expect(send.className).toMatch(/\bsize-26\b/)
})

function Phone() {
  return <span data-phone={usePhone() ? 'yes' : 'no'} />
}

test('a phone is a finger on a narrow window, never a narrow window alone', () => {
  device()
  act(() => root.render(<Phone />))
  expect(container.querySelector('[data-phone]')!.getAttribute('data-phone')).toBe('no')
  device('touch', 'phone')
  act(() => root.unmount())
  root = createRoot(container)
  act(() => root.render(<Phone />))
  expect(container.querySelector('[data-phone]')!.getAttribute('data-phone')).toBe('yes')
})

test('on a phone the sidebar over the chat fills the window; elsewhere it keeps to its side', () => {
  const draw = (fill: boolean) =>
    act(() =>
      root.render(
        <LazyMotion features={domAnimation} strict>
          {fill ? (
            <KeptSheet side="left" open>
              <aside />
            </KeptSheet>
          ) : (
            <SidePanel side="left" overlay>
              <aside />
            </SidePanel>
          )}
        </LazyMotion>,
      ),
    )
  draw(true)
  const sheet = () => container.querySelector('[data-sheet]')!
  expect(sheet().className).toMatch(/\binset-0\b/)
  draw(false)
  expect(sheet().className).toMatch(/\bleft-0\b/)
  expect(sheet().className).not.toMatch(/\binset-0\b/)
})

test('the chat header’s left toggle is a ‹ named for the list it goes back to, on a phone only', () => {
  const toggle = vi.fn()
  act(() =>
    root.render(
      <Tooltip.Provider>
        <PanelToggle side="left" label="Left sidebar" noun="left sidebar" open={false} toggle={toggle} back="Spaces" />
      </Tooltip.Provider>,
    ),
  )
  const back = container.querySelector<HTMLButtonElement>('button[aria-label="Spaces"]')!
  expect(back).not.toBeNull()
  expect(back.className).toMatch(/\btouch-hit\b/)
  act(() => back.click())
  expect(toggle).toHaveBeenCalledTimes(1)
  act(() =>
    root.render(
      <Tooltip.Provider>
        <PanelToggle side="left" label="Left sidebar" noun="left sidebar" open={false} toggle={toggle} />
      </Tooltip.Provider>,
    ),
  )
  expect(container.querySelector('button[aria-label="Left sidebar"]')).not.toBeNull()
})

test('the keyboard’s cover and the page’s pan come from the visual viewport', () => {
  // An 844 px phone with a 336 px keyboard, the page not panned; then panned 100 px to show a field.
  expect(keyboardInsets(844, { height: 508, offsetTop: 0 })).toEqual({ keyboard: 336, top: 0, hidden: 336 })
  expect(keyboardInsets(844, { height: 508, offsetTop: 100 })).toEqual({ keyboard: 236, top: 100, hidden: 336 })
  // An iPhone's Home Screen app (iOS 26.1): the page pans by all the keyboard hides, so its end is right above it.
  expect(keyboardInsets(812, { height: 399, offsetTop: 413 })).toEqual({ keyboard: 0, top: 413, hidden: 413 })
  // Closed: nothing covered. Rubber-banding past the top never makes a negative pan.
  expect(keyboardInsets(844, { height: 844, offsetTop: -3 })).toEqual({ keyboard: 3, top: 0, hidden: 0 })
  // Pinched to twice the size, half the page shows; no keyboard is up.
  expect(keyboardInsets(844, { height: 422, offsetTop: 0, scale: 2 })).toEqual({ keyboard: 0, top: 0, hidden: 0 })
})

test('the page’s height is its layout’s, since an iPhone’s innerHeight shrinks with the keyboard', () => {
  const page = { documentElement: { clientHeight: 812 } } as Document
  expect(pageHeight({ innerHeight: 399, document: page })).toBe(812)
})

test('#root keeps to the safe area, below the page\'s pan and above the keyboard, which covers the home bar\'s room', () => {
  expect(rootInset({ keyboard: 0, top: 413, hidden: 413 })).toBe(
    'calc(env(safe-area-inset-top) + 413px) env(safe-area-inset-right) max(env(safe-area-inset-bottom) - 413px, 0px) env(safe-area-inset-left)',
  )
  // A popup on a phone pads by the same inset, or the safe area alone before it's known (layout.ts, not viewport.ts).
  expect(rootInset(keyboardInsets(844, { height: 844, offsetTop: 0 }))).toContain('max(env(safe-area-inset-bottom) - 0px, 0px)')
  expect(POPUP_INSET).toContain('max(env(safe-area-inset-bottom), 0px)')
})

test('the keyboard is followed only where the pointer is a finger, and only changes are written', () => {
  const listeners: Record<string, () => void> = {}
  const view = { height: 844, offsetTop: 0, addEventListener: (type: string, fn: () => void) => void (listeners[type] = fn) }
  const set = vi.fn()
  const root = { style: { setProperty: set } }
  expect(followKeyboard({ innerHeight: 844, visualViewport: view as unknown as VisualViewport, matchMedia: () => ({ matches: false }) }, root)).toBe(false)
  expect(set).not.toHaveBeenCalled()
  expect(followKeyboard({ innerHeight: 844, visualViewport: view as unknown as VisualViewport, matchMedia: () => ({ matches: true }) }, root)).toBe(true)
  expect(set).toHaveBeenCalledWith('inset', rootInset({ keyboard: 0, top: 0, hidden: 0 }))
  set.mockClear()
  view.height = 508
  listeners.resize!()
  expect(set).toHaveBeenCalledWith('inset', rootInset({ keyboard: 336, top: 0, hidden: 336 }))
  set.mockClear()
  listeners.scroll!()
  expect(set).not.toHaveBeenCalled()
})

test('layers over the window are told what still shows (keyboard.css), and the focused field is brought back in when it shrinks', () => {
  expect(shownArea({ keyboard: 336, top: 10, hidden: 346 }, 498)).toEqual({ '--shown-top': 'calc(env(safe-area-inset-top) + 10px)', '--shown-bottom': 'max(env(safe-area-inset-bottom) - 346px, 336px)', '--shown-height': '498px' })
  const listeners: Record<string, () => void> = {}
  const view = { height: 844, offsetTop: 0, addEventListener: (type: string, fn: () => void) => void (listeners[type] = fn) }
  const set = vi.fn()
  const shrank = vi.fn()
  followKeyboard({ innerHeight: 844, visualViewport: view as unknown as VisualViewport, matchMedia: () => ({ matches: true }) }, { style: { setProperty() {} } }, { style: { setProperty: set } }, shrank)
  view.height = 508
  listeners.resize!()
  expect(set).toHaveBeenCalledWith('--shown-height', '508px')
  expect(shrank).toHaveBeenCalledTimes(1)
  // A pan, or the keyboard going, never scrolls anything.
  view.offsetTop = 40
  listeners.scroll!()
  view.height = 844
  listeners.resize!()
  expect(shrank).toHaveBeenCalledTimes(1)
})

test('a focused field below its pane’s new end scrolls into it, by the least that shows it', () => {
  container.innerHTML = '<div style="overflow-y: auto"><input></div>'
  const pane = container.firstElementChild as HTMLElement
  const input = pane.firstElementChild as HTMLInputElement
  Object.defineProperties(pane, { scrollHeight: { value: 2000 }, clientHeight: { value: 400 } })
  pane.getBoundingClientRect = () => ({ top: 50, bottom: 450, height: 400 }) as DOMRect
  let top = 500
  input.getBoundingClientRect = () => ({ top: top - pane.scrollTop, bottom: top + 44 - pane.scrollTop, height: 44 }) as DOMRect
  showFocusedField()
  expect(pane.scrollTop).toBe(0)
  input.focus()
  showFocusedField()
  expect(pane.scrollTop).toBe(118)
  // In view already: left alone.
  top = 300
  pane.scrollTop = 0
  showFocusedField()
  expect(pane.scrollTop).toBe(0)
  // Taller than the pane (a long text, a phone on its side): a sliver at either end isn't enough to type in.
  const tall = (at: number) => {
    top = at
    pane.scrollTop = 0
    input.getBoundingClientRect = () => ({ top: top - pane.scrollTop, bottom: top + 600 - pane.scrollTop, height: 600 }) as DOMRect
    showFocusedField()
    return pane.scrollTop
  }
  expect(tall(430)).toBe(380)
  expect(tall(-530)).toBe(-380)
  expect(tall(200)).toBe(0)
})
