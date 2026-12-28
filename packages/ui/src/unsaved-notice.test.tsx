// @vitest-environment jsdom
// Chats that can't be saved (a full disk): the window says so over the chat until the core says they're saved, also one
// opened meanwhile, and never as a toast as well.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { CoreMessage } from '@kothar/core/shared'
import { LostConnection } from './banners.tsx'
import { useCore } from './connection.ts'
import { initialState, reduce, type Action } from './state.ts'
import { receiveUnsaved } from './unsaved-store.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const FULL = 'Your disk is full, so "Garden planner" isn\'t saved yet. Free some space before you quit, and Kothar saves it by itself.'

class FakeSocket {
  static CONNECTING = 0
  static OPEN = 1
  static made: FakeSocket[] = []
  readyState = 1
  onopen?: () => void
  onmessage?: (e: { data: string }) => void
  constructor() {
    FakeSocket.made.push(this)
  }
  send() {}
  close() {}
  says = (message: object) => act(() => this.onmessage!({ data: JSON.stringify(message) }))
}
const snapshot = (unsaved?: string) => ({
  type: 'snapshot', engines: [], accounts: [], chats: [], extensions: [], modelLists: {}, workFolder: {}, restart: { changes: [], canRestart: false }, ...(unsaved && { unsaved }),
})

let root: Root
let host: HTMLElement
let lost = false
const ignore = () => {}
function Live() {
  useCore(ignore)
  return <LostConnection show={lost} />
}
const draw = () =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Live key={String(lost)} />
        </MotionConfig>
      </LazyMotion>,
    ),
  )
const notice = () => host.querySelector('[data-unsaved]')
beforeEach(() => {
  FakeSocket.made = []
  lost = false
  vi.stubGlobal('WebSocket', FakeSocket)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  draw()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  receiveUnsaved({ type: 'unsaved' })
  vi.unstubAllGlobals()
})
const socket = () => FakeSocket.made.at(-1)!

test('it stays until the core says everything is saved, then goes by itself', async () => {
  socket().says(snapshot())
  expect(notice()).toBeNull()
  socket().says({ type: 'unsaved', message: FULL })
  expect(notice()!.textContent).toBe(FULL)
  expect(notice()!.getAttribute('role')).toBe('alert')
  // Over the chat, never a line in it, so nothing under it moves.
  expect(host.querySelector('[data-overlay="lost-connection"]')!.className.split(' ')).toContain('h-0')
  expect(notice()!.querySelector('button')).toBeNull()
  socket().says({ type: 'unsaved' })
  await vi.waitFor(() => expect(notice()).toBeNull())
})

test('a window opened or reloaded meanwhile says it from its first snapshot; one from an older core says nothing', async () => {
  socket().says(snapshot(FULL))
  expect(notice()!.textContent).toBe(FULL)
  socket().says(snapshot())
  await vi.waitFor(() => expect(notice()).toBeNull())
})

test('while the window has lost Kothar, only that is said', () => {
  act(() => receiveUnsaved({ type: 'unsaved', message: FULL }))
  expect(notice()).not.toBeNull()
  lost = true
  draw()
  expect(notice()).toBeNull()
  expect(host.textContent).toContain('Lost connection to Kothar')
})

test('the same news for older windows is no toast here; an error from an older core still is one', () => {
  const error = { type: 'error', message: FULL, unsaved: true } satisfies CoreMessage
  expect(reduce(initialState, error as Action).toasts).toEqual([])
  const old = { type: 'error', message: 'Couldn\'t save "Trip".' } satisfies CoreMessage
  expect(reduce(initialState, old as Action).toasts).toMatchObject([{ message: old.message }])
})
