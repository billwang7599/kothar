// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, ContextItem, WorkFolder } from '@kothar/core/shared'
import { ChatHeader } from './chat/header.tsx'
import { FoldersBody } from './chat/folders-body.tsx'
import { setToastSink, type ToastRequest } from './controls.tsx'
import { accessSummary } from './context-panel.tsx'
import { RightSidebar } from './right-sidebar.tsx'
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
    <RightSidebar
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

// A space's folders panel, opened from the folder button in its top bar.
function folders(chats: ChatView[], chatId: string, items: ContextItem[] = []) {
  render(<FoldersBody chat={chats.find((c) => c.id === chatId)!} chats={chats} items={items} readOnly={false} connected send={() => {}} />)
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
  expect(accessSummary([{}], sandboxed, [folder('/x', { mode: 'readOnly' })]).parts[1]).toBe(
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

test('Context is what the agent is given: no permissions summary or Change…, which live in the message box’s chip', () => {
  const space: ChatView = { ...base, id: 'space', name: 'Storefront' }
  panel([space], 'space', { tab: 'context', items: [folder('/code/a', { mode: 'edit' })] })
  expect(host.querySelector('section[aria-label="What agents here may do"]')).toBeNull()
  expect(host.querySelector('button[aria-label="Change permissions"]')).toBeNull()
})

test('the work folder and install command sit at the end of the folders panel, with no Advanced fold and no Permissions block', () => {
  const space: ChatView = { ...base, id: 'space', name: 'Storefront', workDir: '/w/space', folders: ['/code/a'] }
  folders([space], 'space')
  expect(host.querySelector('section[aria-label="Permissions"]')).toBeNull()
  expect(host.querySelector('details')).toBeNull()
  const group = host.querySelector('[data-folders-body]')!
  expect(group.querySelector('section[aria-label="Work folder"]')!.textContent).toContain('Work folder')
  // A quiet row, which opens its box on a click.
  const install = group.querySelector('section[aria-label="Install command"]')!
  expect(install.querySelector('textarea')).toBeNull()
  act(() => install.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click())
  expect(install.querySelector('textarea')).not.toBeNull()
})

test('the install command waits for a folder, unless one is set already', () => {
  const shown = (change: Partial<ChatView>) => {
    folders([{ ...base, id: 'space', name: 'Trip', workDir: '/w/space', ...change }], 'space')
    return !!host.querySelector('section[aria-label="Install command"]')
  }
  expect([shown({}), shown({ folders: ['/code/a'] }), shown({ setupScript: 'npm ci' })]).toEqual([false, true, true])
  expect(host.querySelector('section[aria-label="Work folder"]')).not.toBeNull()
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

test("a closed row keeps its source pill on the row, and the whole row is the open target", () => {
  const space: ChatView = { ...base, id: 'space', name: 'Storefront' }
  const worker: ChatView = { ...base, id: 'sub', name: 'Image caching', parentId: 'space', worker: true }
  folders([space, worker], 'sub', [folder('/code/web')])
  const toggle = host.querySelector<HTMLButtonElement>('button[aria-label="Open web"]')!
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  const row = toggle.closest('[data-path-row]')!
  expect(row.querySelector('[data-source-pill]')!.textContent).toBe('From Storefront')
  expect(toggle.className).toContain('after:inset-0')
  // A row, not a card: no box, no raised fill.
  expect(row.className).not.toContain('border')
  expect(row.className).not.toContain('shadow-raised')
})

test('a subagent’s own card says This subagent', () => {
  const space: ChatView = { ...base, id: 'space', name: 'Storefront' }
  const sub: ChatView = { ...base, id: 'sub', name: 'Fix', parentId: 'space', worker: true }
  folders([space, sub], 'sub', [{ ...folder('/code/web'), from: 'sub' }])
  expect(host.querySelector('[data-source-pill]')!.textContent).toBe('This subagent')
})

test('a space’s own row has no source pill: everything in its folders panel is the space’s unless it says otherwise', () => {
  const space: ChatView = { ...base, id: 'space', name: 'Storefront' }
  folders([space], 'space', [folder('/code/web')])
  expect(host.querySelector('[data-source-pill]')).toBeNull()
  expect(host.querySelector('button[aria-label="Open web"]')).not.toBeNull()
})
