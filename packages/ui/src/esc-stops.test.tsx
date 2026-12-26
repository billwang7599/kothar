// @vitest-environment jsdom
// Esc in a subagent's own view, which has no message box, stops it as its Stop button does, and never when the key was
// meant for something else: a turn stopped by accident is worse than a key that does nothing.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import type { ChatStatus } from '@kothar/core/shared'
import { WorkerBar } from './chat/above-composer.tsx'
import { ESC_GUARD_MS } from './esc-stops.ts'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
let now: number
let stop: ReturnType<typeof vi.fn<() => void>>
beforeEach(() => {
  now = 10_000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  stop = vi.fn()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

// Loaded once here, so each view hears Esc a moment after it's drawn (the act below waits for that).
beforeAll(() => import('./esc-anywhere.ts'))
const show = (status: ChatStatus = 'running', connected = true) =>
  act(async () =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <Tooltip.Provider>
          <WorkerBar chat={{ id: 'w1', name: 'Docs', status } as ChatView} parentName="Website" busy={status !== 'idle'} connected={connected} stop={stop} />
        </Tooltip.Provider>
      </LazyMotion>,
    ),
  )
const press = (target: EventTarget = document.body, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init })
  act(() => void target.dispatchEvent(event))
  return event
}
const add = (html: string) => {
  document.body.insertAdjacentHTML('beforeend', html)
  return document.body.lastElementChild as HTMLElement
}
/** Long after the last press, so only what's asked about decides. */
const later = () => (now += ESC_GUARD_MS * 4)

test('Esc stops a running subagent from its own view, on the page or on the sidebar row that opened it', async () => {
  await show()
  expect(press().defaultPrevented).toBe(true)
  expect(stop).toHaveBeenCalledTimes(1)
  later()
  press(add('<aside><button>Docs</button></aside>').querySelector('button')!)
  expect(stop).toHaveBeenCalledTimes(2)
  // It waits on an approval: the button stops it then too.
  await show('waiting')
  later()
  press()
  expect(stop).toHaveBeenCalledTimes(3)
})

test('not while it’s stopping (a force stop takes a click), idle or out of reach, nor once its view is gone', async () => {
  for (const [status, connected] of [['stopping', true], ['idle', true], ['running', false]] as const) {
    await show(status, connected)
    later()
    expect(press().defaultPrevented).toBe(false)
  }
  await show()
  act(() => root.render(null))
  later()
  press()
  expect(stop).not.toHaveBeenCalled()
})

test.each([
  ['a menu', '<div role="menu"></div>'],
  ['a list', '<div role="listbox"></div>'],
  ['a dialog', '<div role="dialog"></div>'],
  ['a side sheet', '<div data-sheet></div>'],
  ['the find bar', '<div data-find-bar></div>'],
  ['the Quote button', '<button data-quote-selection></button>'],
  ['a widened panel', '<aside data-dock="x" data-wide="true"></aside>'],
])('Esc with %s open only closes it, and a quick second Esc still doesn’t stop', async (_what, html) => {
  await show()
  const open = add(html)
  // It closes on this very press, before the window hears the key.
  document.addEventListener('keydown', () => open.remove(), { once: true, capture: true })
  press()
  expect(open.isConnected).toBe(false)
  now += 200
  press()
  expect(stop).not.toHaveBeenCalled()
  later()
  press()
  expect(stop).toHaveBeenCalledOnce()
})

test.each([
  ['a field', '<input>'],
  ['a text box', '<textarea></textarea>'],
  ['an editor', '<div contenteditable="true"></div>'],
  ['a panel in a sidebar', '<div role="tabpanel" tabindex="0"></div>'],
  ['a panel beside the chat', '<aside data-dock="x" tabindex="0"></aside>'],
  ['an extension’s card', '<div data-note-view="plan" tabindex="0"></div>'],
])('Esc in %s is that place’s own', async (_what, html) => {
  await show()
  press(add(html))
  expect(stop).not.toHaveBeenCalled()
})

test('nor a press something took, the key held down, one with a modifier, or one that ends an IME word', async () => {
  await show()
  const taker = add('<button>Rename</button>')
  taker.addEventListener('keydown', (e) => e.preventDefault())
  press(taker)
  // One that goes no further (a drag put back) is noted all the same.
  later()
  const drag = (e: Event) => e.stopPropagation()
  document.addEventListener('keydown', drag, { once: true })
  press()
  now += 200
  press()
  for (const init of [{ repeat: true }, { metaKey: true }, { shiftKey: true }, { isComposing: true }]) {
    later()
    press(document.body, init)
  }
  expect(stop).not.toHaveBeenCalled()
})
