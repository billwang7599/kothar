// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import type { Connectivity, QueuedMessage } from '@kothar/core/shared'
import { OFFLINE_WORDS, OfflineNote } from './chat/above-composer.tsx'
import { QueuedMessages } from './chat/queued-messages.tsx'
import { isOnline, offlineOf, subscribeOnline } from './online.ts'
import { initialState, reduce, type ChatView } from './state.ts'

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

const viewOf = (chat: Partial<ChatView>): ChatView =>
  ({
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
  }) as ChatView

function render(chat: ChatView, offline: Connectivity) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <OfflineNote chat={chat} offline={offline} />
            <QueuedMessages chat={chat} connected send={() => {}} offline={offline} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const OS: Connectivity = { offline: true, reason: 'os' }
const queued: QueuedMessage[] = [{ id: 'q1', text: 'Fix the build' }]

describe('offline', () => {
  test('online, nothing shows', () => {
    render(viewOf({}), { offline: false })
    expect(container.textContent).toBe('')
  })

  test('offline, one calm status line above the message box says messages wait', () => {
    render(viewOf({}), OS)
    const status = container.querySelector('[role="status"]')!
    expect(status.textContent).toBe(OFFLINE_WORDS.os)
    expect(status.className).toContain('text-muted')
  })

  test('a message sent offline waits in the queue, which says so once, instead of the line above', () => {
    render(viewOf({ queue: queued }), OS)
    expect(container.textContent).toContain('Fix the build')
    expect(container.textContent).toContain(OFFLINE_WORDS.queued)
    expect(container.textContent).not.toContain(OFFLINE_WORDS.os)
    expect(container.textContent).not.toContain('Sends when this reply is done')
  })

  test('mid-turn, a queued message still says it sends when the turn ends, under the offline line', () => {
    render(viewOf({ status: 'running', queue: queued }), OS)
    expect(container.textContent).toContain('Sends when this reply is done')
  })

  test('what waits for the user to write says so, offline too; beside a message that does go, on its own row', () => {
    const left: QueuedMessage = { id: 'q0', text: 'Since November', untilWritten: true }
    for (const offline of [{ offline: false }, OS]) {
      render(viewOf({ queue: [left] }), offline)
      expect(container.querySelector('li:last-child')!.textContent).toBe('Waits until you write here')
    }
    render(viewOf({ status: 'running', queue: [left, ...queued] }), { offline: false })
    const rows = [...container.querySelectorAll('ul > li')].map((li) => li.textContent)
    expect(rows[0]).toContain('Waits until you write here:Since November')
    expect(rows[1]).not.toContain('Waits until')
    expect(rows[2]).toBe('Sends when this reply is done')
  })

  test('on network errors alone, a short line with the why in a hint; messages are not said to wait', () => {
    render(viewOf({ queue: queued }), { offline: true, reason: 'errors' })
    expect(container.textContent).toContain(OFFLINE_WORDS.errors)
    expect(container.textContent).toContain('Sends when this reply is done')
  })

  test('the window’s own navigator.onLine wins over an online core', () => {
    expect(offlineOf(false, { offline: false })).toEqual({ offline: true, reason: 'os' })
    expect(offlineOf(true, { offline: true, reason: 'errors' })).toEqual({ offline: true, reason: 'errors' })
  })

  test('subscribeOnline hears the online and offline events, and stops', () => {
    let heard = 0
    const stop = subscribeOnline(() => heard++)
    window.dispatchEvent(new Event('offline'))
    window.dispatchEvent(new Event('online'))
    stop()
    window.dispatchEvent(new Event('offline'))
    expect(heard).toBe(2)
    expect(isOnline({ onLine: () => false, listen: () => () => {} })).toBe(false)
  })

  test('the store keeps the core’s connectivity', () => {
    const state = reduce(initialState, { type: 'connectivity', connectivity: OS })
    expect(state.connectivity).toEqual(OS)
  })
})
