// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, PanelTab } from '@kothar/core/shared'
import { appCommands, type AppCommandsContext, DOCS_URL } from './app-commands.ts'
import { CommandPalette, commandScore, rankCommands, recentCommands, rememberCommand, type PaletteCommand } from './command-palette.tsx'
import { currentPopup, openPopup, setSideOpener } from './panel-tab.ts'
import { actionFor, bindings, conflictsOf, reloadShortcuts, shortcutActions } from './shortcuts.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const noop = () => {}
const PANELS: PanelTab[] = [
  { extension: 'git', id: 'changes', title: 'Git' },
  { extension: 'memory', id: 'memory', title: 'Memory' },
  { extension: 'notes', id: 'notes', title: 'Notes', placement: 'popup', launcher: true },
]

const context = (change: Partial<AppCommandsContext> = {}): AppCommandsContext => ({
  chatId: 'c1',
  panels: PANELS,
  commands: [{ extension: 'git', id: 'fetch', label: 'Fetch from remote' }],
  extensions: [],
  connected: true,
  send: noop,
  scheme: 'dark',
  setScheme: noop,
  settingsPages: [
    { id: 'general', title: 'General' },
    { id: 'engines', title: 'Engines' },
  ],
  openSettings: noop,
  toggleSidebar: noop,
  toggleContext: noop,
  newSpace: noop,
  search: noop,
  inbox: noop,
  openMarketplace: noop,
  setup: noop,
  reportBug: noop,
  requestFeature: noop,
  ...change,
})

const labels = (list: PaletteCommand[]) => list.map((c) => c.label)

test('typing filters by fuzzy match: label start, then a word of it, then other names, then letters in order', () => {
  const all = appCommands(context())
  expect(labels(rankCommands(all, 'git').rest)[0]).toBe('Show Git')
  expect(labels(rankCommands(all, 'memory').rest)).toEqual(['Show Memory'])
  // A word it's known by but doesn't say: "preferences" finds Settings.
  expect(labels(rankCommands(all, 'preferences').rest)).toContain('Open Settings')
  expect(labels(rankCommands(all, 'inbox').rest)[0]).toBe('Open Home')
  // Letters in order: "lsdb" is in "Show or hide the left sidebar".
  expect(labels(rankCommands(all, 'lft sdbr').rest)[0]).toBe('Show or hide the left sidebar')
  expect(rankCommands(all, 'zzqx').rest).toEqual([])
  // Letters scattered through a word don't count: "git" isn't in "Engines settings". The git extension's own command is.
  expect(labels(rankCommands(all, 'git').rest)).toEqual(['Show Git', 'Fetch from remote'])
  expect(commandScore({ label: 'Dark theme', group: 'View' }, 'dark')).toBeGreaterThan(commandScore({ label: 'Show or hide the dark', group: 'View' }, 'dark')!)
})

test('the list is built from what the chat has: its panels, its extensions’ commands, and no chat things without one', () => {
  const all = labels(appCommands(context()))
  expect(all).toEqual(expect.arrayContaining(['Show Git', 'Show Memory', 'Open Notes', 'Fetch from remote', 'Show folders and files', 'Engines settings', 'Light theme']))
  const none = labels(appCommands(context({ chatId: undefined, panels: [], newSpace: undefined })))
  expect(none).not.toContain('Show folders and files')
  expect(none).not.toContain('Show or hide the right sidebar')
  expect(none).not.toContain('New space')
  expect(none).not.toContain('Fetch from remote')
})

test('help and docs find Kothar’s docs, which open in the browser, at the address the Mac app’s Help menu opens', () => {
  const opened = vi.spyOn(window, 'open').mockReturnValue(null)
  const all = appCommands(context())
  for (const typed of ['help', 'docs', 'documentation']) expect(labels(rankCommands(all, typed).rest)[0]).toBe('Kothar docs ↗')
  all.find((c) => c.id === 'docs')!.run()
  expect(opened).toHaveBeenCalledWith(DOCS_URL, '_blank', 'noopener,noreferrer')
  opened.mockRestore()
  const menu = readFileSync(join(import.meta.dirname, '../../desktop/src/main.ts'), 'utf8')
  expect(menu).toContain(`{ label: 'Kothar docs', click: () => void shell.openExternal('${DOCS_URL}') }`)
})

test('recently run commands come first when nothing is typed', () => {
  localStorage.clear()
  rememberCommand('scheme:light')
  rememberCommand('panel:extension:git/changes')
  expect(recentCommands()).toEqual(['panel:extension:git/changes', 'scheme:light'])
  const ranked = rankCommands(appCommands(context()), '', recentCommands())
  expect(labels(ranked.recent)).toEqual(['Show Git', 'Light theme'])
  expect(labels(ranked.rest)).not.toContain('Show Git')
})

test('⌘P is the command palette, remappable, and no other action has it', () => {
  localStorage.clear()
  reloadShortcuts()
  const action = shortcutActions().find((a) => a.id === 'commandPalette')
  expect(action).toMatchObject({ defaultKeys: 'Mod+P', menu: true })
  expect(conflictsOf('commandPalette', 'Mod+P')).toEqual([])
  const press = { key: 'p', code: 'KeyP', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }
  expect(actionFor(press, { commandPalette: noop, search: noop }, bindings(), true)).toBe('commandPalette')
})

let root: Root
let container: HTMLElement
beforeEach(() => {
  localStorage.clear()
  openPopup(null)
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function render(commands: PaletteCommand[], closed: number[], searchSettings?: (q: string) => PaletteCommand[]) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <CommandPalette open close={() => closed.push(1)} commands={commands} searchSettings={searchSettings} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const input = () => document.querySelector('input[aria-label="Commands"]') as HTMLInputElement
const options = () => [...document.querySelectorAll('#command-results [role="option"]')]
const key = (k: string) => act(() => void input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })))
const type = (value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setter.call(input(), value)
    input().dispatchEvent(new Event('input', { bubbles: true }))
  })
}

test('typing a panel’s name and Enter shows that panel in its sidebar, which opens, and closes the palette', () => {
  const opened: string[] = []
  setSideOpener((side) => opened.push(side))
  const closed: number[] = []
  render(appCommands(context()), closed)
  expect(document.activeElement).toBe(input())
  type('git')
  expect(options()[0]!.textContent).toContain('Show Git')
  key('Enter')
  expect(localStorage.getItem('kothar.panelTab')).toBe('extension:git/changes')
  expect(opened).toEqual(['right'])
  expect(closed).toHaveLength(1)
  expect(recentCommands()[0]).toBe('panel:extension:git/changes')
})

test('a popup panel opens as its launcher opens it', () => {
  render(appCommands(context()), [])
  type('notes')
  key('Enter')
  expect(currentPopup()).toBe('extension:notes/notes')
})

test('arrows move and wrap; an extension’s command goes to the core for the open chat', () => {
  const sent: ClientMessage[] = []
  render(appCommands(context({ send: (m) => sent.push(m) })), [])
  type('fetch')
  expect(options()).toHaveLength(1)
  key('ArrowDown')
  expect(options()[0]!.getAttribute('aria-selected')).toBe('true')
  key('Enter')
  expect(sent).toEqual([{ type: 'extension.command', chatId: 'c1', extension: 'git', command: 'fetch' }])
})

test('settings found for the query follow the commands, under Settings; nothing matching says so', () => {
  const found: string[] = []
  const setting = { id: 'setting:x', label: 'Largest attachment', group: 'Settings', detail: 'General', run: () => found.push('x') }
  render(appCommands(context()), [], (q) => (q.includes('attach') ? [setting] : []))
  type('attach')
  expect(document.body.textContent).toContain('Settings')
  expect(options().at(-1)!.textContent).toContain('Largest attachment')
  key('ArrowUp')
  key('Enter')
  expect(found).toEqual(['x'])
  type('zzqx')
  expect(document.body.textContent).toContain('No commands match')
})

test('Open Skills and Open MCP servers are their own commands, so they open whether or not the Marketplace is on', () => {
  const opened: string[] = []
  const all = appCommands(context({ openSkills: () => opened.push('skill'), openTools: () => opened.push('tool') }))
  expect(labels(all)).toEqual(expect.arrayContaining(['Open Marketplace', 'Open Skills', 'Open MCP servers']))
  all.find((c) => c.label === 'Open Skills')!.run()
  all.find((c) => c.label === 'Open MCP servers')!.run()
  expect(opened).toEqual(['skill', 'tool'])
})

test('the listbox holds only options: group headings and the empty line are presentation, not list items', () => {
  render(appCommands(context()), [])
  const list = document.getElementById('command-results')!
  expect(list.getAttribute('role')).toBe('listbox')
  // A plain list item in a listbox hides its options from screen readers (axe's aria-required-children).
  expect(list.querySelectorAll(':scope > li:not([role])')).toHaveLength(0)
  expect([...list.querySelectorAll('[role="presentation"]')].map((h) => h.textContent)).toContain('General')
  type('zzzz no such command')
  expect([...list.querySelectorAll(':scope > li')].map((c) => [c.getAttribute('role'), c.textContent])).toEqual([['presentation', 'No commands match']])
})
