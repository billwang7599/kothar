// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, EngineAccounts, EngineInfo, ExtensionInfo, MarketEntry, PromptInfo, WorkFolder } from '@kothar/core/shared'
import { ENGINE_STATUS, readiness } from './engine-state.tsx'
import { GetStartedDialog } from './get-started.tsx'
import { MarketplaceDialog } from './marketplace.tsx'
import { SettingsDialog, type SettingsPage } from './settings.tsx'
import { searchSettings, settingsIndex } from './settings/search.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement

beforeEach(() => {
  localStorage.clear()
  Element.prototype.scrollIntoView = vi.fn()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
})

const engine = (id: string, name: string, over: Partial<EngineInfo> = {}): EngineInfo => ({
  id,
  name,
  enabled: true,
  installed: true,
  signedIn: true,
  ...over,
})

const ENGINES: EngineInfo[] = [
  engine('claude-code', 'Claude Code', { detail: '2.1.319' }),
  engine('pi', 'pi', { enabled: false }),
  engine('codex', 'Codex', { installed: false, signedIn: false, install: 'npm install -g @openai/codex' }),
  engine('opencode', 'OpenCode'),
]
const ACCOUNTS: EngineAccounts[] = [
  { engine: 'claude-code', active: 'default', apiKeys: true, accounts: [{ id: 'default', name: 'Default', kind: 'login', signedIn: true }] },
  { engine: 'opencode', active: 'default', apiKeys: true, accounts: [{ id: 'default', name: 'Default', kind: 'login', signedIn: false }] },
]
const workFolder: WorkFolder = { defaultPath: '/garage/work', path: '/garage/work', canSandbox: true, terminals: [] }
const combine: PromptInfo = {
  id: 'combine',
  label: 'What you can use',
  description: 'The intro to the list of extensions a chat can use.',
  where: 'instructions',
  default: 'Combine.',
  text: 'Combine.',
}
const notes: ExtensionInfo = {
  id: 'notes',
  name: 'Notes',
  description: 'Your notes, in a popup. Agents read and write them with tools, and [[links]] join them.',
  enabled: true,
  settings: [],
  values: {},
}

const wrap = (node: React.ReactNode) => (
  <LazyMotion features={domAnimation} strict>
    <MotionConfig transition={{ duration: 0 }}>
      <Tooltip.Provider>{node}</Tooltip.Provider>
    </MotionConfig>
  </LazyMotion>
)

function settings(page: SettingsPage, sent: ClientMessage[] = []) {
  act(() =>
    root.render(
      wrap(
        <SettingsDialog
          open
          page={page}
          openPage={() => {}}
          close={() => {}}
          send={(m) => sent.push(m)}
          engines={ENGINES}
          accounts={ACCOUNTS}
          contextDefaults={{ agents: true, folders: true, files: true }}
          extensions={[notes]}
          modelLists={{ chat: [], workers: [] }}
          corePrompts={[combine]}
          workFolder={workFolder}
          chooseWorkFolder={() => {}}
          openGetStarted={() => {}}
          connected
        />,
      ),
    ),
  )
  return sent
}

function getStarted(sent: ClientMessage[] = []) {
  act(() =>
    root.render(
      wrap(
        <GetStartedDialog
          open
          close={() => {}}
          engines={ENGINES}
          accounts={ACCOUNTS}
          chats={[]}
          connected
          send={(m) => sent.push(m)}
          openSettings={() => {}}
          newSpace={() => {}}
          openMarketplace={() => {}}
          extensions={[]}
          marketplace
        />,
      ),
    ),
  )
  return sent
}

const dialog = () => document.querySelector('[role="dialog"]')!
const buttonIn = (within: Element, label: string) =>
  [...within.querySelectorAll('button')].find((b) => b.textContent === label || b.getAttribute('aria-label') === label)
const engineRow = (id: string) => document.getElementById(`setting-engine-${id}`)!
const getStartedLine = (name: string) => document.querySelector(`li[aria-label="${name}"]`)!
const unfoldEngines = () =>
  act(() => document.querySelector<HTMLElement>('li[aria-label^="Set up an engine"] button[aria-expanded="false"]')!.click())

test('an engine is ready, installed but off, not installed or not signed in, by its active account', () => {
  const states = ENGINES.map((e) => readiness(e, ACCOUNTS.find((a) => a.engine === e.id)))
  expect(states).toEqual(['ready', 'off', 'missing', 'signedOut'])
  expect(ENGINE_STATUS.off).toEqual({ text: 'Installed · off', tone: 'text-muted' })
  expect(ENGINE_STATUS.ready.tone).toBe('text-green')
})

test('Settings → Engines and Get started show each engine in the same words', () => {
  const words = { 'claude-code': 'Ready', pi: 'Installed · off', codex: 'Not installed', opencode: 'Not signed in' } as const
  settings('engines')
  for (const [id, text] of Object.entries(words)) expect(engineRow(id).textContent).toContain(text)
  act(() => root.render(<></>))
  getStarted()
  unfoldEngines()
  for (const e of ENGINES) expect(getStartedLine(e.name!).textContent).toContain(words[e.id as keyof typeof words])
})

test('Settings names each engine, with its id muted, and green Ready only for an engine that is on', () => {
  settings('engines')
  const row = engineRow('claude-code')
  expect(row.textContent).toContain('Claude Code')
  expect(row.querySelector('.font-mono')!.textContent).toBe('claude-code')
  expect(row.querySelector('.text-green')!.textContent).toBe('Ready · 2.1.319')
  expect(engineRow('pi').querySelector('.text-green')).toBeNull()
  expect(engineRow('pi').querySelector('.font-mono')).toBeNull()
  expect(document.querySelector('[role="switch"][aria-label="Claude Code on"]')).toBeTruthy()
  expect(document.querySelector('section[aria-label="Claude Code accounts"] h3')!.textContent).toBe('Claude Code')
  expect(document.getElementById('accounts-claude-code')).toBeTruthy()
})

test('a missing engine shows its install command and Check again, which detects engines again', () => {
  const sent = settings('engines')
  const row = engineRow('codex')
  expect(row.querySelector('code')!.textContent).toBe('npm install -g @openai/codex')
  act(() => buttonIn(row, 'Check again')!.click())
  expect(sent).toEqual([{ type: 'engines.detect' }])
  expect(buttonIn(row, 'Checking…')!.disabled).toBe(true)
  expect(buttonIn(engineRow('pi'), 'Check again')).toBeUndefined()
})

test('Get started says what each step is for inline, where to reopen it, and no ACP jargon', () => {
  getStarted()
  unfoldEngines()
  const text = dialog().textContent!
  expect(text).toContain('Install and sign in to one coding agent.')
  expect(text).toContain('A project folder with its own agent, context and history.')
  expect(text).toContain('Reopen from Settings → Engines.')
  expect(text).toContain('Built-in extensions')
  expect(buttonIn(dialog(), 'Add another agent…')).toBeTruthy()
  expect(text).not.toContain('ACP')
  expect(text).not.toContain('Core extensions')
})

test('the old Community extensions page lands on Extensions’ Community tab, and search finds it by either name', async () => {
  settings('community-extensions')
  await act(async () => await new Promise((done) => setTimeout(done, 60)))
  expect([...dialog().querySelectorAll('h2')].map((h) => h.textContent)).toContain('Extensions')
  const selected = [...dialog().querySelectorAll('[role="tab"][aria-selected="true"]')].map((t) => t.textContent)
  expect(selected).toEqual(['Extensions', 'Community'])
  expect(document.getElementById('section-community-hub')!.closest('[role="tabpanel"]')!.hasAttribute('hidden')).toBe(false)
  const index = settingsIndex({ engines: [], extensions: [] })
  const title = (id: string) => id
  for (const query of ['community extensions', 'community hub']) {
    expect(searchSettings(index, query, title).map((r) => r.label)).toContain('Community extensions')
  }
  expect(searchSettings(index, 'core extensions', title).map((r) => r.label)).toContain('Built-in extensions')
})

test("a core prompt's description shows once, under its own prompt", () => {
  localStorage.setItem('kothar.settings.advanced.agents', 'true')
  settings('agents')
  const all = dialog().textContent!.split(combine.description!).length - 1
  expect(all).toBe(1)
  expect(document.getElementById('prompt-kothar-combine')!.textContent).toContain(combine.description)
})

test("a built-in extension's row shows one short line, with no tooltip, and its page the whole description", () => {
  settings('extensions')
  const row = document.getElementById('setting-extension-notes')!
  expect(row.querySelector('[data-row-summary]')!.textContent).toBe('Your notes, in a popup')
  expect(row.textContent).not.toContain('Agents read and write them')
  expect(row.querySelector('[data-hint]')).toBeNull()
  settings('extension:notes')
  expect(document.body.textContent).toContain('Your notes, in a popup. Agents read and write them')
})

test('release notes render as Markdown, with links that open in the browser', () => {
  const entry: MarketEntry = {
    kind: 'extension',
    id: 'hello',
    name: 'Hello',
    author: 'Kothar',
    description: 'An example extension.',
    repo: 'kothar/hello',
    latest: {
      version: '1.1.0',
      tag: 'v1.1.0',
      notes: '**Full Changelog**: https://github.com/kothar/hello/compare/v1.0.0...v1.1.0',
      uses: [],
    },
  } as MarketEntry
  act(() =>
    root.render(
      wrap(<MarketplaceDialog open close={() => {}} market={{ catalog: { entries: [entry] }, marketFailures: {} }} connected send={() => {}} />),
    ),
  )
  const section = [...document.querySelectorAll('article section')].find((s) => s.textContent!.startsWith('Release notes'))!
  expect(section.textContent).not.toContain('**')
  expect(section.querySelector('strong')!.textContent).toBe('Full Changelog')
  const link = section.querySelector('a')!
  expect(link.getAttribute('href')).toBe('https://github.com/kothar/hello/compare/v1.0.0...v1.1.0')
  expect(link.getAttribute('target')).toBe('_blank')
  expect(link.getAttribute('rel')).toBe('noreferrer')
})
