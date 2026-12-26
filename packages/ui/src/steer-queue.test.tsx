// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ChatStatus, ClientMessage, ComposerToggleInfo, QueuedMessage } from '@kothar/core/shared'
import { QueuedMessages } from './chat/queued-messages.tsx'
import { Composer, composerWords, stopHint } from './chat/composer.tsx'
import { ESC_GUARD_MS, escStops } from './esc-stops.ts'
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
  document.body.innerHTML = ''
})

const MENU = { value: undefined, choices: [], levels: [], thinking: undefined, runnable: true } as unknown as ReturnType<
  typeof modelMenu
>

const viewOf = (chat: Partial<ChatView>): ChatView => ({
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
  ...chat,
})

type Options = { status?: ChatStatus; steers?: boolean; questionWaits?: boolean; queue?: QueuedMessage[]; toggles?: ComposerToggleInfo[]; togglesStale?: boolean; turnModes?: string[] }

function renderComposer({ status = 'idle', steers = false, questionWaits = false, queue = [], toggles, togglesStale, turnModes }: Options = {}) {
  const submit = vi.fn((_text: string, _steer?: boolean) => true)
  const interrupt = vi.fn()
  const stop = vi.fn()
  const busy = status !== 'idle'
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <Composer
              chat={viewOf({ status, queue, turnModes })}
              toggles={toggles}
              togglesStale={togglesStale}
              connected
              pending={[]}
              unattach={() => {}}
              attach={async () => {}}
              canSend={!busy}
              canQueue={busy}
              canChange={!busy}
              steers={steers && (status === 'running' || status === 'waiting')}
              questionWaits={questionWaits}
              menu={MENU}
              setModel={() => {}}
              stop={stop}
              submit={submit}
              interrupt={interrupt}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  return { submit, interrupt, stop }
}

const box = () => container.querySelector<HTMLTextAreaElement>('textarea')!
const placeholder = () => box().placeholder || box().getAttribute('aria-placeholder')
const buttonNamed = (name: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === name)
function type(text: string) {
  act(() => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    set.call(box(), text)
    box().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
function press(init: KeyboardEventInit) {
  act(() => void box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init })))
}
function escape() {
  act(() => void box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
}

describe('composerWords', () => {
  test("say what Enter and Send do in each state, on a Mac and elsewhere", () => {
    expect(composerWords({ status: 'idle', steers: true, questionWaits: false })).toEqual({
      placeholder: 'Message',
      hint: 'Enter to send · Shift+Enter for a new line',
    })
    expect(composerWords({ status: 'running', steers: true, questionWaits: false }, true)).toEqual({
      placeholder: 'Working… Type to add to this turn',
      hint: 'Adds it to this turn · ⌥↩\uFE0E queues · Esc stops',
    })
    expect(composerWords({ status: 'waiting', steers: true, questionWaits: true }, false)).toEqual({
      placeholder: 'Answer above, or type to add to this turn',
      hint: 'Adds it to this turn once you answer the question · Alt+Enter queues · Esc stops',
    })
    expect(composerWords({ status: 'waiting', steers: false, questionWaits: false }, true)).toEqual({
      placeholder: 'Waiting for your approval… Enter sends it after this turn',
      hint: 'Sends it after this turn · ⌘↩\uFE0E sends now · Esc stops',
    })
    expect(composerWords({ status: 'stopping', steers: false, questionWaits: false })).toEqual({
      placeholder: 'Stopping… Enter sends it once it’s stopped',
      hint: 'Sends it once the turn stops',
    })
  })

  test("Stop's hint says it stops this reply only, and that what waits goes next, unless an open edit holds it", () => {
    expect(stopHint()).toBe('Stops this reply · Esc')
    expect(stopHint([{ byUser: true }])).toBe('Stops this reply · Esc. Your waiting message goes next')
    expect(stopHint([{ byUser: true }, {}, { byUser: true }])).toBe('Stops this reply · Esc. What’s waiting goes next')
    // Only a subagent's report or another space's message.
    expect(stopHint([{}])).toBe('Stops this reply · Esc. What’s waiting goes next')
    expect(stopHint([{ byUser: true, editing: true }])).toBe('Stops this reply · Esc')
  })
})

/** The toolbar's buttons, by visible label (icon buttons by aria-label), in order. */
const buttons = () =>
  [...container.querySelectorAll('[data-composer-toolbar] button')].map((b) => b.textContent || b.getAttribute('aria-label'))
const disabled = (name: string) => buttonNamed(name)!.disabled

describe('the composer', () => {
  test('a click on Send leaves no timer behind once the box has gone', () => {
    vi.useFakeTimers()
    try {
      renderComposer()
      type('hi')
      act(() => buttonNamed('Send')!.click())
      // Past the box's other, shorter waits: only the second Send is held for is still running.
      act(() => vi.advanceTimersByTime(900))
      expect(vi.getTimerCount()).toBe(1)
      act(() => root.render(null))
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  test('idle: Send, a plain placeholder and no extra line of text', () => {
    renderComposer()
    expect(placeholder()).toBe('Message')
    expect(container.querySelector('[data-composer-teach]')).toBeNull()
    // More stands in for Attach (and the modes) only in a narrow box; CSS hides one or the other.
    expect(buttons()).toEqual(['Attach files', 'More', 'Send'])
    type('hi')
    expect(buttons()).toEqual(['Attach files', 'More', 'Send'])
    expect(container.querySelector('[data-send-menu]')).toBeNull()
  })

  test.each([
    ['running', true],
    ['running', false],
    ['waiting', true],
    ['stopping', false],
  ] as const)('%s (steers: %s): one round button, Stop while the box is empty and Send once something is typed', (status, steers) => {
    renderComposer({ status, steers })
    const stopName = status === 'stopping' ? 'Stopping…' : 'Stop'
    expect(buttons()).toEqual(['Attach files', 'More', stopName])
    expect(disabled(stopName)).toBe(false)
    const slot = container.querySelector('[data-send-or-stop]')!
    type('more')
    expect(buttons()).toEqual(['Attach files', 'More', 'Send'])
    expect(disabled('Send')).toBe(false)
    // The same button: focus and its place in the row stay; only its face and name change.
    expect(container.querySelector('[data-send-or-stop]')).toBe(slot)
    expect(slot.getAttribute('data-send-or-stop')).toBe('send')
    type('   ')
    expect(buttons()).toEqual(['Attach files', 'More', stopName])
    expect(container.querySelector('[data-composer-teach]')).toBeNull()
    expect(buttonNamed('Steer')).toBeUndefined()
    expect(buttonNamed('Queue')).toBeUndefined()
  })

  test('Esc in the box stops a running turn, typed text or not; not while stopping or when idle', () => {
    const { stop, submit } = renderComposer({ status: 'running', steers: true })
    type('half a thought')
    escape()
    expect(stop).toHaveBeenCalledOnce()
    expect(box().value).toBe('half a thought')
    expect(submit).not.toHaveBeenCalled()
    const stopping = renderComposer({ status: 'stopping' })
    escape()
    expect(stopping.stop).not.toHaveBeenCalled()
    const idle = renderComposer()
    escape()
    expect(idle.stop).not.toHaveBeenCalled()
  })

  test('Esc leaves an open menu or dialog alone', () => {
    const { stop } = renderComposer({ status: 'running' })
    const menu = document.body.appendChild(document.createElement('div'))
    menu.setAttribute('role', 'menu')
    escape()
    expect(stop).not.toHaveBeenCalled()
    menu.remove()
    escape()
    expect(stop).toHaveBeenCalledOnce()
  })

  test('a quick second Esc, after one that closed a popup, does not stop; a deliberate one later does', () => {
    let now = 10_000
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    try {
      const { stop } = renderComposer({ status: 'running' })
      // A popup (say ⌘O search) open over the chat; its Esc closes it and puts the cursor back in the box.
      const sheet = document.body.appendChild(document.createElement('div'))
      sheet.setAttribute('role', 'dialog')
      const field = sheet.appendChild(document.createElement('input'))
      act(() => void field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
      sheet.remove()
      act(() => box().focus())
      now += 120
      escape()
      expect(stop).not.toHaveBeenCalled()
      now += ESC_GUARD_MS
      escape()
      expect(stop).toHaveBeenCalledOnce()
    } finally {
      clock.mockRestore()
    }
  })

  test('Esc in the box with no popup before it stops at once', () => {
    const { stop } = renderComposer({ status: 'running' })
    escape()
    expect(stop).toHaveBeenCalledOnce()
    expect(escStops(-Infinity, 0)).toBe(true)
    expect(escStops(1_000, 1_000 + ESC_GUARD_MS - 1)).toBe(false)
    expect(escStops(1_000, 1_000 + ESC_GUARD_MS)).toBe(true)
  })

  test('clicking Stop stops; after a click on Send, Send stays (greyed) so a second click never stops', () => {
    const { stop, submit } = renderComposer({ status: 'running', steers: true })
    act(() => buttonNamed('Stop')!.click())
    expect(stop).toHaveBeenCalledOnce()
    type('use y')
    act(() => buttonNamed('Send')!.click())
    // The test's submit doesn't clear the box; type it empty, as a real send does.
    type('')
    expect(buttons().at(-1)).toBe('Send')
    expect(disabled('Send')).toBe(true)
    // React makes pointerleave from pointerout to somewhere outside.
    const slotBox = container.querySelector('[data-send-or-stop]')!.parentElement!
    act(() => void slotBox.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body })))
    expect(buttons().at(-1)).toBe('Stop')
    expect(submit).toHaveBeenCalledWith('use y', true)
    expect(stop).toHaveBeenCalledOnce()
  })

  test('running on a steering engine: Send steers, like Enter; ⌥Enter queues', () => {
    const { submit } = renderComposer({ status: 'running', steers: true })
    expect(placeholder()).toBe('Working… Type to add to this turn')
    type('use y')
    act(() => buttonNamed('Send')!.click())
    type('then z')
    press({ altKey: true })
    type('and w')
    press({})
    expect(submit.mock.calls).toEqual([
      ['use y', true],
      ['then z', false],
      ['and w', true],
    ])
  })

  test('with Plan first picked, says it goes after this turn, unless the turn is in it too; ⌘Enter sends it now', () => {
    const plan = (on: boolean): ComposerToggleInfo[] => [{ extension: 'plan', id: 'plan', label: 'Plan first', on }]
    const after = 'Working… Enter sends it after this turn'
    const into = 'Working… Type to add to this turn'
    renderComposer({ status: 'running', steers: true, toggles: plan(false) })
    expect(placeholder()).toBe(into)
    renderComposer({ status: 'running', steers: true, toggles: plan(true), turnModes: ['plan\nplan'] })
    expect(placeholder()).toBe(into)
    // The last chat's modes, until this one's arrive.
    renderComposer({ status: 'running', steers: true, toggles: plan(true), togglesStale: true })
    expect(placeholder()).toBe(into)
    const { submit, interrupt } = renderComposer({ status: 'running', steers: true, toggles: plan(true) })
    expect(placeholder()).toBe(after)
    type('plan it')
    press({ metaKey: true })
    expect(submit.mock.calls).toEqual([['plan it', false]])
    expect(interrupt).toHaveBeenCalledOnce()
  })

  test('running on an engine that cannot steer: Send queues, like Enter', () => {
    const { submit } = renderComposer({ status: 'running' })
    expect(placeholder()).toBe('Working… Enter sends it after this turn')
    type('later')
    act(() => buttonNamed('Send')!.click())
    expect(submit.mock.calls).toEqual([['later', false]])
  })

  test('while a question waits, the placeholder says Enter steers when it does', () => {
    renderComposer({ status: 'waiting', steers: true, questionWaits: true })
    expect(placeholder()).toBe('Answer above, or type to add to this turn')
    renderComposer({ status: 'waiting', questionWaits: true })
    expect(placeholder()).toBe('Waiting for your answer… Enter sends it after this turn')
  })

  test('stopping: Enter queues', () => {
    renderComposer({ status: 'stopping', steers: true })
    expect(placeholder()).toBe('Stopping… Enter sends it once it’s stopped')
  })

  test('⌘Enter with nothing to send, or only spaces, neither sends nor interrupts', () => {
    const { submit, interrupt } = renderComposer({ status: 'running' })
    press({ metaKey: true, ctrlKey: true })
    type('   \n  ')
    press({ metaKey: true, ctrlKey: true })
    expect(submit).not.toHaveBeenCalled()
    expect(interrupt).not.toHaveBeenCalled()
    type('now please')
    press({ metaKey: true, ctrlKey: true })
    expect(submit).toHaveBeenCalledWith('now please', false)
    expect(interrupt).toHaveBeenCalledOnce()
  })

  test('there is no ⋯ beside Stop, and its hint is short', () => {
    renderComposer({ status: 'running', steers: true })
    expect(container.querySelector('[data-send-menu]')).toBeNull()
    expect(container.querySelector('[aria-label="More ways to send"]')).toBeNull()
    const stop = buttonNamed('Stop')!
    expect(stop.closest('[data-hint]') ?? stop.hasAttribute('data-hint')).toBeTruthy()
  })
})

describe('pending rows', () => {
  function renderQueue(queue: QueuedMessage[]) {
    const sent: ClientMessage[] = []
    act(() =>
      root.render(
        <LazyMotion features={domAnimation} strict>
          <MotionConfig transition={{ duration: 0 }}>
            <Tooltip.Provider>
              <QueuedMessages chat={viewOf({ status: 'running', queue })} connected send={(m) => sent.push(m)} />
            </Tooltip.Provider>
          </MotionConfig>
        </LazyMotion>,
      ),
    )
    return sent
  }

  test('a queued message and a steer the engine can drop each have a named 24 px ×', () => {
    const sent = renderQueue([
      { id: 's1', text: 'use y', steering: true, takeBack: true, byUser: true },
      { id: 'q1', text: 'later' },
    ])
    const takeBack = container.querySelector<HTMLButtonElement>('[aria-label="Take back"]')!
    const remove = container.querySelector<HTMLButtonElement>('[aria-label="Remove queued message"]')!
    for (const button of [takeBack, remove]) expect(button.className).toContain('size-24')
    act(() => takeBack.click())
    act(() => remove.click())
    expect(sent).toEqual([
      { type: 'chat.unqueue', chatId: 'c1', id: 's1', confirms: true },
      { type: 'chat.unqueue', chatId: 'c1', id: 'q1' },
    ])
  })

  test("a steer the engine can't drop has no × and says so", () => {
    renderQueue([{ id: 's1', text: 'use y', steering: true }])
    expect(container.querySelector('[aria-label="Take back"]')).toBeNull()
    expect(container.textContent).toContain("With the engine, can't be taken back")
  })
})
