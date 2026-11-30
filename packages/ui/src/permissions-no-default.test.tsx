// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, WorkFolder } from '@kothar/core/shared'
import { ConfirmDialog, setToastSink } from './controls.tsx'
import { ContextPanel, PERMISSIONS } from './context-panel.tsx'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('kothar.panelTab', 'general')
  setToastSink(() => {})
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView = vi.fn()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setToastSink(undefined)
  vi.unstubAllGlobals()
})

const base: Omit<ChatView, 'id' | 'name'> = {
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
}
const sandboxed: WorkFolder = { defaultPath: '/w', canSandbox: true }
const space = (extra: Partial<ChatView> = {}): ChatView => ({ ...base, id: 'space', name: 'Storefront', ...extra })
const worker = (extra: Partial<ChatView> = {}): ChatView => ({
  ...base,
  id: 'sub',
  name: 'Image caching',
  parentId: 'space',
  worker: true,
  ...extra,
})

function panel(chats: ChatView[], chatId: string, sent: ClientMessage[] = []) {
  const node: ReactNode = (
    <LazyMotion features={domAnimation} strict>
      <MotionConfig transition={{ duration: 0 }}>
        <Tooltip.Provider delayDuration={0}>
          <ContextPanel chatId={chatId} items={[]} chats={chats} workFolder={sandboxed} readOnly={false} connected send={(m) => sent.push(m)} />
          <ConfirmDialog />
        </Tooltip.Provider>
      </MotionConfig>
    </LazyMotion>
  )
  act(() => root.render(node))
  return sent
}

const row = (name: keyof typeof PERMISSIONS) => host.querySelector<HTMLElement>(`[data-permission="${name}"]`)!
const select = (name: keyof typeof PERMISSIONS) =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="${PERMISSIONS[name].label}"]`)!
function options(name: keyof typeof PERMISSIONS) {
  act(() => select(name).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  return [...document.querySelectorAll('[role="option"]')]
}
function choose(name: keyof typeof PERMISSIONS, option: 'On' | 'Off') {
  const item = options(name).find((o) => o.textContent?.replace('✓', '') === option)!
  act(() => item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
}

test('each row offers only On and Off', () => {
  panel([space()], 'space')
  expect(options('autoFetch').map((o) => o.textContent?.replace('✓', ''))).toEqual(['On', 'Off'])
})

test('picking the value the space gives clears the worker’s own setting', () => {
  const sent = panel([space({ autoNetworkCommands: true }), worker({ autoNetworkCommands: false })], 'sub')
  expect(select('autoNetworkCommands').textContent).toBe('Off')
  expect(row('autoNetworkCommands').textContent).toContain('Set here')
  choose('autoNetworkCommands', 'On')
  expect(sent).toEqual([{ type: 'chat.setPermission', chatId: 'sub', name: 'autoNetworkCommands' }])
})

test('picking the other value sets it for this chat', () => {
  const sent = panel([space({ autoNetworkCommands: true }), worker()], 'sub')
  expect(row('autoNetworkCommands').textContent).toContain('From Storefront')
  choose('autoNetworkCommands', 'Off')
  expect(sent).toEqual([{ type: 'chat.setPermission', chatId: 'sub', name: 'autoNetworkCommands', enabled: false }])
})

test('a row that follows its space switches when the space’s value changes', () => {
  panel([space({ autoFetch: false }), worker()], 'sub')
  expect(select('autoFetch').textContent).toBe('Off')
  panel([space({ autoFetch: true }), worker()], 'sub')
  expect(select('autoFetch').textContent).toBe('On')
  expect(row('autoFetch').textContent).not.toContain('Set here')
})

test('turning Allow all on asks first, and sends only once the user says yes', async () => {
  const sent = panel([space()], 'space')
  choose('allowAll', 'On')
  expect(sent).toEqual([])
  const ok = [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button, [role="dialog"] button')].find(
    (b) => b.textContent === 'Allow all',
  )!
  await act(async () => ok.click())
  expect(sent).toEqual([{ type: 'chat.setPermission', chatId: 'space', name: 'allowAll', enabled: true }])
})
