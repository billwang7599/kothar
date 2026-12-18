// @vitest-environment jsdom
// While an extension waits on the user (a plan to approve), the box reads as the user's turn: no red Stop, no
// "working" shimmer, and words that say what Enter does without a "when" a narrow box would cut (sweep2 PL-04, PL-05).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ChatStatus } from '@kothar/core/shared'
import { briefPlaceholder, Composer, composerWords, WAITS_ON_YOU_WORDS, type WaitsOn } from './chat/composer.tsx'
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

const MENU = { value: undefined, choices: [], levels: [], thinking: undefined, runnable: true } as unknown as ReturnType<typeof modelMenu>

const viewOf = (status: ChatStatus): ChatView => ({
  id: 'c1',
  name: 'demo',
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status,
  items: [],
  draft: '',
  queue: [],
})

function renderComposer(status: ChatStatus, waitsOn?: WaitsOn, questionWaits = false) {
  const stop = vi.fn()
  const submit = vi.fn(() => true)
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <Composer
              chat={viewOf(status)}
              connected
              pending={[]}
              unattach={() => {}}
              attach={async () => {}}
              canSend={status === 'idle'}
              canQueue={status !== 'idle'}
              canChange={status === 'idle'}
              steers={false}
              questionWaits={questionWaits}
              waitsOn={waitsOn}
              menu={MENU}
              setModel={() => {}}
              stop={stop}
              submit={submit}
              interrupt={() => {}}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  return { stop, submit }
}

const box = () => container.querySelector<HTMLTextAreaElement>('textarea')!
const button = () => container.querySelector<HTMLButtonElement>('[data-send-or-stop]')!
function type(text: string) {
  act(() => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    set.call(box(), text)
    box().dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('a plan (or another extension) waiting on the user', () => {
  test('the box reads as your turn: its own placeholder, Send in place of a red Stop, no working shimmer', () => {
    renderComposer('waiting', 'you')
    expect(box().placeholder).toBe(WAITS_ON_YOU_WORDS.placeholder)
    expect(container.querySelector('.shimmer')).toBeNull()
    expect(button().getAttribute('data-send-or-stop')).toBe('send')
    expect(container.querySelector('[data-stop]')).toBeNull()
    // Nothing typed yet: Send is there but not ready.
    expect(button().disabled).toBe(true)
    type('Skip step 4, I will do it')
    expect(button().disabled).toBe(false)
  })

  test('its words never say "after this turn", and a narrow box keeps them whole', () => {
    for (const steers of [false, true]) {
      const words = composerWords({ status: 'waiting', steers, questionWaits: false, waitsOn: 'you' })
      expect(words).toEqual(WAITS_ON_YOU_WORDS)
      expect(words.placeholder).not.toMatch(/turn|Waiting/)
      expect(briefPlaceholder(words.placeholder)).toBe(words.placeholder)
    }
  })

  test('Esc in the empty box still stops, as its hint says', () => {
    const { stop } = renderComposer('waiting', 'you')
    expect(WAITS_ON_YOU_WORDS.hint).toContain('Esc stops')
    act(() => void box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(stop).toHaveBeenCalledOnce()
  })

  test('a running turn, an approval and a question keep their Stop and words', () => {
    renderComposer('running')
    expect(button().getAttribute('data-send-or-stop')).toBe('stop')
    renderComposer('waiting')
    expect(button().getAttribute('data-send-or-stop')).toBe('stop')
    expect(container.textContent).toContain('Waiting for your approval…')
    renderComposer('waiting', 'you', true)
    expect(button().getAttribute('data-send-or-stop')).toBe('stop')
    renderComposer('waiting', 'connection')
    expect(button().getAttribute('data-send-or-stop')).toBe('stop')
  })
})
