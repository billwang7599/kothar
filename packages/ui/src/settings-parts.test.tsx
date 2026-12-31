// @vitest-environment jsdom
// The parts of Kothar in Settings: Memory, Skills, MCP servers and Browser on pages of their own, the rest as sections
// of Agents, and none on Extensions, which lists only what's installed from the Marketplace.
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, ExtensionInfo, WorkFolder } from '@kothar/core/shared'
import { pageOf, SettingsDialog, type SettingsPage } from './settings.tsx'
import { placeOf } from './settings/search.ts'
import { searchSettings, settingPath, settingsIndex } from './settings/search-index.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
let scrolled: string[]
let raw: ClientMessage[]

beforeEach(() => {
  localStorage.clear()
  scrolled = []
  raw = []
  Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
    scrolled.push(this.id)
  })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

const workFolder: WorkFolder = { defaultPath: '/garage/work', path: '/garage/work', canSandbox: true }
const part = (id: string, name: string, more: Partial<ExtensionInfo> = {}): ExtensionInfo => ({
  id,
  name,
  description: `${name} does its thing.`,
  enabled: true,
  settings: [],
  values: {},
  ...more,
})
const always = { alwaysOn: true } as const
const memory = part('memory', 'Memory', { settings: [{ key: 'full', label: 'Messages in full', type: 'number', default: 4 }], values: { full: 4 } })
const skills = part('skills', 'Skills', { ...always, settings: [{ key: 'list', label: 'List skills', type: 'boolean', default: true }], values: { list: true } })
const mcp = part('mcp', 'MCP servers', { ...always, settings: [{ key: 'apps', label: 'Show MCP Apps in chats', type: 'boolean', default: true }], values: { apps: true } })
const browser = part('browser', 'Browser', { enabled: false })
const plan = part('plan', 'Plan', {
  ...always,
  summary: 'Agree on a plan before the agent builds',
  docs: 'https://kothar.sh/docs/extensions/plan/',
  settings: [{ key: 'steps', label: 'Track steps', type: 'boolean', default: true }],
  values: { steps: true },
  prompts: [{ id: 'refuse', label: 'Told the agent when Plan first refuses a change', where: 'message', default: 'No.', text: 'No.' }],
})
const processes = part('processes', 'Processes', { ...always, prompts: [{ id: 'when', label: 'When to run a process', where: 'instructions', default: 'Run.', text: 'Run.' }] })
const counter: ExtensionInfo = {
  id: 'counter',
  name: 'Counter',
  description: 'Counts words.',
  enabled: true,
  settings: [],
  values: {},
  community: { version: '1.0.0', author: 'Someone', uses: [], source: 'marketplace' },
}
const all = [memory, skills, mcp, browser, plan, processes, counter]

function Harness({ start, sent, extensions = all }: { start: SettingsPage; sent: ClientMessage[]; extensions?: ExtensionInfo[] }) {
  const [page, setPage] = useState<SettingsPage>(start)
  return (
    <LazyMotion features={domAnimation} strict>
      <MotionConfig transition={{ duration: 0 }}>
        <Tooltip.Provider>
          <SettingsDialog
            open
            page={page}
            openPage={setPage}
            close={() => {}}
            engines={[]}
            accounts={[]}
            extensions={extensions}
            modelLists={{ chat: [], workers: [] }}
            workFolder={workFolder}
            chooseWorkFolder={() => {}}
            communityExtensions
            connected
            send={(m) => void (raw.push(m), m.type !== 'toolCost.get' && m.type !== 'extension.settingsView.get' && sent.push(m))}
          />
        </Tooltip.Provider>
      </MotionConfig>
    </LazyMotion>
  )
}

const render = (start: SettingsPage, extensions?: ExtensionInfo[]) => {
  const sent: ClientMessage[] = []
  act(() => root.render(<Harness start={start} sent={sent} {...(extensions && { extensions })} />))
  return sent
}
const dialog = () => document.querySelector('[role="dialog"]') as HTMLElement
const tabs = () => [...dialog().querySelectorAll('[role="tab"]')].map((t) => t.textContent)
const activeTab = () => dialog().querySelector('[role="tab"][data-state="active"]')?.textContent
const frames = () => act(async () => await new Promise((done) => setTimeout(done, 60))) // real-time: revealSetting waits on frames

test('Memory, Skills, MCP servers and Browser each have a page in the nav, and Plan one under More; the rest of Kothar has none', () => {
  render('general')
  expect(tabs()).toEqual([
    'General',
    'Appearance',
    'Paired devices',
    'Engines',
    'Usage',
    'Agents',
    'Permissions',
    'Memory',
    'Skills',
    'MCP servers',
    'Browser',
    'Marketplace',
    'Counter',
  ])
  act(() => root.render(<></>))
  render('plan')
  expect(activeTab()).toBe('Plan')
  for (const name of ['Processes', 'Extensions']) expect(tabs()).not.toContain(name)
})

test('Installed lists only what’s installed from the Marketplace, never a part of Kothar', () => {
  render('general')
  expect([...dialog().querySelectorAll('[data-installed-row]')].map((row) => row.getAttribute('data-installed-row'))).toEqual(['counter'])
  expect(dialog().textContent).not.toContain('Part of Kothar')
  expect(dialog().textContent).not.toContain('Built-in')
})

test('a part’s page of its own has its settings, no Part of Kothar line and no way back to Extensions', () => {
  const sent = render('memory')
  expect(activeTab()).toBe('Memory')
  const page = document.getElementById('section-memory')!
  expect(page.textContent).not.toContain('Part of Kothar')
  expect(page.querySelector('input[aria-label="Messages in full"]')).not.toBeNull()
  expect(document.getElementById('settings-back-to-extensions')).toBeNull()
  act(() => (page.querySelector('[role="switch"][aria-label="Memory on"]') as HTMLButtonElement).click())
  expect(sent).toEqual([{ type: 'extension.setEnabled', extensionId: 'memory', enabled: false }])
})

test('Plan has a page of its own: what it does, docs and settings, no tools, its prompts under More; Agents has no Plan section', () => {
  render('plan')
  expect(activeTab()).toBe('Plan')
  const page = document.getElementById('section-plan')!
  // A page of its own leads with its description's first sentence, as Memory's does.
  expect(page.querySelector('[data-row-lead]')!.textContent).toBe('Plan does its thing.')
  expect((page.querySelector('[data-testid="extension-docs"]') as HTMLAnchorElement).href).toBe('https://kothar.sh/docs/extensions/plan/')
  expect(page.querySelector('[data-testid="extension-kind"]')!.textContent).toBe('Learn more ↗')
  expect(page.querySelector('[role="switch"][aria-label="Track steps"]')).not.toBeNull()
  expect(page.textContent).not.toContain('Tools it adds')
  expect(dialog().querySelector('[data-advanced="extension:plan"]')).not.toBeNull()
  act(() => root.render(<></>))
  render('agents')
  expect(document.getElementById('setting-part-plan')).toBeNull()
  // Processes has nothing to set: no section, only its prompts, which stay in Agents › Prompts.
  expect(document.getElementById('setting-part-processes')).toBeNull()
  const prompts = document.getElementById('section-prompts')!
  expect(prompts.querySelector('[aria-label="Plan prompts"]')).toBeNull()
  expect(prompts.querySelector('[aria-label="Processes prompts"]')).not.toBeNull()
})

test('a page of its own doesn’t repeat its title as the first row: the row says what the part does', () => {
  render('memory')
  const first = document.querySelector('#section-memory [data-row-name]')!
  expect(first.querySelector('[data-row-lead]')).not.toBeNull()
  expect(first.firstElementChild!.textContent).not.toBe('Memory')
  expect(first.textContent).not.toContain('Part of Kothar')
})

test('old links to a part’s extension page or its row on Extensions land where it is now', async () => {
  expect(pageOf('extension:memory')).toEqual({ page: 'memory' })
  expect(pageOf('extension:mcp#setting-extension-mcp-apps')).toEqual({ page: 'mcp-servers', anchor: 'setting-extension-mcp-apps' })
  expect(pageOf('extensions#setting-extension-skills')).toEqual({ page: 'skills', anchor: 'section-skills' })
  for (const [link, tab, anchor] of [
    ['extension:plan', 'Plan', undefined],
    ['extensions#setting-extension-plan', 'Plan', 'section-plan'],
    ['extension:plan#setting-extension-plan-steps', 'Plan', 'setting-extension-plan-steps'],
    // Plan was a section of Agents before it had a page.
    ['agents#setting-part-plan', 'Plan', 'section-plan'],
    ['extension:processes', 'Agents', 'section-prompts'],
    ['extension:mcp', 'MCP servers', undefined],
  ] as const) {
    scrolled = []
    act(() => root.render(<></>))
    render(link)
    await frames()
    expect(activeTab(), link).toBe(tab)
    if (anchor) expect(scrolled, link).toContain(anchor)
  }
})

test('search finds each part where it is, and only an installed extension on a page of its own', () => {
  const index = settingsIndex({ engines: [], extensions: all, communityExtensions: true })
  const first = (query: string) => searchSettings(index, query)[0]
  expect(searchSettings(index, 'memory')).toContainEqual(expect.objectContaining({ page: 'memory', anchor: 'section-memory', label: 'Memory' }))
  expect(first('mcp')).toMatchObject({ page: 'mcp-servers' })
  expect(first('track steps')).toMatchObject({ page: 'plan', anchor: 'setting-extension-plan-steps' })
  expect(index.filter((e) => e.page === 'extensions')).toEqual([])
  expect(index.filter((e) => e.page.startsWith('extension:')).map((e) => e.label)).toEqual(['Counter'])
  expect(placeOf(counter)).toBeUndefined()
})

test('searching a part’s name lands on it first, not on a model list that starts with it, and lists each place once', () => {
  // Plan declares a Planning model list, as the real one does; Engines › Models also lists Summaries as "Memory model".
  const planning = { ...plan, modelRoles: [{ id: 'planning', label: 'Planning', description: 'Turns that work out a plan.' }] }
  const index = settingsIndex({ engines: [], extensions: [memory, skills, mcp, browser, planning, processes], communityExtensions: true })
  const titles: Record<string, string> = { memory: 'Memory', agents: 'Agents', engines: 'Engines', browser: 'Browser', 'mcp-servers': 'MCP servers', skills: 'Skills', plan: 'Plan' }
  const title = (page: string) => titles[page] ?? page
  const found = (query: string) => searchSettings(index, query, title)
  expect(found('Memory')[0]).toMatchObject({ page: 'memory', anchor: 'section-memory' })
  expect(found('Plan')[0]).toMatchObject({ page: 'plan', anchor: 'section-plan' })
  expect(found('browser')[0]).toMatchObject({ page: 'browser', anchor: 'section-browser' })
  expect(found('chrome')[0]).toMatchObject({ page: 'browser' })
  // The model lists are still found, just after.
  expect(found('Plan').map((e) => e.label)).toContain('Planning models')
  expect(found('Memory').map((e) => e.label)).toContain('Summaries')
  for (const query of ['Memory', 'Plan', 'Browser', 'Chrome', 'MCP', 'Skills']) {
    const rows = found(query).map((e) => `${e.label} · ${settingPath(e, title)}`)
    expect(new Set(rows).size, query).toBe(rows.length)
  }
})

test('a part’s own page shows only what there is to set: no What it does, no tools list, no Updates while up to date', () => {
  const current = { status: 'current' } as const
  const leftovers: Partial<ExtensionInfo> = { uses: ['tools', 'events', 'permissions'], upgrade: current }
  const parts: ExtensionInfo[] = [
    part('memory', 'Memory', {
      ...leftovers,
      description: 'Every chat remembers its whole conversation, as short summaries an agent can zoom back into. Off, a fresh session sees only the latest messages that fit.',
      settings: memory.settings,
      values: memory.values,
    }),
    { ...skills, ...leftovers },
    { ...mcp, ...leftovers },
    { ...browser, ...leftovers, enabled: true },
    { ...counter, upgrade: current, community: { ...counter.community!, uses: ['events'] } },
  ]
  for (const page of ['memory', 'skills', 'mcp-servers', 'browser'] as const) {
    raw = []
    act(() => root.render(<></>))
    render(page, parts)
    const text = dialog().textContent!
    expect(text, page).not.toContain('Part of Kothar')
    for (const gone of ['What it does', 'Tools it adds', 'Updates', 'Watches chats as they run', 'Up to date']) expect(text, `${page}: ${gone}`).not.toContain(gone)
    expect(dialog().querySelector('[data-testid="extension-tools"]'), page).toBeNull()
    // Nothing asks the core for a tools list the page doesn't show.
    expect(raw.filter((m) => m.type === 'toolCost.get'), page).toEqual([])
  }
  // A long description keeps its first sentence as the line; the rest is behind ⓘ.
  act(() => root.render(<></>))
  render('memory', parts)
  const page = document.getElementById('section-memory')!
  expect(page.textContent).toContain('Every chat remembers its whole conversation')
  expect(page.textContent).not.toContain('Off, a fresh session')

  // A one-off upgrade waiting on the user still has its row, so Update stays reachable after Not now.
  act(() => root.render(<></>))
  const waiting = { status: 'available', version: 1, title: 'Sort Learned rules into topics', muted: true } as const
  render('memory', parts.map((p) => (p.id === 'memory' ? { ...p, upgrade: waiting } : p)))
  expect(dialog().textContent).toContain('Update available: Sort Learned rules into topics')

  // A community extension's page is unchanged: what it asks for, its tools and Updates.
  act(() => root.render(<></>))
  raw = []
  render('extension:counter', parts)
  const community = dialog().textContent!
  expect(community).toContain('Asks for')
  expect(community).toContain('Chat activity')
  expect(community).toContain('Updates')
  expect(raw.some((m) => m.type === 'toolCost.get')).toBe(true)
})

test('a setting or view marked advanced waits in the page’s More fold; the rest stay in the main card', () => {
  const folded = part('memory', 'Memory', {
    settings: [
      { key: 'full', label: 'Messages in full', type: 'number', default: 4 },
      { key: 'atOnce', label: 'Summaries at once', type: 'number', default: 3, advanced: true },
    ],
    values: { full: 4, atOnce: 3 },
    settingsView: { view: { type: 'text', text: 'Storage readout' }, advanced: true },
  })
  render('memory', [folded])
  const fold = dialog().querySelector('[data-advanced="extension:memory"]') as HTMLDetailsElement
  expect(fold.open).toBe(false)
  expect(fold.querySelector('input[aria-label="Summaries at once"]')).not.toBeNull()
  expect(fold.textContent).toContain('Storage readout')
  expect(fold.querySelector('input[aria-label="Messages in full"]')).toBeNull()
  expect(dialog().querySelector('input[aria-label="Messages in full"]')).not.toBeNull()
  // A section of Agents has no fold: there an advanced setting stays with the rest.
  const reconnect = part('reconnect', 'Reconnect', {
    ...always,
    settings: [{ key: 'tries', label: 'Tries', type: 'number', default: 3, advanced: true }],
    values: { tries: 3 },
  })
  act(() => root.render(<></>))
  render('agents', [reconnect])
  expect(dialog().querySelector('input[aria-label="Tries"]')).not.toBeNull()
  expect(dialog().querySelector('[data-advanced="extension:reconnect"]')).toBeNull()
})

test('a slider row gives its slider a line of its own on a narrow page, and other rows don’t', () => {
  const slid = part('memory', 'Memory', {
    settings: [
      { key: 'full', label: 'Messages in full', type: 'number', default: 4, min: 2, max: 100, slider: {} },
      { key: 'atOnce', label: 'Summaries at once', type: 'number', default: 3 },
    ],
    values: { full: 4, atOnce: 3 },
  })
  render('memory', [slid])
  const controls = (label: string) => dialog().querySelector(`[aria-label="${label}"]`)!.closest('[data-row-controls]')!
  expect(controls('Messages in full').className).toContain('@max-[600px]/settings:basis-full')
  expect(controls('Summaries at once').className).not.toContain('basis-full')
  expect(dialog().querySelector('[data-row-controls]')!.closest('.\\@container\\/settings')).not.toBeNull()
})

test('a page’s intro is as wide as the page body, not cut at 60 characters', () => {
  render('engines')
  const intro = dialog().querySelector('[data-page-intro]')!
  expect(intro.className).toContain('max-w-[680px]')
  expect(intro.className).not.toContain('60ch')
})

test('search says a setting marked advanced is under its page’s More', () => {
  const folded = part('memory', 'Memory', {
    settings: [
      { key: 'full', label: 'Messages in full', type: 'number', default: 4 },
      { key: 'atOnce', label: 'Summaries at once', type: 'number', default: 3, advanced: true },
    ],
    values: { full: 4, atOnce: 3 },
  })
  const index = settingsIndex({ engines: [], extensions: [folded], workFolder })
  const title = (id: string) => (id === 'memory' ? 'Memory' : id)
  const [atOnce] = searchSettings(index, 'Summaries at once', title)
  expect(settingPath(atOnce!, title)).toBe('Memory › More')
  const [full] = searchSettings(index, 'Messages in full', title)
  expect(settingPath(full!, title)).toBe('Memory')
})
