// @vitest-environment jsdom
// Words typed while the startup intro still plays: they're in the open chat's message box once the app shows, after any
// draft, unsent. A letter that moves the intro on is part of them only when more typing follows.
import { act, useCallback, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ChatInfo, EngineInfo } from '@kothar/core/shared'
import { takeComposerFocus, wantComposerFocus } from './composer-focus.ts'
import { EARLY_KEYS_WAIT_MS, forgetEarlyKeys, introUsed, SAME_WORDS_MS } from './early-keys.ts'
import { SetupScreen } from './setup-screen.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const engine = { id: 'fake', name: 'Fake', enabled: true, installed: true, signedIn: true } as EngineInfo
const chat = (id: string) => ({ id, name: id, folders: [], files: [], engine: 'fake', archived: false }) as unknown as ChatInfo
const RETURNING = [{ ...chat('main'), extension: 'home' } as ChatInfo, chat('s1')]
const NEW = RETURNING.slice(0, 1)

let root: Root
let typed: string[]
beforeEach(() => {
  sessionStorage.clear()
  localStorage.clear()
  typed = []
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(() => {
  act(() => root.unmount())
  forgetEarlyKeys()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** The intro over an open chat's box, closing as main.tsx's closeSetupScreen does. */
function Window({ chats, draft }: { chats: ChatInfo[]; draft: string }) {
  const [open, setOpen] = useState(true)
  const [text, setText] = useState(draft)
  const box = useCallback((node: HTMLTextAreaElement | null) => (node ? takeComposerFocus('s1', () => node, () => false) : undefined), [])
  const close = useCallback(() => {
    setOpen(false)
    wantComposerFocus('s1')
  }, [])
  return (
    <>
      <textarea ref={box} value={text} onChange={(e) => (typed.push(e.target.value), setText(e.target.value))} />
      <SetupScreen open={open} instant engines={[engine]} accounts={[]} chats={chats} connected send={() => {}} close={close} openSettings={() => {}} />
    </>
  )
}
const show = (chats = RETURNING, draft = '') =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <Window chats={chats} draft={draft} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
const box = () => document.querySelector('textarea')!
/** Keys pressed in one go, so all of them come before the intro has left. */
const keys = (...pressed: (string | KeyboardEventInit)[]) =>
  act(() => {
    for (const key of pressed) document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...(typeof key === 'string' ? { key } : key) }))
  })
const focused = () => vi.waitFor(() => expect(document.activeElement).toBe(box()), { timeout: 10_000 })

test('what is typed after the key that moves the intro on is in the box, in order, as the app shows', async () => {
  show()
  keys(' ', ...'hello world')
  await focused()
  expect(box().value).toBe('hello world')
  expect(box().selectionStart).toBe('hello world'.length)
  // Given once: nothing is left listening, so what's typed next is the box's own.
  keys('x')
  await act(async () => {})
  expect(typed).toEqual(['hello world'])
})

test('a box that asks for the cursor while the intro still plays takes nothing yet', async () => {
  show()
  act(() => wantComposerFocus('s1'))
  await act(async () => void (await new Promise((done) => requestAnimationFrame(done))))
  keys(' ', ...'hello')
  await focused()
  expect(box().value).toBe('hello')
})

test('it goes after a saved draft, never over it', async () => {
  show(RETURNING, 'A draft')
  keys(' ', ...'more')
  await focused()
  expect(box().value).toBe('A draft more')
})

test('Backspace takes back a letter, Enter between words is a new line, and neither touches the draft', async () => {
  show(RETURNING, 'A draft')
  keys(' ', 'Backspace', ...'hix', 'Backspace', 'Enter', ...'yo', 'Enter')
  await focused()
  expect(box().value).toBe('A draft hi\nyo')
})

test('shortcuts, keys something else took, a held key and unfinished composition are not typing', async () => {
  show()
  const taken = (e: KeyboardEvent) => e.key === 't' && e.preventDefault()
  window.addEventListener('keydown', taken)
  keys(' ', { key: 'a', metaKey: true }, { key: 'k', ctrlKey: true }, 't', { key: 'q', repeat: true }, { key: 'n', isComposing: true }, 'ArrowUp', 'Shift', 'o', 'k')
  window.removeEventListener('keydown', taken)
  await focused()
  expect(box().value).toBe('ok')
})

test('the letters that moved the intro on come too when more typing follows, after any draft', async () => {
  show(RETURNING, 'A draft')
  keys(...'hello world')
  await focused()
  expect(box().value).toBe('A draft hello world')
  expect(typed).toEqual(['A draft hello world'])
})

test.each([
  ['Space and Enter', [' ', ' ', 'Enter', ' ']],
  ['Escape', ['Escape', 'Escape']],
  ['a letter', ['x']],
  ['two letters', ['x', 'j']],
  ['a letter, then Enter', ['x', 'x', 'Enter', ' ']],
])('keys pressed only to get past the intro leave the box alone: %s', async (_, pressed) => {
  show()
  // The intro's way out takes a key to jump to its end too (intro-field.ts); it needs a canvas, which jsdom hasn't.
  window.addEventListener('keydown', introUsed)
  keys(...pressed)
  window.removeEventListener('keydown', introUsed)
  await focused()
  expect(typed).toEqual([])
})

/** A key pressed in the message box, `after` ms from now. */
const inBox = (key: string, after = 0) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  if (after) Object.defineProperty(event, 'timeStamp', { value: event.timeStamp + after })
  act(() => void box().dispatchEvent(event))
}

test('typed slowly, the letter that moved the intro on goes in ahead of the first one in the box', async () => {
  show(RETURNING, 'A draft')
  keys('H')
  await focused()
  expect(typed).toEqual([])
  inBox('Shift')
  inBox('i')
  expect(typed).toEqual(['A draft H'])
  inBox('!')
  expect(typed).toEqual(['A draft H'])
})

test('a letter pressed to skip stays out when the next key comes later', async () => {
  show()
  keys('x')
  await focused()
  inBox('h', SAME_WORDS_MS)
  inBox('i')
  expect(typed).toEqual([])
})

test('a letter pressed to skip goes with a Backspace in the box', async () => {
  show()
  keys('x')
  await focused()
  inBox('Backspace')
  inBox('h')
  expect(typed).toEqual([])
})

test('the intro leading to setup forgets what was typed', async () => {
  show(NEW)
  keys(' ', ' ', ...'hello')
  await vi.waitFor(() => expect(document.querySelector('[data-setup-screen] h2')?.textContent).toBe('Pick your AI'))
  act(() => document.querySelector('[data-setup-screen]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  await focused()
  expect(box().value).toBe('')
})

test('with no message box to take them, the words are let go', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  show()
  box().disabled = true
  keys(' ', ...'hello')
  // The screen leaves over a few frames, and the wait starts as it does.
  await vi.waitFor(() => expect(document.querySelector('[data-setup-screen][data-state="open"]')).toBeNull())
  await act(async () => vi.advanceTimersByTime(EARLY_KEYS_WAIT_MS))
  box().disabled = false
  act(() => wantComposerFocus('s1'))
  await vi.waitFor(() => expect(document.activeElement).toBe(box()))
  expect(box().value).toBe('')
})
