// @vitest-environment jsdom
// Import projects: the dialog lists the core's suggestions, picks git repos, adds folders, and makes one space per
// folder; New space and ⌘P lead to it.
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ChatInfo, ClientMessage, EngineInfo, SuggestedFolder } from '@kothar/core/shared'
import { appCommands, type AppCommandsContext } from './app-commands.ts'
import { GetStartedDialog } from './get-started.tsx'
import { ImportProjectsDialog, receiveSuggestions, resetSuggestions } from './import-projects.tsx'
import mainSource from './main.tsx?raw'
import { NameDialog } from './sidebar.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement

beforeEach(() => {
  resetSuggestions()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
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

function open(props: { chats?: ChatInfo[]; pickFolders?: (title?: string) => Promise<string[]> } = {}) {
  const sent: ClientMessage[] = []
  let closed = 0
  render(
    <ImportProjectsDialog
      open
      close={() => closed++}
      chats={props.chats ?? []}
      engines={ENGINES}
      connected
      send={(m) => sent.push(m)}
      pickFolders={props.pickFolders}
    />,
  )
  return { sent, closed: () => closed }
}

test('it asks the core for suggestions and waits for them', () => {
  const { sent } = open()
  expect(sent).toEqual([{ type: 'projects.suggest' }])
  expect(dialog()!.textContent).toContain('Looking for projects…')
  expect(button('Import 0 projects')!.disabled).toBe(true)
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
  expect(button('Import 2 projects')).toBeTruthy()
})

test('importing makes one space per picked folder, named after it, and closes', () => {
  const { sent, closed } = open()
  act(() => receiveSuggestions({ type: 'projects.suggested', folders: FOLDERS }))
  click(box('notes'))
  click(box('site'))
  click(button('Import 2 projects')!)
  expect(sent.slice(1)).toEqual([
    { type: 'chat.create', name: 'app', folders: ['/code/app'] },
    { type: 'chat.create', name: 'notes', folders: ['/code/notes'] },
  ])
  expect(closed()).toBe(1)
})

test('a name another space has is marked, and still imports under that name', () => {
  const { sent } = open({ chats: [space('App')] })
  act(() => receiveSuggestions({ type: 'projects.suggested', folders: FOLDERS.slice(0, 1) }))
  expect(dialog()!.textContent).toContain('Name taken')
  click(button('Import 1 project')!)
  expect(sent.at(-1)).toEqual({ type: 'chat.create', name: 'app', folders: ['/code/app'] })
})

test('with nothing found, it says so and a typed folder can still be added and imported', () => {
  const { sent } = open()
  act(() => receiveSuggestions({ type: 'projects.suggested', folders: [] }))
  expect(dialog()!.textContent).toContain('No recent projects found.')
  type(dialog()!.querySelector<HTMLInputElement>('input[placeholder="~/code/project"]')!, '/srv/tool')
  click(button('Add folder')!)
  expect(box('tool').checked).toBe(true)
  click(button('Import 1 project')!)
  expect(sent.at(-1)).toEqual({ type: 'chat.create', name: 'tool', folders: ['/srv/tool'] })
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
  expect(button('Import 4 projects')).toBeTruthy()
})

test('New space offers Import projects…, and Rename doesn’t', () => {
  let imported = 0
  const props = { connected: true, send: () => {}, close: () => {}, importProjects: () => imported++ }
  render(<NameDialog request={{ kind: 'new' }} {...props} />)
  click(button('Import projects…')!)
  expect(imported).toBe(1)
  render(<NameDialog request={{ kind: 'rename', chatId: 'a', name: 'A' }} {...props} />)
  expect(button('Import projects…')).toBeUndefined()
})

test('⌘P lists Import projects… while connected, found by words a switcher would type', () => {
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
  expect(command.label).toBe('Import projects…')
  expect(command.words).toContain('repos')
  command.run()
  expect(ran).toBe(1)
  expect(appCommands(context({})).some((c) => c.id === 'importProjects')).toBe(false)
  // The window routes the core's answer to the dialog and passes the desktop picker.
  expect(mainSource).toContain("if (action.type === 'projects.suggested') return receiveSuggestions(action)")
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
  expect(button('Import projects…')).toBeUndefined()
  expect(isPrimary(button('New space…')!)).toBe(true)
  act(() => receiveSuggestions({ type: 'projects.suggested', folders: FOLDERS }))
  expect(dialog()!.textContent).toContain('Found 3 projects your engines worked in.')
  expect(isPrimary(button('Import projects…')!)).toBe(true)
  expect(isPrimary(button('New space…')!)).toBe(false)
  click(button('Import projects…')!)
  expect(imported()).toBe(1)
})

test('Get started skips the import when nothing is found, and once a space exists', () => {
  getStarted()
  act(() => receiveSuggestions({ type: 'projects.suggested', folders: [] }))
  expect(button('Import projects…')).toBeUndefined()
  expect(dialog()!.textContent).not.toContain('Found')
  act(() => root.unmount())
  root = createRoot(container)
  act(() => receiveSuggestions({ type: 'projects.suggested', folders: FOLDERS }))
  const { sent } = getStarted([space('storefront')])
  // The step is done (folded), and the core isn't asked.
  expect(sent).toEqual([])
  expect(button('Import projects…')).toBeUndefined()
})
