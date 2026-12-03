// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, ContextItem, WorkFolder } from '@kothar/core/shared'
import { ChatHeader } from './chat/header.tsx'
import { setToastSink, type ToastRequest } from './controls.tsx'
import { accessSummary, ContextPanel } from './context-panel.tsx'
import { setSideOpener } from './panel-tab.ts'
import { PermissionChip } from './chat/permission-chip.tsx'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLDivElement
let toasts: ToastRequest[]

beforeEach(() => {
  localStorage.clear()
  toasts = []
  setToastSink((t) => toasts.push(t))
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

const render = (node: ReactNode) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>{node}</Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )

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
const folder = (path: string, extra: Partial<ContextItem> = {}): ContextItem => ({
  section: 'folders',
  path,
  from: 'space',
  enabled: true,
  text: '',
  ...extra,
})

function panel(chats: ChatView[], chatId: string, options: { tab?: string; items?: ContextItem[]; workFolder?: WorkFolder } = {}) {
  const sent: ClientMessage[] = []
  localStorage.setItem('kothar.panelTab', options.tab ?? 'general')
  const chat = chats.find((c) => c.id === chatId)!
  render(
    <>
    <PermissionChip chat={chat} above={[]} workFolder={options.workFolder ?? sandboxed} disabled={false} send={(m) => sent.push(m)} />
    <ContextPanel
      chatId={chatId}
      items={options.items ?? []}
      chats={chats}
      workFolder={options.workFolder ?? sandboxed}
      readOnly={false}
      connected
      send={(m) => sent.push(m)}
    />
    </>,
  )
  return sent
}

// The message box's permission chip, and its menu once open.
const chipMenuOpen = () => document.querySelector('[data-permission-profile="always-ask"]') !== null

test('the summary says sandboxed, where agents write, and what asks', () => {
  const items = [folder('/code/a', { mode: 'edit' }), folder('/code/b', { mode: 'edit' }), folder('/code/c', { git: true })]
  expect(accessSummary([{}], sandboxed, items).parts.join(' · ')).toBe('Sandboxed · writes in work folder + 2 folders · network asks')
  expect(accessSummary([{ autoNetworkCommands: true }], sandboxed).parts.join(' · ')).toBe('Sandboxed · writes in work folder · commands run')
  expect(accessSummary([{ autoRunCommands: false, autoFetch: false }], sandboxed).parts).toEqual([
    'Sandboxed',
    'writes in work folder',
    'commands ask',
    'web pages ask',
  ])
  expect(accessSummary([{}], sandboxed, [folder('/x', { mode: 'readOnly' }), folder('/y', { mode: 'edit', enabled: false })]).parts[1]).toBe(
    'writes in work folder',
  )
})

test('the summary warns when the chat runs without the sandbox, or with Allow all', () => {
  expect(accessSummary([{ editAnywhere: true }], sandboxed)).toEqual({
    parts: ['Not sandboxed', 'writes in work folder, elsewhere asks', 'commands ask'],
    warn: true,
  })
  expect(accessSummary([{}], { defaultPath: '/w', canSandbox: false }).parts[0]).toBe('Not sandboxed')
  expect(accessSummary([{}, { allowAll: true }], sandboxed)).toEqual({ parts: ['Allow all', 'no sandbox', 'nothing asks'], warn: true })
})

test('Context opens with the summary, and Change… opens the message box’s permission chip menu', () => {
  const space: ChatView = { ...base, id: 'space', name: 'Storefront' }
  panel([space], 'space', { tab: 'context', items: [folder('/code/a', { mode: 'edit' })] })
  const summary = host.querySelector('section[aria-label="What agents here may do"]')!
  expect(summary.textContent).toContain('Sandboxed · writes in work folder + 1 folder · network asks')
  expect(chipMenuOpen()).toBe(false)
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Change permissions"]')!.click())
  expect(chipMenuOpen()).toBe(true)
  // It stays on Context: General has no permissions any more.
  expect(localStorage.getItem('kothar.panelTab')).toBe('context')
})

test('General folds the work folder and setup script under Advanced, with no Permissions block above', () => {
  const space: ChatView = { ...base, id: 'space', name: 'Storefront', workDir: '/w/space' }
  panel([space], 'space')
  const sections = [...host.querySelectorAll('[role="tabpanel"] > section, [role="tabpanel"] > details')]
  expect(sections.map((el) => el.getAttribute('aria-label'))).not.toContain('Permissions')
  const advanced = [...host.querySelectorAll('details')].find((d) => d.querySelector('summary')?.textContent === 'Advanced')!
  expect(advanced.open).toBe(false)
  expect(advanced.querySelector('section[aria-label="Work folder"]')).not.toBeNull()
  expect(advanced.querySelector('section[aria-label="Install command"]')).not.toBeNull()
})

test.each([
  ['Allow all is on: change permissions', { allowAll: true }],
  ['Edits anywhere: change permissions', { editAnywhere: true }],
] as const)('the %s chip opens the message box’s permission chip menu', (chipName, switches) => {
  const space: ChatView = { ...base, id: 'space', name: 'Storefront', ...switches }
  localStorage.setItem('kothar.panelTab', 'context')
  const toggleContext = vi.fn()
  const openSide = vi.fn()
  setSideOpener(openSide)
  render(
    <>
      <ChatHeader
        chat={space}
        line={[space]}
        workFolder={sandboxed}
        engineOff={false}
        canSend
        send={() => {}}
        openSettings={() => {}}
        sidebarOpen
        toggleSidebar={() => {}}
        contextOpen={false}
        toggleContext={toggleContext}
      />
      <PermissionChip chat={space} above={[]} workFolder={sandboxed} disabled={false} send={() => {}} />
    </>,
  )
  const chip = host.querySelector<HTMLButtonElement>(`header button[aria-label="${chipName}"]`)!
  expect(chip.getAttribute('class')).toContain('min-h-24')
  act(() => chip.click())
  expect(chipMenuOpen()).toBe(true)
  expect(openSide).not.toHaveBeenCalled()
  expect(toggleContext).not.toHaveBeenCalled()
  setSideOpener(() => {})
})

test("a folded card keeps its source pill in the header, and its whole header row is the fold target", () => {
  const space: ChatView = { ...base, id: 'space', name: 'Storefront' }
  const worker: ChatView = { ...base, id: 'sub', name: 'Image caching', parentId: 'space', worker: true }
  panel([space, worker], 'sub', { tab: 'context', items: [folder('/code/web')] })
  const toggle = host.querySelector<HTMLButtonElement>('button[aria-label="Collapse web"]')!
  act(() => toggle.click())
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  const header = toggle.closest('.relative')!
  expect(header.querySelector('[data-source-pill]')!.textContent).toBe('From Storefront')
  expect(toggle.className).toContain('after:inset-0')
  expect(header.className).toContain('min-h-28')
  expect(toggle.closest('.rounded-lg')!.className).not.toContain('shadow-raised')
})

test('a subagent’s own card says This subagent', () => {
  const space: ChatView = { ...base, id: 'space', name: 'Storefront' }
  const sub: ChatView = { ...base, id: 'sub', name: 'Fix', parentId: 'space', worker: true }
  panel([space, sub], 'sub', { tab: 'context', items: [{ ...folder('/code/web'), from: 'sub' }] })
  expect(host.querySelector('[data-source-pill]')!.textContent).toBe('This subagent')
})

test('a space’s own card says This space and is drawn raised', () => {
  const space: ChatView = { ...base, id: 'space', name: 'Storefront' }
  panel([space], 'space', { tab: 'context', items: [folder('/code/web')] })
  const pill = host.querySelector('[data-source-pill]')!
  expect(pill.textContent).toBe('This space')
  expect(pill.closest('.rounded-lg')!.className).toContain('shadow-raised')
})
