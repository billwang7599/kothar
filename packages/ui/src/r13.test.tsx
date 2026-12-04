// @vitest-environment jsdom
import { act, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, EngineInfo, ExtensionInfo, StatusLineInfo, WorkersSettings, WorkFolder } from '@kothar/core/shared'
import { ContextPanel } from './context-panel.tsx'
import { SettingsLinkContext } from './extension-view.tsx'
import { SettingsDialog, type SettingsPage } from './settings.tsx'
import { searchSettings, settingsIndex } from './settings/search.ts'
import type { ChatView } from './state.ts'
import { toolLabel } from './tool-labels.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  Element.prototype.scrollIntoView = vi.fn()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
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

const space: ChatView = {
  id: 's1',
  name: 'Weather app',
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
const memory: ExtensionInfo = { id: 'memory', name: 'Memory', description: 'Remembers.', enabled: true, settings: [], values: {} }
const workFolder: WorkFolder = { defaultPath: '/w', canSandbox: true }

function general(statusLines: StatusLineInfo[] | undefined, open?: (page: string, anchor?: string) => void) {
  localStorage.setItem('kothar.panelTab', 'general')
  const panel = (
    <ContextPanel
      chatId="s1"
      items={[]}
      chats={[space]}
      workFolder={workFolder}
      readOnly={false}
      connected
      send={() => {}}
      extensions={[memory]}
      extensionUi={{ chatId: 's1', panels: [], commands: [], ...(statusLines && { statusLines }) }}
    />
  )
  render(open ? <SettingsLinkContext.Provider value={open}>{panel}</SettingsLinkContext.Provider> : panel)
}

// Extensions' lines sit in the Context heading's ⋯ More menu, opened as a keyboard user would.
const openMore = () => {
  const more = container.querySelector<HTMLButtonElement>('[data-panel-heading] button[aria-label="More"]')
  if (more && more.getAttribute('aria-expanded') !== 'true') act(() => void more.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
}
const lines = () => {
  openMore()
  return document.querySelector('[aria-label="What extensions do here"]')
}

test('the General tab shows each extension’s line after its name', () => {
  const opened: string[] = []
  general([{ extension: 'memory', text: 'Rolling summary · 32 older messages summarized' }], (page) => opened.push(page))
  expect(lines()?.textContent).toBe('MemoryRolling summary · 32 older messages summarized')
  const item = lines()!.querySelector<HTMLElement>('[role="menuitem"]')!
  expect(item.getAttribute('aria-label')).toBe('Memory: Rolling summary · 32 older messages summarized. Open Memory in Settings')
  act(() => item.click())
  expect(opened).toEqual(['extension:memory'])
})

test('the line’s name is plain text where Settings can’t open, and an unknown extension is named by its id', () => {
  general([{ extension: 'other', text: 'On', tone: 'success' }])
  expect(lines()?.querySelector('[role="menuitem"]')!.hasAttribute('data-disabled')).toBe(true)
  expect(lines()?.textContent).toBe('otherOn')
  expect(lines()?.querySelector('.text-green')?.textContent).toBe('On')
})

test('without extensions’ lines or actions, the Context heading’s More menu still holds Show token counts', () => {
  general(undefined)
  expect(container.querySelector('button[aria-label="More"]')).not.toBeNull()
  expect(lines()).toBeNull()
})

test('a read_skill row is labelled with the skill’s name', () => {
  expect(toolLabel('mcp__kothar__read_skill', { name: 'release-notes' })).toEqual({ label: 'Read skill release-notes' })
  expect(toolLabel('mcp__kothar__read_skill', {})).toEqual({ label: 'Read skill' })
})

const home: ExtensionInfo = {
  id: 'home',
  name: 'Home',
  description: 'The main chat.',
  enabled: true,
  alwaysOn: true,
  settings: [],
  values: {},
  prompts: [{ id: 'role', label: 'Home’s role', where: 'instructions', default: 'Assist.', text: 'Assist.' }],
}
const engine: EngineInfo = { id: 'claude-code', name: 'Claude Code', enabled: true, installed: true, signedIn: true, models: [] }
const workers: WorkersSettings = {
  start: true,
  ownCheckouts: true,
  limit: 4,
  instructions: { id: 'instructions', label: 'When to start workers', where: 'instructions', default: 'Delegate.', text: 'Delegate.' },
}

function Settings({ start, send }: { start: SettingsPage; send: (m: ClientMessage) => void }) {
  const [page, setPage] = useState<SettingsPage>(start)
  return (
    <SettingsDialog
      open
      page={page}
      openPage={setPage}
      close={() => {}}
      chats={[]}
      engines={[engine]}
      accounts={[]}
      contextDefaults={{ agents: true, folders: true, files: true }}
      extensions={[home]}
      modelLists={{ chat: [], workers: [] }}
      workers={workers}
      workFolder={workFolder}
      chooseWorkFolder={() => {}}
      openGetStarted={() => {}}
      connected
      send={send}
    />
  )
}
const dialog = () => document.querySelector('[role="dialog"]') as HTMLElement
const tabs = () => [...dialog().querySelectorAll('[role="tab"]')].map((t) => t.textContent)
const heading = () => dialog().querySelector('h2:not(.sr-only)')?.textContent

test('Home has no Settings page; its role prompt is in Agents › Prompts, where its old links go', async () => {
  const sent: ClientMessage[] = []
  render(<Settings start="extension:home#prompt-home-role" send={(m) => sent.push(m)} />)
  expect(tabs()).not.toContain('Home')
  expect(heading()).toBe('Agents')
  await act(async () => await new Promise((done) => setTimeout(done, 60)))
  const prompt = document.getElementById('prompt-home-role')
  expect(prompt).not.toBeNull()
  expect(prompt?.closest('details')?.open).toBe(true)
})

test('searching for Home’s prompt finds it in Agents', () => {
  const index = settingsIndex({ engines: [engine], extensions: [home], corePrompts: [], communityExtensions: false, workFolder, setUp: true })
  const found = searchSettings(index, 'home role')
  expect(found.map((e) => [e.page, e.anchor])).toEqual([['agents', 'prompt-home-role']])
})
