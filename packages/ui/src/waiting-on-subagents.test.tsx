// @vitest-environment jsdom
// A space whose own turn is over but whose subagents still work says so at its foot, and opens them.
import { act } from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Chat } from './chat.tsx'
import type { ChatView } from './state.ts'
import { stubResizeObserver } from './test-layout.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  stubResizeObserver()
  HTMLElement.prototype.scrollTo = vi.fn()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  localStorage.clear()
})

const chatOf = (id: string, more: Partial<ChatView> = {}): ChatView => ({
  id, name: id, folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00.000Z', status: 'idle', draft: '', queue: [],
  items: [{ kind: 'user', text: 'Go' }, { kind: 'text', text: 'Started.' }],
  ...more,
})
const sub = (id: string, status: ChatView['status'] = 'running', parentId = 'space') => chatOf(id, { worker: true, parentId, status })
const select = vi.fn()
const toggleSidebar = vi.fn()

function render(chats: ChatView[], more: { sidebarOpen?: boolean; connected?: boolean } = {}) {
  select.mockClear()
  toggleSidebar.mockClear()
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <Chat
              chat={chats[0]!}
              chats={chats}
              engines={[{ id: 'fake', enabled: true, installed: true, signedIn: true }]}
              connected={more.connected ?? true}
              send={() => {}}
              select={select}
              openSettings={() => {}}
              sidebarOpen={more.sidebarOpen ?? false}
              toggleSidebar={toggleSidebar}
              contextOpen={false}
              contextOverlay={false}
              toggleContext={() => {}}
              columnPx={720}
              notify={() => {}}
              workFolder={{ defaultPath: '/work', canSandbox: true }}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}
const row = () => container.querySelector<HTMLElement>('[data-waiting-on]')
const press = () => act(() => row()!.querySelector('button')!.click())

test('an idle space says how many of its subagents still run, and never claims to run itself', () => {
  render([chatOf('space'), sub('a')])
  expect(row()!.textContent).toBe('Waiting for 1 subagent')
  expect(container.querySelector('[data-working]')).toBeNull()
  expect(row()!.querySelector('.shimmer')).toBeNull()
  expect(container.querySelector('button[aria-label^="Stop"]')).toBeNull()
  render([chatOf('space'), sub('a'), sub('b', 'waiting'), sub('c', 'stopping'), sub('d', 'idle'), sub('e', 'running', 'another')])
  expect(row()!.textContent).toBe('Waiting for 3 subagents')
})

test('finished subagents, and a space that runs itself, show no such line', () => {
  render([chatOf('space'), sub('a', 'idle')])
  expect(row()).toBeNull()
  render([chatOf('space', { status: 'running' }), sub('a')])
  expect(row()).toBeNull()
  expect(container.querySelector('[data-working]')).not.toBeNull()
})

test('one opens that subagent; several open the sidebar, or go to the first one listed there', async () => {
  render([chatOf('space'), sub('a')])
  press()
  expect(select).toHaveBeenCalledWith('a')
  render([chatOf('space'), sub('a'), sub('b')])
  press()
  expect(select).not.toHaveBeenCalled()
  expect(toggleSidebar).toHaveBeenCalledTimes(1)
  const nav = document.body.appendChild(document.createElement('nav'))
  nav.innerHTML = '<button data-chat-id="a"></button>'
  render([chatOf('space'), sub('a'), sub('b')], { sidebarOpen: true })
  press()
  expect(toggleSidebar).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(document.activeElement).toBe(nav.firstElementChild))
  nav.remove()
})

test('cut off from Kothar it claims nothing, and it sits in the room the reply keeps, so nothing moves', () => {
  render([chatOf('space'), sub('a')], { connected: false })
  expect(row()!.textContent).toBe('')
  expect(row()!.className).toContain('h-(--working-row)')
  expect(row()!.previousElementSibling!.querySelector(':scope > [data-reply-end]')).not.toBeNull()
  const css = readFileSync(join(import.meta.dirname, 'styles.css'), 'utf8')
  // The feed's 10 px gap and its own line: exactly --reply-end-room, taken back.
  expect(css).toContain('+ [data-waiting-on] {\n  margin-top: calc(-10px - var(--working-row));')
})
