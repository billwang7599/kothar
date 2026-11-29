// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { ChatHeader } from './chat/header.tsx'
import { InboxPopup } from './inbox-popup.tsx'
import { INBOX_ID, setWaiting, sidebarToggleLabel } from './inbox.ts'
import { openPopup } from './panel-tab.ts'
import { formatBinding } from './shortcuts.ts'
import type { ChatView, Permission } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const chat = (id: string, over: Partial<ChatView> = {}): ChatView => ({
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
  ...over,
})
const ask = (requestId: string): Permission => ({
  requestId,
  name: 'Bash',
  toolKind: 'shell',
  summary: 'ls -la',
  input: {},
  outcome: 'pending',
})

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  openPopup(null)
  setWaiting(0)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  act(() => setWaiting(0))
})

const render = (node: React.ReactNode) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }} reducedMotion="always">
          <Tooltip.Provider delayDuration={0}>{node}</Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )

const header = (sidebarOpen: boolean) => (
  <ChatHeader
    chat={chat('space', { name: 'Payments' })}
    line={[chat('space', { name: 'Payments' })]}
    workFolder={{ defaultPath: '/w', canSandbox: true }}
    engineOff={false}
    canSend
    send={() => {}}
    openSettings={() => {}}
    sidebarOpen={sidebarOpen}
    toggleSidebar={() => {}}
    contextOpen={false}
    toggleContext={() => {}}
  />
)

test("an Inbox entry under its space's heading names only a worker, never the space again", () => {
  const space = chat('space', { name: 'Payments', status: 'waiting', items: [{ kind: 'permission', ...ask('r1') }] })
  const worker = chat('w1', {
    name: 'Refunds worker',
    parentId: 'space',
    worker: true,
    status: 'waiting',
    items: [{ kind: 'permission', ...ask('r2') }],
  })
  render(<InboxPopup chats={[space, worker]} selectedId="space" connected send={() => {}} select={() => {}} />)
  act(() => openPopup(INBOX_ID))
  const popup = document.querySelector<HTMLElement>(`[data-popup="${INBOX_ID}"]`)!
  expect([...popup.querySelectorAll('h3')].map((h) => h.textContent)).toEqual(['Payments'])
  const heads = [...popup.querySelectorAll('[data-inbox-entry] > div:first-child > span')].map((s) => s.textContent)
  expect(heads).toHaveLength(2)
  expect(heads.filter((h) => h!.includes('Payments'))).toEqual([])
  expect(heads).toContainEqual(expect.stringMatching(/^Waiting /))
  expect(heads).toContainEqual(expect.stringMatching(/^Refunds worker · waiting /))
})

test('the button that shows a hidden left sidebar carries the Inbox count, in its name too', () => {
  render(header(false))
  const toggle = () => host.querySelector<HTMLButtonElement>('button[aria-pressed]')!
  expect(host.querySelector('[data-inbox-count]')).toBeNull()
  expect(toggle().getAttribute('aria-label')).toBe('Left sidebar')
  act(() => setWaiting(3))
  expect(host.querySelector('[data-inbox-count]')!.textContent).toBe('3')
  expect(host.querySelector('[data-inbox-count]')!.getAttribute('aria-hidden')).toBe('true')
  expect(toggle().getAttribute('aria-label')).toBe('Left sidebar, 3 waiting in the Inbox')
  render(header(true))
  expect(host.querySelector('[data-inbox-count]')).toBeNull()
  expect(toggle().getAttribute('aria-label')).toBe('Left sidebar')
})

test('the count caps at 99+ and the label stays plain while the sidebar shows', () => {
  render(header(false))
  act(() => setWaiting(140))
  expect(host.querySelector('[data-inbox-count]')!.textContent).toBe('99+')
  expect(sidebarToggleLabel('Sidebar', true, 5)).toBe('Sidebar')
})

test('↩ is drawn as text, not an emoji', () => {
  expect(formatBinding('Mod+Shift+Enter', true)).toBe('⇧⌘↩\uFE0E')
  expect(formatBinding('Mod+Shift+Enter', false)).toBe('Ctrl+Shift+Enter')
})
