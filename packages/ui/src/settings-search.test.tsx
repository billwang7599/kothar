// @vitest-environment jsdom
// Settings search, the More parts of each page, and links to the pages that became sections of others.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, EngineInfo, ExtensionInfo, PromptInfo, WorkersSettings, WorkFolder } from '@kothar/core/shared'
import { MOVED_PAGES, pageOf, SettingsDialog, type SettingsPage } from './settings.tsx'
import { setNotificationPref } from './notifications.ts'
import { showPaths } from './paths.ts'
import { searchSettings, settingPath, settingsIndex } from './settings/search-index.ts'
import { revealSetting } from './settings/search.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
let scrolled: string[]

beforeEach(() => {
  localStorage.clear()
  scrolled = []
  Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
    scrolled.push(this.id)
  })
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const workFolder: WorkFolder = { defaultPath: '/garage/work', path: '/garage/work', canSandbox: true, terminals: [{ id: 'terminal', name: 'Terminal' }] }
const engine: EngineInfo = { id: 'claude-code', name: 'Claude Code', enabled: true, installed: true, signedIn: true, models: [{ id: 'opus', label: 'Opus' }] }
const workers: WorkersSettings = {
  start: true,
  ownCheckouts: true, pickModels: false,
  limit: 4,
  instructions: { id: 'instructions', label: 'When to start subagents', where: 'instructions', default: 'Delegate.', text: 'Delegate.' },
}
const combine: PromptInfo = { id: 'combine', label: 'What you can use', where: 'instructions', default: 'Combine.', text: 'Combine.' }
const browser: ExtensionInfo = {
  id: 'browser',
  name: 'Browser',
  description: 'Browse the web.',
  enabled: true,
  settings: [{ key: 'headless', label: 'Hide the browser window', description: 'Runs without a window.', type: 'boolean', default: true }],
  values: { headless: true },
  prompts: [{ id: 'when', label: 'When to browse', where: 'instructions', default: 'Browse.', text: 'Browse.' }],
}
const props = {
  engines: [engine],
  accounts: [{ engine: 'claude-code', accounts: [], active: 'default', apiKeys: true }],
  extensions: [browser],
  modelLists: { chat: [{ engine: 'claude-code', model: 'opus' }], workers: [] },
  workers,
  corePrompts: [combine],
  engineTools: { enabled: true, engines: [] },
  workFolder,
  chooseWorkFolder: () => {},
  openSetup: () => {},
  openMarketplace: () => {},
  connected: true,
}

// Waits until a check passes rather than for a fixed time, since a busy test computer can take longer than one.
const settled = (check: () => void) => act(() => vi.waitFor(check))

function render(page: SettingsPage, openPage: (page: SettingsPage) => void = () => {}, sent: ClientMessage[] = [], extensions = props.extensions) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <SettingsDialog open page={page} openPage={openPage} close={() => {}} send={(m) => sent.push(m)} {...props} extensions={extensions} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const dialog = () => document.querySelector('[role="dialog"]') as HTMLElement
const tabs = () => [...dialog().querySelectorAll('[role="tab"]')].map((t) => t.textContent)
const activeTab = () => dialog().querySelector('[role="tab"][data-state="active"]')?.textContent
const advanced = () => dialog().querySelector<HTMLDetailsElement>('details[data-advanced]')
const typeSearch = (text: string) => {
  const input = dialog().querySelector<HTMLInputElement>('input[aria-label="Search settings"]')!
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setter.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  return input
}

test('Settings lists its everyday pages, Browser among them, then Marketplace first under Installed', () => {
  render('general')
  expect(tabs()).toEqual(['General', 'Appearance', 'Paired devices', 'Engines', 'Usage', 'Agents', 'Permissions', 'Browser', 'Marketplace'])
})

test('search finds a setting by its name, its explanation or its section, the best match first', () => {
  const index = settingsIndex(props)
  const labels = (q: string) => searchSettings(index, q).map((e) => e.label)
  expect(labels('largest')[0]).toBe('Largest attachment')
  expect(labels('ssh')[0]).toBe('Allowed SSH hosts')
  // Words from its explanation find it too, and every word must match.
  expect(labels('upload limit')).toContain('Largest attachment')
  expect(labels('worktree branch')).toEqual(['Where agents edit', 'Own worktree per subagent'])
  expect(labels('Claude')).toEqual(expect.arrayContaining(['Claude Code', 'Claude Code accounts']))
  expect(labels('headless window')).toEqual(['Hide the browser window'])
  // Paired devices, by the name it had and what people call it.
  for (const words of ['phone access', 'remote access', 'phone', 'tablet', 'mobile', 'paired']) expect(labels(words)[0], words).toBe('Paired devices')
  expect(labels('no such setting')).toEqual([])
  expect(labels('   ')).toEqual([])
})

test('everyday words find the setting behind them first, never a prompt', () => {
  const part = (id: string, name: string): ExtensionInfo => ({ id, name, description: '', enabled: true, alwaysOn: true, settings: [{ key: 'k', label: `${name} option`, type: 'boolean', default: true }], values: {} })
  const index = settingsIndex({ ...props, extensions: [browser, part('mcp', 'MCP servers'), part('reconnect', 'Reconnect')] })
  const first: Record<string, string[]> = {
    'New spaces start on': ['stop asking', 'too many questions', 'safe', 'privacy', 'internet'],
    'About you and your rules': ['custom instructions', 'personality'],
    Models: ['change model'],
    Accounts: ['chatgpt', 'log out', 'password'],
    Usage: ['billing', 'spending'],
    'MCP servers': ['integrations', 'google drive'],
    Browser: ['website'],
    Marketplace: ['uninstall'],
    Reconnect: ['wifi', 'offline'],
    'Work folder': ['where are my files'],
    'Let commands use .env files without asking': ['secrets'],
    'Show notifications': ['quiet'],
  }
  for (const [label, queries] of Object.entries(first)) for (const query of queries) expect(searchSettings(index, query)[0]?.label, query).toBe(label)
})

test('prompts and tool descriptions come after every setting, and "reset" no longer lists them all', () => {
  const tool: PromptInfo = { id: 'tool:update_plan_step', label: 'Tool description: update_plan_step', where: 'tool', tool: 'update_plan_step', default: 'a', text: 'a' }
  const index = settingsIndex({ ...props, corePrompts: [combine, { ...combine, id: 'update', label: 'Update the agent' }], extensions: [{ ...browser, prompts: [tool] }] })
  const found = searchSettings(index, 'update')
  expect(found.map((e) => e.label)).toEqual(expect.arrayContaining(['Marketplace', 'Update the agent', tool.label]))
  expect(found.findIndex((e) => e.prompt)).toBeGreaterThan(found.findLastIndex((e) => !e.prompt))
  expect(searchSettings(index, 'reset').some((e) => e.prompt)).toBe(false)
})

test('every setting search finds is on its page, those marked advanced inside its More', async () => {
  const index = settingsIndex(props)
  const pages = [...new Set(index.map((e) => e.page))]
  for (const page of pages) {
    render(page as SettingsPage)
    for (const entry of index.filter((e) => e.page === page)) {
      const target = document.getElementById(entry.anchor)
      expect(target, `${entry.label} (#${entry.anchor}) on ${page}`).not.toBeNull()
      expect(!!target!.closest('details[data-advanced]'), `${entry.label} under More`).toBe(!!entry.advanced)
    }
  }
})

test('a permission hidden by another one is found at the one that hides it', () => {
  const anchors = (workFolder: object, query: string) => searchSettings(settingsIndex({ ...props, workFolder }), query).map((e) => e.anchor)
  const at = (name: string) => `setting-permission-${name}`
  expect(anchors({}, 'use .env files')[0]).toBe(at('autoEnvCommands'))
  expect(anchors({ autoRunCommands: false }, 'use .env files')[0]).toBe(at('autoRunCommands'))
  expect(anchors({ allowAll: true }, 'use .env files')[0]).toBe(at('allowAll'))
  expect(anchors({ allowAll: true }, 'allowed ssh hosts')[0]).toBe(at('allowAll'))
})

test('each prompt is a closed row that says if it was edited, tool descriptions behind one; a link opens the rows to it', async () => {
  const tool = (name: string, edited = false): PromptInfo => ({ id: `tool:${name}`, label: `Tool description: ${name}`, where: 'tool', tool: name, default: 'a', text: edited ? 'b' : 'a', ...(edited && { edited }) })
  const extensions = [{ ...browser, prompts: [...browser.prompts!, tool('browser_open'), tool('browser_find', true)] }]
  render('browser', undefined, [], extensions)
  const folds = () => [...dialog().querySelectorAll<HTMLDetailsElement>('details[data-advanced="extension:browser"] details')]
  expect(folds().every((fold) => !fold.open)).toBe(true)
  const prompts = [...dialog().querySelectorAll('section')].findLast((s) => s.querySelector('h3')?.textContent === 'Prompts')!
  const lines = [...prompts.querySelectorAll('summary')].map((line) => line.textContent)
  expect(lines).toEqual(['When to browse', 'Tool descriptions (2)Edited', 'browser_open', 'browser_findEdited'])
  revealSetting('prompt-browser-tool-browser-find')
  await settled(() => expect(scrolled).toContain('prompt-browser-tool-browser-find'))
  expect(folds().filter((fold) => fold.open).map((fold) => fold.querySelector('summary')!.textContent)).toEqual(['Tool descriptions (2)Edited', 'browser_findEdited'])
  // Only an open fold's › turns: More's being open doesn't turn those inside it.
  expect(dialog().querySelector('[data-prompt-fold="when"] summary')!.hasAttribute('data-open')).toBe(false)
  expect(dialog().querySelector('[data-prompt-fold="when"]')!.closest('.group')).toBeNull()
})

test('picking a result opens its page and its More, shows it, and More doesn’t remember that', async () => {
  const openPage = vi.fn()
  render('general', openPage)
  typeSearch('attachment')
  const result = [...dialog().querySelectorAll('ul[aria-label="Matching settings"] button')][0]!
  expect(result.textContent).toContain('Largest attachment')
  expect(result.textContent).toContain('General › More')
  expect(advanced()!.open).toBe(false)
  act(() => (result as HTMLButtonElement).click())
  expect(openPage).toHaveBeenCalledWith('general')
  await settled(() => expect(scrolled.at(-1)).toBe('setting-largest-attachment'))
  expect(advanced()!.open).toBe(true)
  expect(localStorage.getItem('kothar.settings.advanced.general')).toBeNull()
})

test('a result\u2019s path names each place once: no "More › More" or "Memory › Memory"', () => {
  render('general')
  typeSearch('debug mode')
  const result = [...dialog().querySelectorAll('ul[aria-label="Matching settings"] button')][0]!
  expect(result.textContent).toContain('Debug mode')
  expect(result.textContent).toContain('General › More')
  expect(result.textContent).not.toContain('More › More')
  const title = (page: string) => (page === 'memory' ? 'Memory' : page)
  expect(settingPath({ page: 'memory', anchor: 'a', section: 'Memory', label: 'Messages in full' }, title)).toBe('Memory')
  expect(settingPath({ page: 'memory', anchor: 'a', section: 'Summaries', label: 'Model', advanced: true }, title)).toBe('Memory › Summaries › More')
})

test('a part with a page of its own is one result, never two identical "Browser" rows', () => {
  render('general')
  for (const query of ['browser', 'open with']) {
    typeSearch(query)
    const rows = [...dialog().querySelectorAll('ul[aria-label="Matching settings"] button')].map((b) => b.textContent)
    expect(new Set(rows).size).toBe(rows.length)
  }
  typeSearch('browser')
  const rows = [...dialog().querySelectorAll('ul[aria-label="Matching settings"] button')].map((b) => b.textContent)
  expect(rows.filter((r) => r === 'BrowserBrowser')).toHaveLength(1)
  expect(rows.join(' ')).not.toContain('Browser › Browser')
})

test('searching "icons" lands on Appearance’s Icons section, the real section on the page', async () => {
  const openPage = vi.fn()
  render('appearance', openPage)
  expect(searchSettings(settingsIndex(props), 'hide icons')[0]?.label).toBe('Icons')
  typeSearch('icons')
  const result = [...dialog().querySelectorAll('ul[aria-label="Matching settings"] button')][0]!
  expect(result.textContent).toContain('Icons')
  expect(result.textContent).toContain('Appearance')
  act(() => (result as HTMLButtonElement).click())
  expect(openPage).toHaveBeenCalledWith('appearance')
  await settled(() => expect(scrolled.at(-1)).toBe('section-icons'))
  expect(dialog().querySelector('#section-icons')).not.toBeNull()
})

test('Enter goes to the first match, and Esc clears the search before it closes Settings', async () => {
  const openPage = vi.fn()
  render('general', openPage)
  const input = typeSearch('when to start')
  act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(openPage).toHaveBeenCalledWith('agents')
  act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(input.value).toBe('')
  expect(dialog()).not.toBeNull()
  expect(tabs()).toContain('General')
  typeSearch('zzz nothing')
  expect(dialog().textContent).toContain('Nothing found. Try another word.')
})

test('Appearance keeps the theme, text and chat width in view; the rest waits under More', () => {
  render('appearance')
  const inView = [...dialog().querySelectorAll('#section-display [data-row-name]')].map((row) => row.firstChild!.textContent)
  expect(inView).toEqual(['Text size', 'Font', 'Chat width'])
  for (const id of ['setting-steps', 'setting-reports', 'setting-tokens-shown', 'setting-font-weight', 'section-file-paths', 'section-icons'])
    expect(document.getElementById(id)!.closest('details'), id).toBe(advanced())
})

test('Show full file paths keeps two places that differ until it’s clicked, then sets both', () => {
  act(() => showPaths('header', true))
  render('appearance')
  const row = document.getElementById('section-file-paths')!
  const paths = () => JSON.parse(localStorage.getItem('kothar.showPaths')!)
  expect(row.textContent).toContain('Now only at the top of a space.')
  expect(paths()).toEqual({ header: true, context: false })
  act(() => row.querySelector<HTMLElement>('[role="switch"]')!.click())
  expect(paths()).toEqual({ header: true, context: true })
  act(() => row.querySelector<HTMLElement>('[role="switch"]')!.click())
  expect(paths()).toEqual({ header: false, context: false })
})

test('General starts with notifications, whose kinds show and are found only while they’re on', () => {
  render('general')
  expect(dialog().querySelector('[role="tabpanel"][data-state="active"] section')!.id).toBe('section-notifications')
  expect(document.getElementById('setting-notify-finished')).not.toBeNull()
  act(() => setNotificationPref('enabled', false))
  expect(document.getElementById('setting-notify-finished')).toBeNull()
  // Searching for one leads to the switch that brings it back.
  expect(searchSettings(settingsIndex(props), 'finished')[0]!.anchor).toBe('setting-notifications')
  act(() => setNotificationPref('enabled', true))
})

test('a part of Agents that needs the user stays in view; otherwise it waits under More', () => {
  const part = (more: Partial<ExtensionInfo>): ExtensionInfo => ({ id: 'reconnect', name: 'Reconnect', description: '', enabled: true, alwaysOn: true, settings: [{ key: 'k', label: 'Longest wait', type: 'number', default: 1 }], values: { k: 1 }, ...more })
  for (const [more, folded] of [[{}, true], [{ needs: 'Something' }, false], [{ loadError: 'Broken' }, false]] as const) {
    render('agents', undefined, undefined, [part(more)])
    expect(!!document.getElementById('setting-part-reconnect')!.closest('details')).toBe(folded)
    expect(!!searchSettings(settingsIndex({ ...props, extensions: [part(more)] }), 'longest wait')[0]!.advanced).toBe(folded)
  }
})

test('More is closed at first and remembers being opened, per page', () => {
  render('general')
  expect(advanced()!.open).toBe(false)
  act(() => {
    advanced()!.open = true
    advanced()!.dispatchEvent(new Event('toggle'))
  })
  expect(localStorage.getItem('kothar.settings.advanced.general')).toBe('true')
  render('agents')
  expect(advanced()!.open).toBe(false)
  act(() => root.render(<></>))
  render('general')
  expect(advanced()!.open).toBe(true)
})

test('a link to a page that moved lands on its section, opening More if it’s in there', async () => {
  expect(Object.keys(MOVED_PAGES).sort()).toEqual(['accounts', 'community-extensions', 'context', 'extensions', 'models', 'prompts', 'work', 'workers'])
  const titles: Record<string, string> = { general: 'General', engines: 'Engines', agents: 'Agents', appearance: 'Appearance', marketplace: 'Marketplace' }
  for (const [old, to] of Object.entries(MOVED_PAGES)) {
    scrolled = []
    act(() => root.render(<></>))
    render(old as SettingsPage)
    expect(activeTab(), old).toBe(titles[to.page])
    if ('anchor' in to) {
      await settled(() => expect(scrolled, old).toContain(to.anchor))
      expect(document.getElementById(to.anchor)!.closest('details')?.open ?? true, old).toBe(true)
    }
  }
  // The pages that stayed are left as they are.
  expect(pageOf('engines')).toEqual({ page: 'engines' })
  expect(pageOf('extension:git')).toEqual({ page: 'extension:git' })
  // Browser's old extension page, and its old row on Extensions, open its page of its own.
  expect(pageOf('extension:browser')).toEqual({ page: 'browser' })
  expect(pageOf('extension:browser#setting-extension-browser-headless')).toEqual({ page: 'browser', anchor: 'setting-extension-browser-headless' })
  expect(pageOf('extensions#setting-extension-browser')).toEqual({ page: 'browser', anchor: 'section-browser' })
})

test('a link with an anchor (the Inspector’s Edit) shows that, not the moved page’s section', async () => {
  // kothar:settings/prompts#prompt-kothar-combine, as main.tsx passes it on.
  expect(pageOf('prompts#prompt-kothar-combine')).toEqual({ page: 'agents', anchor: 'prompt-kothar-combine' })
  render('prompts#prompt-kothar-combine')
  await settled(() => expect(scrolled).toEqual(['prompt-kothar-combine']))
  expect(activeTab()).toBe('Agents')
  expect(advanced()!.open).toBe(true)
  // The workers' prompt (the core links it as workers#prompt-workers-instructions), and an extension's prompt, under
  // its page's More.
  for (const [link, anchor] of [
    ['workers#prompt-workers-instructions', 'prompt-workers-instructions'],
    ['extension:browser#prompt-browser-when', 'prompt-browser-when'],
    ['engines#add-acp-agent', 'add-acp-agent'],
    ['accounts#accounts-claude-code', 'accounts-claude-code'],
  ] as const) {
    scrolled = []
    act(() => root.render(<></>))
    render(link)
    await settled(() => expect(scrolled, link).toEqual([anchor]))
  }
})
