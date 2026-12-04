// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ChatStatus, ClientMessage, QueuedMessage } from '@kothar/core/shared'
import { QueuedMessages } from './chat/above-composer.tsx'
import { Composer, composerWords, stopHint } from './chat/composer.tsx'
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

type Options = { status?: ChatStatus; steers?: boolean; questionWaits?: boolean; queue?: QueuedMessage[] }

function renderComposer({ status = 'idle', steers = false, questionWaits = false, queue = [] }: Options = {}) {
  const submit = vi.fn((_text: string, _steer?: boolean) => true)
  const interrupt = vi.fn()
  const busy = status !== 'idle'
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <Composer
              chat={viewOf({ status, queue })}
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
              stop={() => {}}
              submit={submit}
              interrupt={interrupt}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  return { submit, interrupt }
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

describe('composerWords', () => {
  test("say what Enter and Send do in each state, on a Mac and elsewhere", () => {
    expect(composerWords({ status: 'idle', steers: true, questionWaits: false })).toEqual({
      placeholder: 'Message',
      hint: 'Enter to send · Shift+Enter for a new line',
    })
    expect(composerWords({ status: 'running', steers: true, questionWaits: false }, true)).toEqual({
      placeholder: 'Working… Enter steers it in at the next step',
      hint: 'Steers it into the running turn at its next step. ⌥↩\uFE0E queues it for after the turn instead.',
    })
    expect(composerWords({ status: 'waiting', steers: true, questionWaits: true }, false)).toEqual({
      placeholder: 'Waiting for your answer… Enter steers it in at the next step',
      hint: 'Steers it into the turn, which is paused until you answer the question above. Alt+Enter queues it for after the turn instead.',
    })
    expect(composerWords({ status: 'waiting', steers: false, questionWaits: false }, true)).toEqual({
      placeholder: 'Waiting for your approval… Enter queues it for after this turn',
      hint: 'Sends it when this turn ends. ⌘↩\uFE0E interrupts and sends it now instead.',
    })
    expect(composerWords({ status: 'stopping', steers: false, questionWaits: false })).toEqual({
      placeholder: 'Stopping… Enter queues it for the next turn',
      hint: 'Queues it for the next turn',
    })
  })

  test("Stop's hint says Enter in an empty box sends what's queued, only when it would", () => {
    expect(stopHint(true, true)).toMatch(/Enter in the empty box stops it and sends what's queued\.$/)
    expect(stopHint(true)).not.toMatch(/queued/)
  })
})

/** The toolbar's buttons, by visible label (icon buttons by aria-label), in order. */
const buttons = () =>
  [...container.querySelectorAll('[data-composer-toolbar] button')].map((b) => b.textContent || b.getAttribute('aria-label'))
const disabled = (name: string) => buttonNamed(name)!.disabled

describe('the composer', () => {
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
  ] as const)('%s (steers: %s): Stop and Send, the same before and after typing, with no line of text', (status, steers) => {
    renderComposer({ status, steers })
    const before = buttons()
    expect(before.slice(-2)).toEqual([status === 'stopping' ? 'Stopping…' : 'Stop', 'Send'])
    expect(disabled('Send')).toBe(true)
    const shape = container.querySelector('[data-composer-toolbar]')!.innerHTML.replace(/ ?disabled=""/g, '')
    type('more')
    expect(buttons()).toEqual(before)
    expect(disabled('Send')).toBe(false)
    expect(container.querySelector('[data-composer-toolbar]')!.innerHTML.replace(/ ?disabled=""/g, '')).toBe(shape)
    expect(container.querySelector('[data-composer-teach]')).toBeNull()
    expect(buttonNamed('Steer')).toBeUndefined()
    expect(buttonNamed('Queue')).toBeUndefined()
  })

  test('running on a steering engine: Send steers, like Enter; ⌥Enter queues', () => {
    const { submit } = renderComposer({ status: 'running', steers: true })
    expect(placeholder()).toBe('Working… Enter steers it in at the next step')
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

  test('running on an engine that cannot steer: Send queues, like Enter', () => {
    const { submit } = renderComposer({ status: 'running' })
    expect(placeholder()).toBe('Working… Enter queues it for after this turn')
    type('later')
    act(() => buttonNamed('Send')!.click())
    expect(submit.mock.calls).toEqual([['later', false]])
  })

  test('while a question waits, the placeholder says Enter steers when it does', () => {
    renderComposer({ status: 'waiting', steers: true, questionWaits: true })
    expect(placeholder()).toBe('Waiting for your answer… Enter steers it in at the next step')
    renderComposer({ status: 'waiting', questionWaits: true })
    expect(placeholder()).toBe('Waiting for your answer… Enter queues it for after this turn')
  })

  test('stopping: Enter queues', () => {
    renderComposer({ status: 'stopping', steers: true })
    expect(placeholder()).toBe('Stopping… Enter queues it for the next turn')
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

  test('there is no ⋯ beside Stop: Stop’s hint says ⌘Enter interrupts and sends', () => {
    renderComposer({ status: 'running', steers: true })
    expect(container.querySelector('[data-send-menu]')).toBeNull()
    expect(container.querySelector('[aria-label="More ways to send"]')).toBeNull()
    const stop = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Stop')!
    expect(stop.closest('[data-hint]') ?? stop.hasAttribute('data-hint')).toBeTruthy()
    expect(stopHint(true)).toMatch(/^Stops the turn\. ⌘↩\uFE0E? in the message box stops it and sends what you typed\.$/)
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
      { id: 's1', text: 'use y', steering: true, takeBack: true },
      { id: 'q1', text: 'later' },
    ])
    const takeBack = container.querySelector<HTMLButtonElement>('[aria-label="Take back"]')!
    const remove = container.querySelector<HTMLButtonElement>('[aria-label="Remove queued message"]')!
    for (const button of [takeBack, remove]) expect(button.className).toContain('size-24')
    act(() => takeBack.click())
    act(() => remove.click())
    expect(sent).toEqual([
      { type: 'chat.unqueue', chatId: 'c1', id: 's1' },
      { type: 'chat.unqueue', chatId: 'c1', id: 'q1' },
    ])
  })

  test("a steer the engine can't drop has no × and says so", () => {
    renderQueue([{ id: 's1', text: 'use y', steering: true }])
    expect(container.querySelector('[aria-label="Take back"]')).toBeNull()
    expect(container.textContent).toContain("With the engine, can't be taken back")
  })
})
