// @vitest-environment jsdom
// A streaming reply redraws its transcript, not the sidebar: its rows, their ⋯ and tooltips, and the closed Inbox stay
// as they are while its words, thinking and tools come in, and change at once when a name, status or unread mark does.
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ChatEntry, CoreMessage, PanelTab } from '@kothar/core/shared'
import { Sidebar } from './app-sidebar.tsx'
import { Inbox } from './inbox-late.tsx'
import { openPopup } from './panel-tab.ts'
import { reloadSides } from './panel-sides.ts'
import { sameChatsButDrafts, sameChatsForChrome, sameForChrome, useQuiet } from './quiet.ts'
import { initialState, reduce, type Action, type ChatView, type State } from './state.ts'

// Each row's ⋯ and each pass of the Inbox over the chats, counted as they draw.
const drawn = vi.hoisted(() => ({ more: 0, inbox: 0 }))
vi.mock('./menu.tsx', async (original) => {
  const actual = await original<typeof import('./menu.tsx')>()
  return {
    ...actual,
    MoreMenu: (props: ComponentProps<typeof actual.MoreMenu>) => {
      drawn.more++
      return createElement(actual.MoreMenu, props)
    },
  }
})
vi.mock('./inbox.ts', async (original) => {
  const actual = await original<typeof import('./inbox.ts')>()
  return {
    ...actual,
    inboxEntries: (...args: Parameters<typeof actual.inboxEntries>) => {
      drawn.inbox++
      return actual.inboxEntries(...args)
    },
  }
})

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const at = '2026-01-01T00:00:00.000Z'
const info = (id: string, name: string) => ({ id, name, folders: [], files: [], engine: 'fake', archived: false, createdAt: at })
const loaded = reduce(initialState, {
  type: 'snapshot',
  chats: [
    { ...info('s1', 'Kothar'), status: 'running', entries: [{ at, type: 'user.message', text: 'go' }], from: 0, draft: '', queue: [] },
    { ...info('s2', 'Website'), status: 'idle', entries: [], from: 0, draft: '', queue: [] },
  ],
} as unknown as CoreMessage)

let root: Root
let host: HTMLElement
// The app's state, run through the app's own reducer; each message draws the app again, as the window does.
let state: State
const noop = () => {}
const NO_PANELS: PanelTab[] = []

// The app's wiring (main.tsx): the chats, quiet but for drafts, then quiet but for messages, to the sidebar and Inbox.
function App({ state }: { state: State }) {
  const listed = useQuiet(state.chats, sameChatsButDrafts)
  const chrome = useQuiet(listed, sameChatsForChrome)
  return (
    <>
      <Sidebar
        panels={NO_PANELS}
        nav={{ chats: chrome, selectedId: 's1', connected: true, send: noop, select: noop, askName: noop, groups: state.groups, engines: state.engines }}
        settingsKeys={undefined}
        openSettings={noop}
        body={undefined}
      />
      <Inbox extensions={initialState.extensions} chats={chrome} selectedId="s1" connected send={noop} select={noop} />
    </>
  )
}

beforeEach(() => {
  localStorage.clear()
  reloadSides()
  openPopup(null)
  Element.prototype.scrollIntoView = vi.fn()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  state = loaded
  draw()
})

function draw() {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <App state={state} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

function send(action: CoreMessage) {
  state = reduce(state, action as Action)
  draw()
}
const entry = (e: ChatEntry) => send({ type: 'chat.entry', chatId: 's1', entry: e } as CoreMessage)
const row = (id: string) => host.querySelector<HTMLButtonElement>(`button[data-chat-id="${id}"]`)!
const counts = () => ({ ...drawn })

function stream() {
  for (const word of ['Let ', 'me ', 'think ']) send({ type: 'chat.thinking', chatId: 's1', text: word })
  for (const word of ['Here ', 'it ', 'is.']) send({ type: 'chat.delta', chatId: 's1', text: word })
  entry({ at, type: 'tool.started', toolId: 't1', name: 'Bash', kind: 'shell', summary: 'ls', input: {} } as ChatEntry)
  entry({ at, type: 'tool.completed', toolId: 't1', output: 'ok', isError: false } as ChatEntry)
  entry({ at, type: 'text.completed', text: 'Here it is.' } as ChatEntry)
}

test("a reply's thinking, words and tools redraw no sidebar row, ⋯ or the closed Inbox", () => {
  expect(row('s1')).not.toBeNull()
  const before = counts()
  expect(before.more).toBeGreaterThan(0)
  const node = row('s1')
  stream()
  expect(counts()).toEqual(before)
  expect(row('s1')).toBe(node)
})

test('status, name and unread changes show at once, on the same row (its hover and motion carry on)', () => {
  const node = row('s1')
  const dot = () => row('s1').querySelector('[data-status]')!
  expect(dot().getAttribute('data-status')).toBe('running')
  expect(dot().className).toContain('bg-green')

  stream()
  send({ type: 'chat.status', chatId: 's1', status: 'idle' } as CoreMessage)
  expect(dot().getAttribute('data-status')).toBe('idle')
  expect(row('s1')).toBe(node)

  // Not the open chat: s2 finishing a turn shows bold.
  send({ type: 'chat.updated', chat: { ...info('s2', 'Website'), doneAt: '2026-02-01T00:00:00.000Z' } } as CoreMessage)
  expect(row('s2').querySelector('[data-unread]')).not.toBeNull()

  send({ type: 'chat.updated', chat: info('s1', 'Kothar app') } as CoreMessage)
  expect(row('s1').textContent).toContain('Kothar app')
  expect(row('s1')).toBe(node)

  send({ type: 'chat.status', chatId: 's1', status: 'running' } as CoreMessage)
  expect(dot().getAttribute('data-status')).toBe('running')
  expect(dot().className).toContain('motion-safe:animate-blink')
})

test('a question that comes in after its chat started waiting still reaches the Inbox, though it is a message', () => {
  const announced = () => host.querySelector('[data-inbox-announcer]')!.textContent
  send({ type: 'chat.status', chatId: 's1', status: 'waiting' } as CoreMessage)
  expect(announced()).toBe('')
  const questions = [{ header: 'Pick', question: 'Which one?', options: [{ label: 'A', description: '' }, { label: 'B', description: '' }], multiSelect: false }]
  entry({ at, type: 'question.asked', requestId: 'q1', questions } as unknown as ChatEntry)
  expect(announced()).not.toBe('')
})

test('chats count as the same for the sidebar while only their messages change, unless they wait on the user', () => {
  const chat = { ...info('a', 'A'), status: 'running', items: [], draft: '', queue: [] } as unknown as ChatView
  expect(sameForChrome(chat, { ...chat, items: [{ kind: 'text', text: 'hi' }] } as ChatView)).toBe(true)
  expect(sameForChrome(chat, { ...chat, entries: [], from: 0 } as ChatView)).toBe(true)
  expect(sameForChrome(chat, { ...chat, draft: 'more' })).toBe(true)
  expect(sameForChrome(chat, { ...chat, status: 'idle' })).toBe(false)
  expect(sameForChrome(chat, { ...chat, name: 'B' })).toBe(false)
  expect(sameForChrome(chat, { ...chat, doneAt: at } as ChatView)).toBe(false)
  const waiting = { ...chat, status: 'waiting' } as ChatView
  expect(sameForChrome(waiting, { ...waiting, items: [] })).toBe(false)
  const held = { ...chat, waits: [{ extension: 'plan', text: 'Plan ready' }] } as unknown as ChatView
  expect(sameForChrome(held, { ...held, items: [] })).toBe(false)
  expect(sameChatsForChrome([chat], [{ ...chat, items: [] }])).toBe(true)
  expect(sameChatsForChrome([chat], [chat, { ...chat, id: 'b' }])).toBe(false)
})
