// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ChatEntry, ChatState, CoreMessage } from '@kothar/core/shared'
import { Chat } from './chat.tsx'
import { runningFrom } from './chat/message-menu.tsx'
import { resetReveals } from './smooth.ts'
import { foldSteps, initialState, reduce, type ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const t0 = '2026-01-01T00:00:00.000Z'
const t1 = '2026-01-01T00:01:00.000Z'
const user = (at: string, text: string): ChatEntry => ({ at, type: 'user.message', text })
const step = (at: string, id: string): ChatEntry[] => [
  { at, type: 'tool.started', toolId: id, name: 'Bash', kind: 'shell', summary: id, input: {} },
  { at, type: 'tool.completed', toolId: id, output: 'ok', isError: false },
]
const log: ChatEntry[] = [
  user(t0, 'first'),
  ...step(t0, 'a'),
  ...step(t0, 'b'),
  { at: t0, type: 'text.completed', text: 'done first' },
  user(t1, 'queued one'),
  user(t1, 'queued two'),
  user(t1, 'queued three'),
  ...step(t1, 'c'),
  ...step(t1, 'd'),
  { at: t1, type: 'text.completed', text: 'answer to all three' },
]

const chatOf = (entries: ChatEntry[]): ChatView => {
  const chat: ChatState = {
    id: 'c1',
    name: 'demo',
    folders: [],
    files: [],
    engine: 'fake',
    archived: false,
    createdAt: t0,
    status: 'idle',
    entries,
    draft: '',
    queue: [],
  }
  return reduce(initialState, { type: 'snapshot', chats: [chat] } as unknown as CoreMessage).chats[0]!
}

let container: HTMLElement
let root: Root
beforeEach(() => {
  resetReveals()
  HTMLElement.prototype.scrollTo = vi.fn()
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

test('folds each turn with no empty row between messages queued together', () => {
  const rows = foldSteps(chatOf(log).items, false)
  const shape = rows.map((r) => ('steps' in r ? `steps:${r.steps.length}` : r.item.kind))
  expect(shape).toEqual(['user', 'steps:2', 'text', 'user', 'user', 'user', 'steps:2', 'text'])
})

test('shows queued messages as three bubbles in order, with the reply after the last', () => {
  const chat = chatOf(log)
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <Chat
              chat={chat}
              chats={[chat]}
              engines={[{ id: 'fake', enabled: true, installed: true, signedIn: true }]}
              connected
              send={() => {}}
              openSettings={() => {}}
              sidebarOpen
              toggleSidebar={() => {}}
              contextOpen={false}
              contextOverlay={false}
              toggleContext={() => {}}
              contextDefaults={{ agents: true, folders: true, files: true }}
              columnPx={720}
              setColumnPx={() => {}}
              notify={() => {}}
              workFolder={{ defaultPath: '/work', canSandbox: true }}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  const rows = [...container.querySelectorAll<HTMLElement>('[data-item-kind]')]
  const users = rows.filter((r) => r.dataset.itemKind === 'user').map((r) => r.textContent)
  expect(users.slice(1).map((u) => u?.includes('queued'))).toEqual([true, true, true])
  expect(users[1]).toContain('queued one')
  expect(users[2]).toContain('queued two')
  expect(users[3]).toContain('queued three')
  const last = rows.findIndex((r) => r.textContent?.includes('queued three'))
  const answer = rows.findIndex((r) => r.textContent?.includes('answer to all three'))
  expect(answer).toBeGreaterThan(last)
  expect(container.textContent).not.toMatch(/\b0 steps\b/)
  expect(container.textContent).not.toContain('Sent mid-turn')
})

test('greys out Delete on every message of a running queued group, not only the last', () => {
  const running = { ...chatOf(log.slice(0, 9)), status: 'running' as const }
  const one = log.findIndex((e) => e.type === 'user.message' && e.text === 'queued one')
  expect(runningFrom(running)).toBe(one)
})
