// @vitest-environment jsdom
// The Context panel picks no permissions and no setup: the message box's chip and model menu do (Bill: keep it in the
// composer). What the General tab's Permissions block said moved into the chip's hint.
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { BUILT_IN_PROFILES, type ClientMessage, type WorkFolder } from '@kothar/core/shared'
import { ConfirmDialog, setToastSink } from './controls.tsx'
import { ContextPanel } from './context-panel.tsx'
import { chipHint, inheritedFrom } from './chat/permission-chip.tsx'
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

function panel(chats: ChatView[], chatId: string, sent: ClientMessage[] = [], workFolder: WorkFolder = sandboxed) {
  const node: ReactNode = (
    <LazyMotion features={domAnimation} strict>
      <MotionConfig transition={{ duration: 0 }}>
        <Tooltip.Provider delayDuration={0}>
          <ContextPanel chatId={chatId} items={[]} chats={chats} workFolder={workFolder} readOnly={false} connected send={(m) => sent.push(m)} />
          <ConfirmDialog />
        </Tooltip.Provider>
      </MotionConfig>
    </LazyMotion>
  )
  act(() => root.render(node))
  return sent
}

const READ_ONLY = BUILT_IN_PROFILES[1]!.switches
const buttonText = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text)

test.each([
  ['a space', [space({ setup: 'aa11' })], 'space'],
  ['a worker', [space(), worker()], 'sub'],
] as const)('the General tab of %s has no permissions select, no Setup select and no Permissions heading', (_, chats, id) => {
  panel([...chats], id)
  expect(host.querySelector('[role="tabpanel"]')!.getAttribute('aria-label')).toBe('General')
  expect(host.querySelector('button[aria-label="Permission profile"]')).toBeNull()
  expect(host.querySelector('button[aria-label="Setup"]')).toBeNull()
  expect(host.querySelector('section[aria-label="Permissions"]')).toBeNull()
  expect(host.querySelector('section[aria-label="Setup"]')).toBeNull()
  expect(host.querySelectorAll('[role="switch"]')).toHaveLength(0)
  for (const text of ['Edit profiles in Settings', 'Edit setups…', 'Make a setup…', 'About permissions', 'How setups work'])
    expect(host.textContent, text).not.toContain(text)
  // General keeps what isn't permissions or setup.
  expect(host.querySelector('section[aria-label="View"]')).not.toBeNull()
})

test('what the General tab said moved into the chip’s hint: what agents may do, and whose profile a worker follows', () => {
  const view = { chat: worker(), above: [space({ ...READ_ONLY, profile: 'read-only' })], workFolder: sandboxed }
  expect(inheritedFrom(view)).toBe('Storefront')
  const hint = chipHint('read-only', [], view)
  expect(hint).toContain('Permissions in this chat: Read only, from Storefront.')
  expect(hint).toContain('Now: Sandboxed · writes in work folder · commands ask')
  expect(inheritedFrom({ chat: worker({ autoRead: true }), above: view.above })).toBeUndefined()
  expect(buttonText('Change…')).toBeUndefined()
})
