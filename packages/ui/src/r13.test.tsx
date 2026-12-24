// @vitest-environment jsdom
import { act, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, EngineInfo, ExtensionInfo, WorkersSettings, WorkFolder } from '@kothar/core/shared'
import { SettingsDialog, type SettingsPage } from './settings.tsx'
import { searchSettings, settingsIndex } from './settings/search-index.ts'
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

const workFolder: WorkFolder = { defaultPath: '/w', canSandbox: true }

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
  ownsChat: true,
  settings: [],
  values: {},
  prompts: [{ id: 'role', label: 'Home’s role', where: 'instructions', default: 'Assist.', text: 'Assist.' }],
}
const engine: EngineInfo = { id: 'claude-code', name: 'Claude Code', enabled: true, installed: true, signedIn: true, models: [] }
const workers: WorkersSettings = {
  start: true,
  ownCheckouts: true, pickModels: false,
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
      extensions={[home]}
      modelLists={{ chat: [], workers: [] }}
      workers={workers}
      workFolder={workFolder}
      chooseWorkFolder={() => {}}
      openSetup={() => {}}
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
