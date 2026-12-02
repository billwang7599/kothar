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
  render(
    <ContextPanel
      chatId={chatId}
      items={options.items ?? []}
      chats={chats}
      workFolder={options.workFolder ?? sandboxed}
      readOnly={false}
      connected
      send={(m) => sent.push(m)}
    />,
  )
  return sent
}

// The General tab's Permissions: its profile picker, highlighted while brought into view.
const section = () => host.querySelector<HTMLElement>('[data-permission="profile"]')!
const picker = () => host.querySelector<HTMLButtonElement>('button[aria-label="Permission profile"]')!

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

test('Context opens with the summary, and Change… opens General at Permissions with its profile picker focused', () => {
  const space: ChatView = { ...base, id: 'space', name: 'Storefront' }
  panel([space], 'space', { tab: 'context', items: [folder('/code/a', { mode: 'edit' })] })
  const summary = host.querySelector('section[aria-label="What agents here may do"]')!
  expect(summary.textContent).toContain('Sandboxed · writes in work folder + 1 folder · network asks')
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Change permissions"]')!.click())
  expect(localStorage.getItem('kothar.panelTab')).toBe('general')
  expect(document.activeElement).toBe(picker())
  expect(section().dataset.lit).toBeDefined()
})

test('General puts Permissions first and folds the work folder and setup script under Advanced', () => {
  const space: ChatView = { ...base, id: 'space', name: 'Storefront', workDir: '/w/space' }
  panel([space], 'space')
  const sections = [...host.querySelectorAll('[role="tabpanel"] > section, [role="tabpanel"] > details')]
  expect(sections[0]!.getAttribute('aria-label')).toBe('Permissions')
  const advanced = [...host.querySelectorAll('details')].find((d) => d.querySelector('summary')?.textContent === 'Advanced')!
  expect(advanced.open).toBe(false)
  expect(advanced.querySelector('section[aria-label="Work folder"]')).not.toBeNull()
  expect(advanced.querySelector('section[aria-label="Worker setup script"]')).not.toBeNull()
})

test.each([
  ['Allow all is on: show the setting', { allowAll: true }],
  ['Edits anywhere: show the setting', { editAnywhere: true }],
] as const)('the %s chip opens General at Permissions and focuses its profile picker', (chipName, switches) => {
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
      <ContextPanel chatId="space" items={[]} chats={[space]} workFolder={sandboxed} readOnly={false} connected send={() => {}} />
    </>,
  )
  const chip = host.querySelector<HTMLButtonElement>(`header button[aria-label="${chipName}"]`)!
  expect(chip.getAttribute('class')).toContain('min-h-24')
  act(() => chip.click())
  expect(openSide).toHaveBeenCalledExactlyOnceWith('right')
  expect(toggleContext).not.toHaveBeenCalled()
  setSideOpener(() => {})
  expect(localStorage.getItem('kothar.panelTab')).toBe('general')
  expect(document.activeElement).toBe(picker())
  expect(section().dataset.lit).toBeDefined()
  expect(section().className).toContain('motion-reduce:transition-none')
})

test('the highlight from Change… clears on its own', () => {
  vi.useFakeTimers()
  const space: ChatView = { ...base, id: 'space', name: 'Storefront' }
  panel([space], 'space', { tab: 'context' })
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Change permissions"]')!.click())
  expect(section().dataset.lit).toBeDefined()
  act(() => vi.advanceTimersByTime(2000))
  expect(section().dataset.lit).toBeUndefined()
  vi.useRealTimers()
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

test('a chat’s own card says This chat and is drawn raised', () => {
  const space: ChatView = { ...base, id: 'space', name: 'Storefront' }
  panel([space], 'space', { tab: 'context', items: [folder('/code/web')] })
  const pill = host.querySelector('[data-source-pill]')!
  expect(pill.textContent).toBe('This chat')
  expect(pill.closest('.rounded-lg')!.className).toContain('shadow-raised')
})
