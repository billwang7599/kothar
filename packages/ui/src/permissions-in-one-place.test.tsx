// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, ContextItem, WorkFolder } from '@kothar/core/shared'
import { ChatHeader } from './chat/header.tsx'
import { setToastSink, type ToastRequest } from './controls.tsx'
import { accessSummary, ContextPanel, PERMISSIONS } from './context-panel.tsx'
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

const row = (name: keyof typeof PERMISSIONS) => host.querySelector<HTMLElement>(`[data-permission="${name}"]`)!
const select = (name: keyof typeof PERMISSIONS) =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="${PERMISSIONS[name].label}"]`)!
function choose(name: keyof typeof PERMISSIONS, option: string) {
  act(() => select(name).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  const item = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.replace('✓', '') === option)!
  act(() => item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
}
const button = (text: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === text)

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

test('Context opens with the summary, and Change… opens General at Permissions with its first row focused', () => {
  const space: ChatView = { ...base, id: 'space', name: 'Storefront' }
  panel([space], 'space', { tab: 'context', items: [folder('/code/a', { mode: 'edit' })] })
  const summary = host.querySelector('section[aria-label="What agents here may do"]')!
  expect(summary.textContent).toContain('Sandboxed · writes in work folder + 1 folder · network asks')
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Change permissions"]')!.click())
  expect(localStorage.getItem('kothar.panelTab')).toBe('general')
  expect(document.activeElement).toBe(select('editAnywhere'))
  expect(row('editAnywhere').dataset.lit).toBeDefined()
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

test('Default sends no value, On and Off send one, and only rows set here say so', () => {
  const space: ChatView = { ...base, id: 'space', name: 'Storefront', autoFetch: false }
  const sent = panel([space], 'space')
  expect(select('autoRunCommands').textContent).toBe('Default (On)')
  expect(row('autoRunCommands').textContent).not.toContain('Set here')
  expect(select('autoFetch').textContent).toBe('Off')
  expect(row('autoFetch').textContent).toContain('Set here')
  choose('autoRunCommands', 'Off')
  choose('autoNetworkCommands', 'On')
  choose('autoFetch', 'Default (On)')
  expect(sent).toEqual([
    { type: 'chat.setPermission', chatId: 'space', name: 'autoRunCommands', enabled: false },
    { type: 'chat.setPermission', chatId: 'space', name: 'autoNetworkCommands', enabled: true },
    { type: 'chat.setPermission', chatId: 'space', name: 'autoFetch' },
  ])
})

test('Use Settings for all clears every row set here, and its Undo puts them back', () => {
  const space: ChatView = { ...base, id: 'space', name: 'Storefront', autoFetch: false, autoNetworkCommands: true }
  const sent = panel([space], 'space')
  act(() => button('Use Settings for all')!.click())
  expect(sent).toEqual([
    { type: 'chat.setPermission', chatId: 'space', name: 'autoNetworkCommands' },
    { type: 'chat.setPermission', chatId: 'space', name: 'autoFetch' },
  ])
  expect(toasts.at(-1)!.message).toBe('2 permissions follow Settings again')
  sent.length = 0
  act(() => toasts.at(-1)!.action!.run())
  expect(sent).toEqual([
    { type: 'chat.setPermission', chatId: 'space', name: 'autoNetworkCommands', enabled: true },
    { type: 'chat.setPermission', chatId: 'space', name: 'autoFetch', enabled: false },
  ])
  panel([{ ...space, autoFetch: undefined, autoNetworkCommands: undefined }], 'space')
  expect(button('Use Settings for all')).toBeUndefined()
})

test("a worker's Default names its space when the space sets the switch", () => {
  const space: ChatView = { ...base, id: 'space', name: 'Storefront', autoNetworkCommands: true }
  const worker: ChatView = { ...base, id: 'sub', name: 'Image caching', parentId: 'space', worker: true, autoRead: false }
  panel([space, worker], 'sub')
  expect(select('autoNetworkCommands').textContent).toBe('Default (On)')
  expect(row('autoNetworkCommands').textContent).toContain('From Storefront')
  expect(row('autoRunCommands').textContent).not.toContain('From')
  expect(button('Use Storefront’s for all')).toBeDefined()
})

test.each([
  ['Allow all is on: show the setting', { allowAll: true }, 'allowAll'],
  ['Edits anywhere: show the setting', { editAnywhere: true }, 'editAnywhere'],
] as const)('the %s chip opens General at Permissions and focuses its row', (chipName, switches, name) => {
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
  expect(document.activeElement).toBe(select(name))
  expect(row(name).dataset.lit).toBeDefined()
  expect(row(name).className).toContain('motion-reduce:transition-none')
})

test('the highlight from Change… clears on its own', () => {
  vi.useFakeTimers()
  const space: ChatView = { ...base, id: 'space', name: 'Storefront' }
  panel([space], 'space', { tab: 'context' })
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Change permissions"]')!.click())
  expect(row('editAnywhere').dataset.lit).toBeDefined()
  act(() => vi.advanceTimersByTime(2000))
  expect(row('editAnywhere').dataset.lit).toBeUndefined()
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

test('the More fold keeps its count, says what is set here, and is at least 24 px tall', () => {
  const space: ChatView = { ...base, id: 'space', name: 'Storefront', autoEnvCommands: true }
  panel([space], 'space')
  const summary = () => [...host.querySelectorAll('summary')].find((s) => s.textContent?.startsWith('More'))!
  expect(summary().textContent).toBe('More (2 on · 1 set here)')
  panel([{ ...space, autoEnvCommands: undefined, autoFetch: false }], 'space')
  expect(summary().textContent).toBe('More (1 set here)')
  panel([{ ...space, autoEnvCommands: undefined }], 'space')
  const summary2 = summary()
  expect(summary2.textContent).toBe('More (1 on)')
  expect(summary2.className).toContain('min-h-24')
})
