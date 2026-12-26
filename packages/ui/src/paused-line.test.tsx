// @vitest-environment jsdom
// A chat paused until it goes on by itself (Reconnect's pause until a usage limit resets, ExtensionWait.goesOn): the
// user came to see why it stopped and when it carries on, and nothing needs them. So it's one calm line above the box
// with Resume now and Cancel, never an amber card, never an Inbox badge or an amber sidebar dot, and the box says a
// message goes now.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import type { ChatWait, ClientMessage } from '@kothar/core/shared'
import type { TurnErrorKind } from '@kothar/extension-api'
import { Waits } from './chat/above-composer.tsx'
import { composerWords, PAUSED_WORDS } from './chat/composer.tsx'
import { inboxEntries } from './inbox.ts'
import { dotStatus, waitsOnOf, type ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const PAUSED: ChatWait = {
  extension: 'reconnect',
  text: 'Paused for usage limit · resumes at 7:31 AM',
  buttons: [
    { id: 'now', label: 'Resume now', hint: 'If the limit hasn’t reset yet, it pauses again' },
    { id: 'cancel', label: 'Cancel', hint: 'Won’t resume; the turn ends as it is' },
  ],
  goesOn: true,
  keep: true,
}
const CONNECTION: ChatWait = { extension: 'reconnect', text: 'Offline. Continues when the connection is back', buttons: [{ id: 'now', label: 'Try now', primary: true }] }
const PLAN: ChatWait = { extension: 'plan', text: 'Plan ready', buttons: [{ id: 'show', label: 'Show plan', primary: true }] }

const viewOf = (waits: ChatWait[], more: Partial<ChatView> = {}): ChatView => ({
  id: 'c1',
  name: 'Payments API',
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'waiting',
  items: [],
  draft: '',
  queue: [],
  waits,
  ...more,
})

function show(chat: ChatView, waits: { chat: ChatView; wait: ChatWait }[], sent: ClientMessage[] = []) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <Waits chat={chat} waits={waits} connected send={(m) => sent.push(m)} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  return sent
}

const buttonNamed = (name: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === name)!

describe('the paused line', () => {
  test('is one calm line with the time, Resume now and Cancel, not an amber card', () => {
    const chat = viewOf([PAUSED])
    const sent = show(chat, [{ chat, wait: PAUSED }])
    const line = container.querySelector('[aria-label="Paused"] li')!
    expect(line.textContent).toContain('Paused for usage limit · resumes at 7:31 AM')
    // A list item, not a status: a list holds only list items, and the chat's live region says it as the turn ends.
    expect(line.getAttribute('role')).toBeNull()
    expect(line.className).toContain('text-muted')
    expect(container.querySelector('[aria-label="Waiting for you"]')).toBeNull()
    expect(container.innerHTML).not.toMatch(/amber|permission-bg/)
    // Nothing is the one primary answer: both are quiet.
    for (const name of ['Resume now', 'Cancel']) expect(buttonNamed(name).className).not.toContain('bg-accent')

    act(() => buttonNamed('Resume now').click())
    act(() => buttonNamed('Cancel').click())
    expect(sent).toEqual([
      { type: 'extension.wait.answer', chatId: 'c1', extension: 'reconnect', button: 'now' },
      { type: 'extension.wait.answer', chatId: 'c1', extension: 'reconnect', button: 'cancel' },
    ])
  })

  test('a subagent’s pause shows in its space, after its name', () => {
    const space = viewOf([], { status: 'idle' })
    const worker = viewOf([PAUSED], { id: 'w1', name: 'Helper', parentId: 'c1', worker: true } as Partial<ChatView>)
    show(space, [{ chat: worker, wait: PAUSED }])
    expect(container.querySelector('[aria-label="Paused"] li')!.textContent).toBe('Subagent Helper: Paused for usage limit · resumes at 7:31 AMResume nowCancel')
  })

  test('a wait that asks the user still draws its amber card beside it', () => {
    const chat = viewOf([PAUSED, PLAN])
    show(chat, [
      { chat, wait: PAUSED },
      { chat, wait: PLAN },
    ])
    expect(container.querySelector('[aria-label="Paused"]')!.textContent).toContain('Paused for usage limit')
    expect(container.querySelector('[aria-label="Waiting for you"]')!.textContent).toContain('Plan ready')
  })
})

describe('around the chat', () => {
  test('the box reads as paused, with Send: a message goes now instead', () => {
    const chat = viewOf([PAUSED])
    expect(waitsOnOf(chat)).toBe('paused')
    expect(composerWords({ status: 'waiting', steers: true, questionWaits: false, waitsOn: 'paused' })).toEqual(PAUSED_WORDS)
    expect(PAUSED_WORDS.placeholder).toBe('Paused. Enter sends it now')
  })

  test('Reconnect’s wait for the connection is unchanged', () => {
    expect(waitsOnOf(viewOf([CONNECTION]))).toBe('connection')
    expect(dotStatus(viewOf([CONNECTION]))).toBe('waiting')
  })

  test('waiting for a busy service, the box says so, and never blames the connection', () => {
    const cutOff = (...kinds: TurnErrorKind[]) => viewOf([CONNECTION], { items: kinds.map((errorKind) => ({ kind: 'error', text: 'cut off', errorKind })) })
    expect(waitsOnOf(cutOff('network', 'overloaded'))).toBe('service')
    expect(waitsOnOf(cutOff('overloaded', 'network'))).toBe('connection')
    const words = composerWords({ status: 'waiting', steers: true, questionWaits: false, waitsOn: waitsOnOf(cutOff('overloaded')) })
    expect(words.placeholder).toBe('Waiting for the service… Enter sends it now')
    expect(dotStatus(cutOff('overloaded'))).toBe('waiting')
  })

  test('the sidebar dot reads idle, not amber, and the Inbox has nothing for it', () => {
    expect(dotStatus(viewOf([PAUSED]))).toBe('idle')
    expect(inboxEntries([viewOf([PAUSED])])).toEqual([])
    // Something that does ask still counts.
    expect(dotStatus(viewOf([PAUSED, PLAN]))).toBe('waiting')
    expect(inboxEntries([viewOf([PAUSED, PLAN])])).toHaveLength(1)
  })
})
