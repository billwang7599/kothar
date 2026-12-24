// @vitest-environment jsdom
// Status by exception (DESIGN.md, PATTERNS.md → Status dots): a sidebar row shows a dot only when something isn't
// ordinary. An idle, read row keeps the dot's empty slot, so its name sits where it would beside a dot.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { reloadCollapsed } from './collapsed-groups.ts'
import { reloadFolded } from './folded.ts'
import { ChatNav } from './sidebar.tsx'
import { dotStatus, type ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const chat = (id: string, change: Partial<ChatView> = {}): ChatView => ({
  id,
  name: id,
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
  ...change,
})

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  localStorage.clear()
  reloadFolded()
  reloadCollapsed()
  Element.prototype.scrollIntoView = vi.fn()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

function nav(chats: ChatView[], selectedId = '') {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <ChatNav chats={chats} selectedId={selectedId} connected send={() => {}} select={() => {}} askName={() => {}} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const dot = (id: string) => host.querySelector(`button[data-chat-id="${id}"] [data-status]`)!
// Whatever would draw it: a fill or a ring.
const drawn = (el: Element) => [...el.classList].filter((c) => /^(bg-|border)/.test(c))

test('an idle row that has been read draws no dot, Home included, but keeps its slot', () => {
  nav([chat('main', { name: 'Home', extension: 'home' }), chat('calm', { order: 0 })], 'calm')
  for (const id of ['main', 'calm']) {
    expect(drawn(dot(id))).toEqual([])
    expect(dot(id).className).toContain('size-7')
    expect(dot(id).className).toContain('shrink-0')
  }
})

test('running, waiting, stopping and unread each draw one', () => {
  nav([
    chat('run', { order: 0, status: 'running' }),
    chat('ask', { order: 1, status: 'waiting' }),
    chat('stop', { order: 2, status: 'stopping' }),
    chat('new', { order: 3, doneAt: '2026-02-01T00:00:00.000Z' }),
  ])
  expect(drawn(dot('run'))).toContain('bg-green')
  expect(drawn(dot('ask'))).toContain('border-amber')
  expect(drawn(dot('stop'))).toContain('bg-muted')
  expect(drawn(dot('new'))).toEqual(['bg-text'])
})

test('a row stops drawing its dot when its chat goes back to idle, and its name stays where it was', () => {
  nav([chat('space', { order: 0, status: 'running' })], 'space')
  const name = dot('space').nextElementSibling
  nav([chat('space', { order: 0 })], 'space')
  expect(drawn(dot('space'))).toEqual([])
  expect(dot('space').nextElementSibling).toBe(name)
})

test('an idle chat whose queue waits on a message left open to edit is marked as waiting on you, from any chat', () => {
  const queue = [{ id: 'q1', text: 'one', byUser: true as const, editing: true as const }]
  const others = [chat('busy', { queue, status: 'running', order: 1 }), chat('plain', { queue: [{ id: 'q2', text: 'two' }], order: 2 })]
  nav([chat('held', { queue }), ...others], 'plain')
  expect(dot('held').className).toContain('border-amber')
  // Its turn still runs, so nothing waits on the user yet.
  expect(dot('busy').className).toContain('bg-green')
  expect(drawn(dot('plain'))).toEqual([])
  // Saved or cancelled: the mark goes.
  nav([chat('held', { queue: [{ id: 'q1', text: 'one', byUser: true }] }), ...others], 'plain')
  expect(drawn(dot('held'))).toEqual([])
})

test('an archived chat with a message left open to edit isn’t marked: nothing goes until it is unarchived', () => {
  const held = chat('held', { queue: [{ id: 'q1', text: 'one', byUser: true, editing: true }] })
  expect(dotStatus(held)).toBe('waiting')
  expect(dotStatus({ ...held, archived: true })).toBe('idle')
})
