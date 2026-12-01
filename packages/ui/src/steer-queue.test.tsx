// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ChatStatus, ClientMessage, QueuedMessage } from '@kothar/core/shared'
import { QueuedMessages } from './chat/above-composer.tsx'
import { Composer, composerWords } from './chat/composer.tsx'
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
const teach = () => container.querySelector('[data-composer-teach]')?.textContent ?? null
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
  test('say what Enter does in each state, on a Mac and elsewhere', () => {
    expect(composerWords({ status: 'idle', steers: true, questionWaits: false })).toEqual({ placeholder: 'Message', button: 'Send' })
    expect(composerWords({ status: 'running', steers: true, questionWaits: false }, true)).toEqual({
      placeholder: 'Working… Enter steers it in at the next step',
      button: 'Steer',
      teach: '⌥↩\uFE0E to queue it for after this turn instead',
    })
    expect(composerWords({ status: 'waiting', steers: true, questionWaits: true }, false)).toMatchObject({
      placeholder: 'Waiting for your answer… Enter steers it in at the next step',
      teach: 'The turn is paused until you answer the question above',
    })
    expect(composerWords({ status: 'waiting', steers: false, questionWaits: false }, true)).toEqual({
      placeholder: 'Waiting for your approval… Enter queues it for after this turn',
      button: 'Queue',
      teach: '⌘↩\uFE0E to interrupt and send instead',
    })
    expect(composerWords({ status: 'stopping', steers: false, questionWaits: false })).toEqual({
      placeholder: 'Stopping… Enter queues it for the next turn',
      button: 'Queue',
    })
  })

  test("teach that Enter in an empty box sends what's queued now", () => {
    expect(composerWords({ status: 'running', steers: true, questionWaits: false, queued: 1 }).teach).toBe(
      "Enter in the empty box stops the turn and sends what's queued",
    )
    expect(composerWords({ status: 'running', steers: true, questionWaits: false, queued: 1, typed: true }, true).teach).toBe(
      '⌥↩\uFE0E to queue it for after this turn instead',
    )
  })
})

describe('the composer', () => {
  test('idle: Send, a plain placeholder and no teaching line', () => {
    renderComposer()
    expect(placeholder()).toBe('Message')
    expect(teach()).toBeNull()
    type('hi')
    expect(buttonNamed('Send')).toBeDefined()
    expect(container.querySelector('[data-send-menu]')).toBeNull()
  })

  test('running on a steering engine: the button says Steer and steers, like Enter; ⌥Enter queues', () => {
    const { submit } = renderComposer({ status: 'running', steers: true })
    expect(placeholder()).toBe('Working… Enter steers it in at the next step')
    expect(teach()).toMatch(/to queue it for after this turn instead$/)
    type('use y')
    expect(buttonNamed('Queue')).toBeUndefined()
    act(() => buttonNamed('Steer')!.click())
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

  test('running on an engine that cannot steer: Queue, and the line teaches interrupt and send', () => {
    const { submit } = renderComposer({ status: 'running' })
    expect(placeholder()).toBe('Working… Enter queues it for after this turn')
    expect(teach()).toMatch(/to interrupt and send instead$/)
    type('later')
    act(() => buttonNamed('Queue')!.click())
    expect(submit.mock.calls).toEqual([['later', false]])
  })

  test('while a question waits, the placeholder says Enter steers when it does', () => {
    renderComposer({ status: 'waiting', steers: true, questionWaits: true })
    expect(placeholder()).toBe('Waiting for your answer… Enter steers it in at the next step')
    renderComposer({ status: 'waiting', questionWaits: true })
    expect(placeholder()).toBe('Waiting for your answer… Enter queues it for after this turn')
  })

  test('stopping: Enter queues and there is no teaching line', () => {
    renderComposer({ status: 'stopping', steers: true })
    expect(placeholder()).toBe('Stopping… Enter queues it for the next turn')
    expect(teach()).toBeNull()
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

  test('the ⋯ beside Stop offers Interrupt and send with its keys, greyed out until there is something to send', () => {
    const { submit, interrupt } = renderComposer({ status: 'running', steers: true })
    const trigger = container.querySelector<HTMLButtonElement>('[data-send-menu]')!
    expect(trigger.getAttribute('aria-label')).toBe('More ways to send')
    expect(trigger.className).toContain('size-24')
    const open = () => act(() => void trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    open()
    let item = document.querySelector('[role="menuitem"]')!
    expect(item.textContent).toMatch(/^Interrupt and send/)
    expect(item.querySelector('kbd')?.textContent).toMatch(/↩|Enter/)
    expect(item.hasAttribute('data-disabled')).toBe(true)
    act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    type('now please')
    open()
    item = document.querySelector('[role="menuitem"]')!
    expect(item.hasAttribute('data-disabled')).toBe(false)
    act(() => (item as HTMLElement).click())
    expect(submit).toHaveBeenCalledWith('now please', false)
    expect(interrupt).toHaveBeenCalledOnce()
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
