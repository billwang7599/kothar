// @vitest-environment jsdom
// Import from your setup: the dialog lists the core's suggestions in checkbox groups (projects, MCP servers, skills,
// instructions), picks git repos, adds folders, and sends one setup.import; New space, ⌘P and Get started lead to it.
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { showTokenCounts } from './token-counts.ts'
import { CARRYOVER_PROMPT, type CarryOver, type ChatInfo, type ClientMessage, type DetectedSetup, type EngineInfo, type SuggestedFolder } from '@kothar/core/shared'
import { appCommands, type AppCommandsContext } from './app-commands.ts'
import { foundText, GetStartedDialog } from './get-started.tsx'
import { CARRYOVER_PERMISSIONS_NOTE, readText, receiveCarryover, resetCarryover } from './carryover.tsx'
import { ImportSetupDialog, PERMISSIONS_NOTE, receiveImported, receiveSuggestions, resetSuggestions } from './import-projects.tsx'
import mainSource from './main.tsx?raw'
import { NameDialog } from './sidebar.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement

beforeEach(() => {
  // These check the counts, which show only with Show token counts on.
  showTokenCounts(true)
  resetSuggestions()
  resetCarryover()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  showTokenCounts(false)
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
})

const wrap = (node: ReactNode) => (
  <LazyMotion features={domAnimation} strict>
    <MotionConfig transition={{ duration: 0 }}>
      <Tooltip.Provider>{node}</Tooltip.Provider>
    </MotionConfig>
  </LazyMotion>
)
const render = (node: ReactNode) => act(() => root.render(wrap(node)))
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === text)
const box = (name: string) => document.querySelector<HTMLInputElement>(`input[type="checkbox"][aria-label="${name}"]`)!
const click = (el: HTMLElement) => act(() => el.click())
const type = (input: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })

const now = new Date().toISOString()
const FOLDERS: SuggestedFolder[] = [
  { path: '/code/app', name: 'app', engines: ['claude-code', 'codex'], at: now, git: true },
  { path: '/code/notes', name: 'notes', engines: ['codex'], at: now, git: false },
  { path: '/Users/me/Documents/site', name: 'site', engines: ['pi'], at: now },
]
const ENGINES = [
  { id: 'claude-code', name: 'Claude Code' },
  { id: 'codex', name: 'Codex' },
  { id: 'pi', name: 'pi' },
]
const space = (name: string): ChatInfo => ({ id: name, name, folders: [], files: [], engine: 'fake', archived: false, createdAt: now })

const SETUP: DetectedSetup = {
  servers: [
    { name: 'github', file: '/h/.claude.json', transport: 'http', url: 'https://api.github.com/mcp', headers: { Authorization: 'Bearer ${GH}' }, engines: ['claude-code'], attention: [{ kind: 'token', text: 'Needs GH' }] },
    { name: 'files', file: '/h/.codex/config.toml', transport: 'stdio', command: 'npx', args: ['-y', 'fs'], engines: ['codex'] },
    { name: 'linear', file: '/h/desktop.json', app: 'Claude Desktop', transport: 'sse', url: 'https://mcp.linear.app/sse', engines: ['claude-code'], attention: [{ kind: 'signIn', text: 'May ask you to sign in' }] },
  ],
  skills: [{ path: '/Users/me/.claude/skills', count: 4, engines: ['claude-code'] }],
  instructions: [{ path: '/Users/me/.claude/CLAUDE.md', bytes: 120, engines: ['claude-code'] }],
  commands: [],
}
const CARRY = 'Bring what your old agent knows'
const EMPTY_SETUP: DetectedSetup = { servers: [], skills: [], instructions: [], commands: [] }

function open(props: { chats?: ChatInfo[]; pickFolders?: (title?: string) => Promise<string[]> } = {}) {
  const sent: ClientMessage[] = []
  let closed = 0
  const opened: string[] = []
  render(
    <ImportSetupDialog
      open
      openChat={(id) => opened.push(id)}
      close={() => closed++}
      chats={props.chats ?? []}
      engines={ENGINES}
      connected
      send={(m) => sent.push(m)}
      pickFolders={props.pickFolders}
    />,
  )
  return { sent, closed: () => closed, opened }
}
const lastImport = (sent: ClientMessage[]) => sent.filter((m) => m.type === 'setup.import').at(-1)

test('it asks the core for suggestions and waits for them', () => {
  const { sent } = open()
  expect(sent).toEqual([{ type: 'projects.suggest' }])
  expect(dialog()!.textContent).toContain('Looking at your setup…')
  expect(button('Import selected')!.disabled).toBe(true)
  // The title follows Settings → Appearance's font size.
  expect(dialog()!.querySelector('h2')!.className).toContain('text-title')
})

test('suggestions list newest first with their engines; git repos and unlooked folders start picked', () => {
  open()
  act(() => receiveSuggestions({ type: 'projects.suggested', folders: FOLDERS }))
  const names = [...dialog()!.querySelectorAll('input[type="checkbox"]')].map((b) => b.getAttribute('aria-label'))
  expect(names).toEqual(['app', 'notes', 'site'])
  expect(dialog()!.textContent).toContain('Claude Code, Codex')
  expect(box('app').checked).toBe(true)
  expect(box('notes').checked).toBe(false)
  expect(box('site').checked).toBe(true)
  expect(button('Import selected')!.disabled).toBe(false)
  // Nothing else was found, so only Projects shows.
  expect([...dialog()!.querySelectorAll('section')].map((s) => s.getAttribute('aria-label'))).toEqual(['Projects', CARRY])
})

test('importing sends the picked folders in one setup.import, then shows what it did, and Done opens the last space', () => {
  const { sent, closed, opened } = open()
  act(() => receiveSuggestions({ type: 'projects.suggested', folders: FOLDERS }))
  click(box('notes'))
  click(box('site'))
  click(button('Import selected')!)
  expect(lastImport(sent)).toEqual({ type: 'setup.import', folders: ['/code/app', '/code/notes'], servers: [], skills: [], instructions: [], commands: [], projectCommands: false, projectServers: false })
  expect(dialog()!.textContent).toContain('Importing…')
  act(() => receiveImported({ type: 'setup.imported', spaces: ['s1', 's2'], done: ['Made 2 spaces'], skipped: ['x: already linked'] }))
  expect(dialog()!.textContent).toContain('Made 2 spaces')
  expect(dialog()!.querySelector('[aria-label="Left out"]')!.textContent).toBe('x: already linked')
  click(button('Done')!)
  expect(closed()).toBe(1)
  expect(opened).toEqual(['s2'])
})

test('MCP servers, skills and instructions show in their own groups, all picked, with warnings inline', () => {
  const { sent } = open()
  act(() => receiveSuggestions({ type: 'projects.suggested', folders: [], setup: SETUP }))
  expect([...dialog()!.querySelectorAll('section')].map((s) => s.getAttribute('aria-label'))).toEqual(['Projects', 'MCP servers', 'Skills', 'Instructions', CARRY])
  const servers = dialog()!.querySelector('[aria-label="MCP servers"] ul')!
  expect(servers.textContent).toContain('Needs GH')
  expect(servers.textContent).toContain('May ask you to sign in')
  expect(servers.textContent).toContain('Claude Desktop')
  expect(servers.textContent).toContain('runs npx')
  expect(box('github').checked).toBe(true)
  expect(box('4 skills').checked).toBe(true)
  expect(box('CLAUDE.md').checked).toBe(true)
  expect(dialog()!.textContent).toContain('~/.claude/CLAUDE.md')
  expect(dialog()!.textContent).toContain('linked, read-only')
  // Claude Code's permissions aren't imported, and the dialog says so.
  expect(dialog()!.textContent).toContain(PERMISSIONS_NOTE)
  click(box('files'))
  click(button('Import selected')!)
  expect(lastImport(sent)).toEqual({
    type: 'setup.import',
    folders: [],
    servers: [
      { name: 'github', file: '/h/.claude.json', app: 'Claude Code', transport: 'http', url: 'https://api.github.com/mcp', headers: { Authorization: 'Bearer ${GH}' } },
      { name: 'linear', file: '/h/desktop.json', app: 'Claude Desktop', transport: 'sse', url: 'https://mcp.linear.app/sse' },
    ],
    skills: ['/Users/me/.claude/skills'],
    instructions: ['/Users/me/.claude/CLAUDE.md'],
    commands: [],
    projectCommands: false,
    projectServers: false,
  })
})

test('with nothing from Claude Code, the permissions line doesn’t show; empty groups hide', () => {
  open()
  act(() => receiveSuggestions({ type: 'projects.suggested', folders: FOLDERS, setup: { ...EMPTY_SETUP, skills: [{ path: '/h/.codex/skills', count: 1, engines: ['codex'] }] } }))
  expect([...dialog()!.querySelectorAll('section')].map((s) => s.getAttribute('aria-label'))).toEqual(['Projects', 'Skills', CARRY])
  expect(dialog()!.textContent).not.toContain(PERMISSIONS_NOTE)
})

test('a name another space has is marked, and still imports under that name', () => {
  const { sent } = open({ chats: [space('App')] })
  act(() => receiveSuggestions({ type: 'projects.suggested', folders: FOLDERS.slice(0, 1) }))
  expect(dialog()!.textContent).toContain('Name taken')
  click(button('Import selected')!)
  expect(lastImport(sent)).toMatchObject({ folders: ['/code/app'] })
})

test('with nothing found, it says so and a typed folder can still be added and imported', () => {
  const { sent } = open()
  act(() => receiveSuggestions({ type: 'projects.suggested', folders: [] }))
  expect(dialog()!.textContent).toContain('No recent projects found.')
  type(dialog()!.querySelector<HTMLInputElement>('input[placeholder="~/code/project"]')!, '/srv/tool')
  click(button('Add folder')!)
  expect(box('tool').checked).toBe(true)
  click(button('Import selected')!)
  expect(lastImport(sent)).toMatchObject({ folders: ['/srv/tool'] })
})

test('in the desktop app, Add folder… picks several folders at once', async () => {
  const titles: (string | undefined)[] = []
  open({ pickFolders: async (title) => (titles.push(title), ['/a/one', '/a/two', '/code/app']) })
  act(() => receiveSuggestions({ type: 'projects.suggested', folders: FOLDERS }))
  expect(dialog()!.querySelector('input[placeholder="~/code/project"]')).toBeNull()
  await act(async () => button('Add folder…')!.click())
  expect(titles).toEqual(['Add project folders'])
  // Added first and picked; one already suggested isn't listed twice.
  const names = [...dialog()!.querySelectorAll('input[type="checkbox"]')].map((b) => b.getAttribute('aria-label'))
  expect(names).toEqual(['one', 'two', 'app', 'notes', 'site'])
  expect(button('Import selected')!.disabled).toBe(false)
})

test('New space offers Import from your setup…, and Rename doesn’t', () => {
  let imported = 0
  const props = { connected: true, send: () => {}, close: () => {}, importProjects: () => imported++ }
  render(<NameDialog request={{ kind: 'new' }} {...props} />)
  click(button('Import from your setup…')!)
  expect(imported).toBe(1)
  // Cancel and Create wrap together, so a narrow window never leaves Create alone on its own row.
  const pair = button('Create')!.closest('[data-dialog-buttons]')!
  expect([...pair.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Cancel', 'Create'])
  render(<NameDialog request={{ kind: 'rename', chatId: 'a', name: 'A' }} {...props} />)
  expect(button('Import from your setup…')).toBeUndefined()
})

test('⌘P lists Import from your setup… while connected, found by words a switcher would type', () => {
  const noop = () => {}
  const context = (change: Partial<AppCommandsContext>): AppCommandsContext => ({
    panels: [],
    commands: [],
    extensions: [],
    connected: true,
    send: noop,
    scheme: 'dark',
    setScheme: noop,
    settingsPages: [],
    openSettings: noop,
    toggleSidebar: noop,
    toggleContext: noop,
    search: noop,
    inbox: noop,
    openMarketplace: noop,
    getStarted: noop,
    reportBug: noop,
    requestFeature: noop,
    ...change,
  })
  let ran = 0
  const command = appCommands(context({ importProjects: () => ran++ })).find((c) => c.id === 'importProjects')!
  expect(command.label).toBe('Import from your setup…')
  expect(command.words).toContain('repos')
  expect(command.words).toContain('mcp')
  command.run()
  expect(ran).toBe(1)
  expect(appCommands(context({})).some((c) => c.id === 'importProjects')).toBe(false)
  // The window routes the core's answer to the dialog and passes the desktop picker.
  expect(mainSource).toContain("if (action.type === 'projects.suggested') return receiveSuggestions(action)")
  expect(mainSource).toContain("if (action.type === 'setup.imported') return receiveImported(action)")
  expect(mainSource).toContain('pickFolders={window.kothar?.pickFolders}')
})

const ready = { id: 'fake', name: 'Fake', enabled: true, installed: true, signedIn: true } as EngineInfo
function getStarted(chats: ChatInfo[] = []) {
  const sent: ClientMessage[] = []
  let imported = 0
  render(
    <GetStartedDialog
      open
      close={() => {}}
      engines={[ready]}
      accounts={[]}
      chats={chats}
      connected
      send={(m) => sent.push(m)}
      openSettings={() => {}}
      newSpace={() => {}}
      importProjects={() => imported++}
    />,
  )
  return { sent, imported: () => imported }
}
const isPrimary = (b: Element) => b.className.split(' ').includes('enabled:bg-accent')

test('Get started leads its space step with Import projects when the engines worked in folders', () => {
  const { sent, imported } = getStarted()
  expect(sent).toEqual([{ type: 'projects.suggest' }])
  // Until the core answers, and with nothing found, the step is New space alone.
  expect(button('Import from your setup…')).toBeUndefined()
  expect(isPrimary(button('New space…')!)).toBe(true)
  act(() => receiveSuggestions({ type: 'projects.suggested', folders: FOLDERS }))
  expect(dialog()!.textContent).toContain('Found 3 projects from your other agent apps.')
  // The dialog's title follows the font size too.
  expect(dialog()!.querySelector('h2')!.className).toContain('text-title')
  expect(isPrimary(button('Import from your setup…')!)).toBe(true)
  expect(isPrimary(button('New space…')!)).toBe(false)
  click(button('Import from your setup…')!)
  expect(imported()).toBe(1)
})

test('Get started skips the import when nothing is found, and once a space exists', () => {
  getStarted()
  act(() => receiveSuggestions({ type: 'projects.suggested', folders: [] }))
  expect(button('Import from your setup…')).toBeUndefined()
  expect(dialog()!.textContent).not.toContain('Found')
  act(() => root.unmount())
  root = createRoot(container)
  act(() => receiveSuggestions({ type: 'projects.suggested', folders: FOLDERS }))
  const { sent } = getStarted([space('storefront')])
  // The step is done (folded), and the core isn't asked.
  expect(sent).toEqual([])
  expect(button('Import from your setup…')).toBeUndefined()
})

test('Get started counts what the setup offers beyond projects, and leads with the import for it alone', () => {
  getStarted()
  act(() => receiveSuggestions({ type: 'projects.suggested', folders: [], setup: SETUP }))
  expect(dialog()!.textContent).toContain('Found 3 MCP servers, 4 skills and your CLAUDE.md from your other agent apps.')
  expect(button('Import from your setup…')).toBeTruthy()
})

test('Get started’s found line joins what it found', () => {
  expect(foundText(1, undefined)).toBe('Found 1 project from your other agent apps.')
  expect(foundText(2, { ...EMPTY_SETUP, instructions: [{ path: '/a/CLAUDE.md', bytes: 1, engines: [] }, { path: '/b/AGENTS.md', bytes: 1, engines: [] }] })).toBe(
    'Found 2 projects and 2 instruction files from your other agent apps.',
  )
})

test('Claude Code’s commands are a Commands group, unticked, with an opt-in for the imported projects’ own', () => {
  const { sent } = open()
  const command = { name: 'review-pr', file: '/Users/me/.claude/commands/review-pr.md', description: 'Review a pull request', body: 'Review $ARGUMENTS', engines: ['claude-code'] }
  act(() => receiveSuggestions({ type: 'projects.suggested', folders: FOLDERS, setup: { ...EMPTY_SETUP, commands: [command] } }))
  expect([...dialog()!.querySelectorAll('section')].map((s) => s.getAttribute('aria-label'))).toEqual(['Projects', 'Commands', CARRY])
  expect(box('/review-pr').checked).toBe(false)
  expect(box('Commands in the projects you import').checked).toBe(false)
  expect(dialog()!.textContent).toContain('Review a pull request')
  expect(dialog()!.textContent).toContain('as a skill')
  click(box('/review-pr'))
  click(box('Commands in the projects you import'))
  click(button('Import selected')!)
  const { engines: _, ...picked } = command
  expect(lastImport(sent)).toMatchObject({ commands: [picked], projectCommands: true })
})

test('Cursor’s servers show under its name, with an unticked opt-in for the imported projects’ own', () => {
  const { sent } = open()
  const server = { name: 'linear', file: '/Users/me/.cursor/mcp.json', app: 'Cursor', transport: 'sse' as const, url: 'https://mcp.linear.app/sse', engines: ['Cursor'] }
  act(() =>
    receiveSuggestions({
      type: 'projects.suggested',
      folders: FOLDERS,
      setup: { ...EMPTY_SETUP, servers: [server], skills: [{ path: '/Users/me/.cursor/skills', count: 2, engines: ['Cursor'] }], projectServers: [{ source: 'Cursor', file: '.cursor/mcp.json' }] },
    }),
  )
  expect([...dialog()!.querySelectorAll('section')].map((s) => s.getAttribute('aria-label'))).toEqual(['Projects', 'MCP servers', 'Skills', CARRY])
  const servers = dialog()!.querySelector('section[aria-label="MCP servers"]')!
  expect(servers.textContent).toContain('Cursor')
  expect(servers.textContent).toContain('.cursor/mcp.json')
  expect(dialog()!.querySelector('section[aria-label="Skills"]')!.textContent).toContain('Cursor')
  expect(box('Servers in the projects you import').checked).toBe(false)
  click(box('Servers in the projects you import'))
  click(button('Import selected')!)
  const { engines: _, ...picked } = server
  expect(lastImport(sent)).toMatchObject({ servers: [picked], skills: ['/Users/me/.cursor/skills'], projectServers: true })
})

test('the projects’ Cursor servers alone still show the MCP servers group, and hide with no projects', () => {
  open()
  act(() => receiveSuggestions({ type: 'projects.suggested', folders: FOLDERS, setup: { ...EMPTY_SETUP, projectServers: [{ source: 'Cursor', file: '.cursor/mcp.json' }] } }))
  expect([...dialog()!.querySelectorAll('section')].map((s) => s.getAttribute('aria-label'))).toEqual(['Projects', 'MCP servers', CARRY])
  act(() => root.unmount())
  resetSuggestions()
  root = createRoot(container)
  open()
  act(() => receiveSuggestions({ type: 'projects.suggested', folders: [], setup: { ...EMPTY_SETUP, projectServers: [{ source: 'Cursor', file: '.cursor/mcp.json' }] } }))
  expect([...dialog()!.querySelectorAll('section')].map((s) => s.getAttribute('aria-label'))).toEqual(['Projects', CARRY])
})

const PARSED: CarryOver = {
  from: 'Codex',
  about: ['Backend engineer, mostly Go'],
  rules: ['Always run the tests', 'Never push to main'],
  permissions: ['Run go test without asking'],
  projects: ['/code/api'],
  missing: ['/code/gone'],
  secrets: 2,
}
const answerBox = () => dialog()!.querySelector<HTMLTextAreaElement>('textarea')!
const typeArea = (area: HTMLTextAreaElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, value)
    area.dispatchEvent(new Event('input', { bubbles: true }))
  })

test('Bring what your old agent knows: Copy prompt copies the fixed prompt, and Read answer sends the pasted text to the core', async () => {
  const copied: string[] = []
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => void copied.push(text) }, configurable: true })
  const { sent } = open()
  const section = dialog()!.querySelector(`section[aria-label="${CARRY}"]`)!
  expect(section.textContent).toContain('Paste this prompt into your old agent')
  expect(section.querySelector('pre')!.textContent).toBe(CARRYOVER_PROMPT)
  expect(button('Read answer')!.disabled).toBe(true)
  await act(async () => button('Copy prompt')!.click())
  expect(copied).toEqual([CARRYOVER_PROMPT])
  expect(section.textContent).toContain('Copied')
  typeArea(answerBox(), '## Rules\n- Be brief')
  click(button('Read answer')!)
  expect(sent.at(-1)).toEqual({ type: 'carryover.parse', text: '## Rules\n- Be brief' })
})

test('what was read shows ticked, with its ≈tokens; projects join Projects; permissions are shown but never sent', () => {
  const { sent } = open()
  act(() => receiveSuggestions({ type: 'projects.suggested', folders: [] }))
  act(() => receiveCarryover({ type: 'carryover.parsed', carryover: PARSED }))
  const text = dialog()!.textContent!
  expect(text).toContain(readText(PARSED))
  expect(text).toContain('Dropped 2 lines that looked like a key or token.')
  expect(text).toContain('/code/gone')
  expect(text).toMatch(/Adds ≈\d+ tokens to every message, under “Imported from Codex”/)
  expect(text).toContain(CARRYOVER_PERMISSIONS_NOTE)
  // Permissions are a plain list, with no checkbox to apply them.
  expect(dialog()!.querySelector('section[aria-label="Permissions"] input')).toBeNull()
  // The folder it named joins Projects, picked, labelled with the app.
  expect(box('api').checked).toBe(true)
  expect(dialog()!.querySelector('[aria-label="Projects"]')!.textContent).toContain('Codex')
  expect(box('Always run the tests').checked).toBe(true)
  click(box('Never push to main'))
  click(button('Import selected')!)
  const sentImport = lastImport(sent)
  expect(sentImport).toMatchObject({ folders: ['/code/api'], carryover: { from: 'Codex', about: ['Backend engineer, mostly Go'], rules: ['Always run the tests'] } })
  expect(JSON.stringify(sentImport)).not.toContain('go test')
})

test('with Claude Code found, its permissions note gives way to the pasted permissions’ own, and stays without them', () => {
  open()
  act(() => receiveSuggestions({ type: 'projects.suggested', folders: [], setup: SETUP }))
  expect(dialog()!.textContent).toContain(PERMISSIONS_NOTE)
  // An answer with no permissions: the Claude Code note is the only one.
  act(() => receiveCarryover({ type: 'carryover.parsed', carryover: { ...PARSED, permissions: [] } }))
  expect(dialog()!.textContent).toContain(PERMISSIONS_NOTE)
  expect(dialog()!.textContent).not.toContain(CARRYOVER_PERMISSIONS_NOTE)
  // An answer with permissions: only its own note shows.
  act(() => receiveCarryover({ type: 'carryover.parsed', carryover: PARSED }))
  expect(dialog()!.textContent).toContain(CARRYOVER_PERMISSIONS_NOTE)
  expect(dialog()!.textContent).not.toContain(PERMISSIONS_NOTE)
})

test('an answer without the headings can go to AGENTS.md whole, only if ticked', () => {
  const { sent } = open()
  act(() => receiveSuggestions({ type: 'projects.suggested', folders: [] }))
  act(() => receiveCarryover({ type: 'carryover.parsed', carryover: { about: [], rules: [], permissions: [], projects: [], missing: [], secrets: 0, unparsed: 'You like Go.' } }))
  expect(dialog()!.textContent).toContain('Couldn’t find the headings from the prompt in this answer.')
  const whole = box('Add the whole answer to your global AGENTS.md')
  expect(whole.checked).toBe(false)
  expect(button('Import selected')!.disabled).toBe(true)
  click(whole)
  click(button('Import selected')!)
  expect(lastImport(sent)).toMatchObject({ carryover: { about: [], rules: [], text: 'You like Go.' } })
})

test('Get started offers Bring what it knows…, which opens the import there', () => {
  let started: unknown
  render(
    <GetStartedDialog
      open
      close={() => {}}
      engines={[ready]}
      accounts={[]}
      chats={[]}
      connected
      send={() => {}}
      openSettings={() => {}}
      newSpace={() => {}}
      importProjects={(start) => (started = start)}
    />,
  )
  click(button('Bring what it knows…')!)
  expect(started).toBe('carryover')
  expect(mainSource).toContain("if (action.type === 'carryover.parsed') return receiveCarryover(action)")
})
