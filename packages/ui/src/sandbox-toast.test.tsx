// @vitest-environment jsdom
// The sandbox refusal's toast: its "Allow all…" opens the shield's danger confirm for the chat it came from, and only
// the confirm's own Allow all switches the chat.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { SANDBOX_REFUSAL, type ClientMessage, type WorkFolder } from '@kothar/core/shared'
import { setAllowAllAsker } from './chat/allow-all-request.ts'
import { chooseProfile } from './chat/permission-chip.tsx'
import { ConfirmDialog, Toasts } from './controls.tsx'
import { initialState, reduce, type ChatView, type State } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
let sent: ClientMessage[]

const chat = { ...({} as ChatView), id: 'a', name: 'Fixes' } as ChatView
const workFolder: WorkFolder = { defaultPath: '', canSandbox: false }

beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  sent = []
  setAllowAllAsker((chatId) => chatId === chat.id && chooseProfile('allow-all', { chat, above: [], workFolder, send: (m) => void sent.push(m) }))
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  setAllowAllAsker()
})

const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label)

test('the sandbox refusal toast opens the Allow all confirm for its chat, and switches nothing by itself', async () => {
  const state: State = reduce({ ...initialState, chats: [chat] }, { type: 'chat.refused', chatId: 'a', text: 'hi', attachments: [], error: SANDBOX_REFUSAL })
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Toasts toasts={state.toasts} dismiss={() => {}} />
          <ConfirmDialog />
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  await act(async () => button('Allow all…')!.click())
  expect(document.body.textContent).toContain('Allow everything in Fixes?')
  expect(sent).toEqual([])
  await act(async () => button('Allow all')!.click())
  expect(sent).toEqual([{ type: 'chat.setProfile', chatId: 'a', profile: 'allow-all' }])
})

const renderToasts = (state: State) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Toasts toasts={state.toasts} dismiss={() => {}} />
        </MotionConfig>
      </LazyMotion>,
    ),
  )

test('the refusal says why below it, as its own line, and keeps Allow all…', () => {
  const why = 'bubblewrap is too old here. Update it to 0.5.0 or newer, then restart Kothar.'
  renderToasts(reduce({ ...initialState, chats: [chat] }, { type: 'chat.refused', chatId: 'a', text: 'hi', attachments: [], error: SANDBOX_REFUSAL, detail: why }))
  const detail = document.querySelector('[data-toast-detail]')
  expect(detail?.textContent).toBe(why)
  expect(detail?.closest('[data-kind]')?.textContent).toContain(SANDBOX_REFUSAL)
  expect(button('Allow all…')).toBeTruthy()
})

test('a refusal with no reason shows as before: no second line', () => {
  renderToasts(reduce({ ...initialState, chats: [chat] }, { type: 'chat.refused', chatId: 'a', text: 'hi', attachments: [], error: SANDBOX_REFUSAL }))
  expect(document.querySelector('[data-toast-detail]')).toBeNull()
  expect(document.querySelector('[data-kind]')?.textContent).toBe(`${SANDBOX_REFUSAL}Allow all…×`)
})
