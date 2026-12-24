// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, EngineAccounts, EngineInfo, ExtensionInfo, MarketEntry, PromptInfo, WorkFolder } from '@kothar/core/shared'
import { ENGINE_STATUS, readiness } from './engine-state.tsx'
import { MarketplaceDialog } from './marketplace.tsx'
import { SettingsDialog, type SettingsPage } from './settings.tsx'
import { SetupScreen } from './setup-screen.tsx'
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
  { engine: 'claude-code', active: 'default', apiKeys: true, accounts: [{ id: 'default', kind: 'login', signedIn: true }] },
  { engine: 'opencode', active: 'default', apiKeys: true, accounts: [{ id: 'default', kind: 'login', signedIn: false }] },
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
  // From the Marketplace, as Notes is: Extensions lists only what's installed from it.
  community: { version: '1.0.0', author: 'Kothar', uses: [], source: 'marketplace' },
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
          extensions={[notes]}
          modelLists={{ chat: [], workers: [] }}
          corePrompts={[combine]}
          workFolder={workFolder}
          chooseWorkFolder={() => {}}
          openSetup={() => {}}
          communityExtensions
          connected
        />,
      ),
    ),
  )
  return sent
}

/** The setup screen on Pick your AI, as Settings → Engines' Setup opens it. */
function setupScreen(sent: ClientMessage[] = []) {
  act(() =>
    root.render(
      wrap(
        <SetupScreen open start="ai" close={() => {}} engines={ENGINES} accounts={ACCOUNTS} chats={[]} connected send={(m) => sent.push(m)} openSettings={() => {}} />,
      ),
    ),
  )
  return sent
}

const dialog = () => document.querySelector('[role="dialog"]')!
const buttonIn = (within: Element, label: string) =>
  [...within.querySelectorAll('button')].find((b) => b.textContent === label || b.getAttribute('aria-label') === label)
const engineRow = (id: string) => document.getElementById(`setting-engine-${id}`)!
const engineCard = (name: string) => document.querySelector(`li[aria-label="${name}"]`)!

test('an engine is ready, installed but off, not installed or not signed in, by its active account', () => {
  const states = ENGINES.map((e) => readiness(e, ACCOUNTS.find((a) => a.engine === e.id)))
  expect(states).toEqual(['ready', 'off', 'missing', 'signedOut'])
  expect(ENGINE_STATUS.off).toEqual({ text: 'Installed · off', tone: 'text-muted' })
  expect(ENGINE_STATUS.ready.tone).toBe('text-green')
})

test('Settings → Engines and the setup screen show each engine in the same words', () => {
  const words = { 'claude-code': 'Ready', pi: 'Installed · off', codex: 'Not installed', opencode: 'Not signed in' } as const
  settings('engines')
  for (const [id, text] of Object.entries(words)) expect(engineRow(id).textContent).toContain(text)
  act(() => root.render(<></>))
  setupScreen()
  for (const e of ENGINES) expect(engineCard(e.name!).textContent).toContain(words[e.id as keyof typeof words])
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

test('the old Community extensions page lands on Extensions, which has no tabs, and search finds it by either name', async () => {
  settings('community-extensions')
  await act(async () => await new Promise((done) => setTimeout(done, 60)))
  expect([...dialog().querySelectorAll('h2')].map((h) => h.textContent)).toContain('Extensions')
  const selected = [...dialog().querySelectorAll('[role="tab"][aria-selected="true"]')].map((t) => t.textContent)
  expect(selected).toEqual(['Extensions'])
  expect(document.getElementById('section-community-hub')).not.toBeNull()
  const index = settingsIndex({ engines: [], extensions: [] })
  const title = (id: string) => id
  for (const query of ['community extensions', 'community hub']) {
    expect(searchSettings(index, query, title).map((r) => r.label)).toContain('Community extensions')
  }
  // The parts of Kothar have pages of their own: there's no Built-in extensions list to find.
  expect(searchSettings(index, 'core extensions', title).map((r) => r.label)).not.toContain('Built-in extensions')
})

test("a core prompt's description shows once, under its own prompt", () => {
  localStorage.setItem('kothar.settings.advanced.agents', 'true')
  settings('agents')
  const all = dialog().textContent!.split(combine.description!).length - 1
  expect(all).toBe(1)
  expect(document.getElementById('prompt-kothar-combine')!.textContent).toContain(combine.description)
})

test("an installed extension's row shows one short line, with no tooltip, and its page the whole description", () => {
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
