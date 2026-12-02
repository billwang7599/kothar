// @vitest-environment jsdom
// The General tab's Permissions: one profile picker (the message box chip's choices) instead of a row per switch.
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { BUILT_IN_PROFILES, PERMISSION_SWITCHES, type ClientMessage, type PermissionSwitch, type WorkFolder } from '@kothar/core/shared'
import { ConfirmDialog, setToastSink } from './controls.tsx'
import { ContextPanel } from './context-panel.tsx'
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

let opened = 0
function panel(chats: ChatView[], chatId: string, sent: ClientMessage[] = [], workFolder: WorkFolder = sandboxed) {
  const node: ReactNode = (
    <LazyMotion features={domAnimation} strict>
      <MotionConfig transition={{ duration: 0 }}>
        <Tooltip.Provider delayDuration={0}>
          <ContextPanel chatId={chatId} items={[]} chats={chats} workFolder={workFolder} readOnly={false} connected send={(m) => sent.push(m)} openProfiles={() => opened++} />
          <ConfirmDialog />
        </Tooltip.Provider>
      </MotionConfig>
    </LazyMotion>
  )
  act(() => root.render(node))
  return sent
}

const ALWAYS_ASK = BUILT_IN_PROFILES[0]!.switches
const READ_ONLY = BUILT_IN_PROFILES[1]!.switches
const every = (on: boolean) => Object.fromEntries(PERMISSION_SWITCHES.map((s) => [s, on])) as Record<PermissionSwitch, boolean>
const picker = () => host.querySelector<HTMLButtonElement>('button[aria-label="Permission profile"]')!
function options() {
  act(() => picker().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  return [...document.querySelectorAll<HTMLElement>('[role="option"]')]
}
function choose(label: string) {
  const item = options().find((o) => o.textContent?.replace('✓', '') === label)!
  act(() => item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
}
const confirmDialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]')
const inDialog = (name: string) => [...confirmDialog()!.querySelectorAll('button')].find((b) => b.textContent === name)!
const settle = () => act(async () => {})

test('lists no switch rows, only the profile picker, a summary and a way to Settings', () => {
  panel([space(ALWAYS_ASK)], 'space')
  expect(host.querySelectorAll('[role="switch"]')).toHaveLength(0)
  expect(host.querySelector('[data-permission="autoFetch"]')).toBeNull()
  expect(host.textContent).not.toContain('Allowed SSH hosts')
  expect(picker().textContent).toBe('Always ask')
  expect(host.querySelector('[data-permission-summary]')!.textContent).toBe('Sandboxed · writes in work folder · commands ask · reads outside ask · web pages ask')
  opened = 0
  act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Edit profiles in Settings')!.click())
  expect(opened).toBe(1)
})

test('offers the same choices as the message box chip, the user’s own under Your profiles', () => {
  const careful = { id: 'careful', name: 'Careful', switches: every(false) }
  panel([space(READ_ONLY)], 'space', [], { ...sandboxed, profiles: [careful] })
  expect(options().map((o) => o.textContent?.replace('✓', ''))).toEqual(['Always ask', 'Read only', 'Allow all', 'Careful'])
  expect(document.body.textContent).toContain('Your profiles')
})

test('picking a profile puts this chat on it', () => {
  const sent = panel([space(ALWAYS_ASK)], 'space')
  choose('Read only')
  expect(sent).toEqual([{ type: 'chat.setProfile', chatId: 'space', profile: 'read-only' }])
})

test('a chat whose switches match no profile says Custom, which can’t be picked, and why', () => {
  panel([space()], 'space')
  expect(picker().textContent).toBe('Custom')
  expect(host.textContent).toContain('match no profile')
  expect(options().find((o) => o.textContent?.includes('Custom'))!.hasAttribute('data-disabled')).toBe(true)
})

test('a worker with no switches of its own follows its space’s profile, and says so', () => {
  panel([space({ ...READ_ONLY, profile: 'read-only' }), worker()], 'sub')
  expect(picker().textContent).toBe('Read only')
  expect(host.textContent).toContain('From Storefront')
  panel([space({ ...ALWAYS_ASK, profile: 'always-ask' }), worker()], 'sub')
  expect(picker().textContent).toBe('Always ask')
})

test('turning Allow all on asks first, and sends only once the user says yes; off never asks', async () => {
  const sent = panel([space(ALWAYS_ASK)], 'space')
  choose('Allow all')
  expect(confirmDialog()!.textContent).toContain('Allow everything in Storefront?')
  act(() => inDialog('Cancel').click())
  await settle()
  expect(sent).toEqual([])
  choose('Allow all')
  act(() => inDialog('Allow all').click())
  await settle()
  expect(sent).toEqual([{ type: 'chat.setProfile', chatId: 'space', profile: 'allow-all' }])
  sent.length = 0
  panel([space({ allowAll: true, profile: 'allow-all' })], 'space', sent)
  expect(picker().className).toContain('text-amber')
  choose('Always ask')
  await settle()
  expect(confirmDialog()).toBeNull()
  expect(sent).toEqual([{ type: 'chat.setProfile', chatId: 'space', profile: 'always-ask' }])
})
