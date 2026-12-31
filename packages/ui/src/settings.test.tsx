// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  EXTENSION_USE_TAGS,
  PERMISSION_DEFAULTS,
  PERMISSION_SWITCHES,
  type ClientMessage,
  type EngineInfo,
  type ModelLists,
  type ExtensionInfo,
  type SetupState,
  type PromptInfo,
  type WorkersSettings,
  type WorkFolder,
} from '@kothar/core/shared'
import type { ExtensionSetting } from '@kothar/extension-api'
import { serverFrames } from './connection.ts'
import { PERMISSIONS } from './context-panel.tsx'
import { SettingsDialog, type SettingsPage } from './settings.tsx'
import { SPACES_SEE_HINT, WorkFolderDialog } from './settings/work-folder.tsx'
import { LIMIT_HINT, PICK_MODELS_HINT } from './settings/workers.tsx'
import { settingAnchor } from './settings/search.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement

beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const workFolder: WorkFolder = { defaultPath: '/garage/work', canSandbox: true }

function render(props: Partial<Parameters<typeof WorkFolderDialog>[0]> = {}, sent: ClientMessage[] = []) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <WorkFolderDialog
              open
              workFolder={workFolder}
              connected
              send={(m) => void (m.type !== 'toolCost.get' && sent.push(m))}
              toasts={[]}
              {...props}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  return sent
}

const dialog = () => document.querySelector('[role="dialog"]') as HTMLElement
const button = (name: string) =>
  [...dialog().querySelectorAll('button')].find((b) => b.textContent === name) as HTMLButtonElement | undefined
const type = (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

test('on first run it opens with the default filled in, takes a typed folder instead, and has no way out but choosing', () => {
  const sent = render()
  expect(dialog().textContent).toContain('Choose a work folder')
  expect(dialog().querySelector('input')!.value).toBe(workFolder.defaultPath)
  expect(button('Use default')).toBeUndefined()
  expect(button('Cancel')).toBeUndefined()
  act(() => button('Use this folder')!.click())
  expect(sent).toEqual([{ type: 'workFolder.set', path: workFolder.defaultPath }])

  type(dialog().querySelector('input')!, ' /elsewhere/work ')
  act(() => button('Use this folder')!.click())
  expect(sent.at(-1)).toEqual({ type: 'workFolder.set', path: '/elsewhere/work' })
  act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(dialog()).not.toBeNull()
})

test('shows a refusal that arrives after choosing, and picks with the desktop picker when there is one', async () => {
  const toasts = [{ id: 1, message: 'an old error', kind: 'error' as const }]
  const pickFolder = vi.fn(async () => '/picked')
  const sent = render({ toasts, pickFolder })
  act(() => button('Use this folder')!.click())
  expect(dialog().textContent).not.toContain('an old error')
  render({ toasts: [...toasts, { id: 2, message: "/ can't be the work folder", kind: 'error' as const }], pickFolder }, sent)
  expect(dialog().textContent).toContain("/ can't be the work folder")

  await act(async () => button('Choose…')!.click())
  expect(pickFolder).toHaveBeenCalledWith('Choose a work folder')
  expect(sent.at(-1)).toEqual({ type: 'workFolder.set', path: '/picked' })
})

function renderSettings(
  workFolder: WorkFolder,
  sent: ClientMessage[] = [],
  more: { page?: SettingsPage; workers?: WorkersSettings; corePrompts?: PromptInfo[]; close?: () => void } = {},
) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <SettingsDialog
              open
              page={more.page ?? 'work'}
              workers={more.workers}
              corePrompts={more.corePrompts}
              openPage={() => {}}
              close={more.close ?? (() => {})}
              engines={[]}
              accounts={[]}
              extensions={[]}
              modelLists={{ chat: [], planning: [], searching: [], workers: [] }}
              workFolder={workFolder}
              chooseWorkFolder={() => {}}
              connected
              send={(m) => void (m.type !== 'toolCost.get' && sent.push(m))}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  return sent
}

test('Settings → Subagents: agents’ switch, the limit for every child, and the instructions as an editable prompt', () => {
  const workers: WorkersSettings = {
    start: true,
    ownCheckouts: true,
    pickModels: false,
    limit: 4,
    instructions: { id: 'instructions', label: 'When to start subagents', where: 'instructions', default: 'Delegate.', text: 'Delegate.' },
  }
  const sent = renderSettings(workFolder, [], { page: 'workers', workers })
  // Workers is a section of Agents now; the old page's links land on it.
  expect([...dialog().querySelectorAll('h2')].map((h) => h.textContent)).toContain('Agents')
  expect(dialog().querySelector('section[aria-label="Subagents"]')).not.toBeNull()
  expect(dialog().querySelector('#prompt-workers-instructions')).not.toBeNull()
  act(() => dialog().querySelector<HTMLButtonElement>('button[aria-label="Let agents start subagents"]')!.click())
  // UI-23: one line under the name, the rest behind its ⓘ; a slider of 1 to 10 with a tick at the default (2), as
  // Messages in full has, not a bare number box.
  const limitRow = dialog().querySelector(`[id="${settingAnchor('workers', 'limit')}"]`)!
  expect(limitRow.querySelector('[data-row-hint]')?.textContent).toBe(LIMIT_HINT)
  expect(limitRow.querySelector('[data-row-description]')).toBeNull()
  expect(limitRow.querySelector('input')).toBeNull()
  const limit = limitRow.querySelector<HTMLElement>('[role="slider"][aria-label="How many at once"]')!
  expect([limit.getAttribute('aria-valuemin'), limit.getAttribute('aria-valuemax'), limit.getAttribute('aria-valuenow')]).toEqual(['1', '10', '4'])
  expect(limitRow.querySelector('[data-slider-mark]')).not.toBeNull()
  expect(limitRow.querySelector('[data-slider-value]')!.textContent).toBe('4')
  const key = (el: Element, k: string) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })))
  key(limit, 'ArrowLeft')
  expect(sent).toEqual([
    { type: 'workers.set', start: false },
    { type: 'workers.set', limit: 3 },
  ])
  key(limit, 'Home')
  expect(sent.at(-1)).toEqual({ type: 'workers.set', limit: 1 })
  // An older install's No limit says so in words, at the top of the track; moving it picks a stop.
  const older = renderSettings(workFolder, [], { page: 'workers', workers: { ...workers, limit: -1 } })
  const unlimitedRow = dialog().querySelector(`[id="${settingAnchor('workers', 'limit')}"]`)!
  expect(unlimitedRow.querySelector('[data-slider-value]')!.textContent).toBe('No limit')
  const unlimited = unlimitedRow.querySelector<HTMLElement>('[role="slider"]')!
  expect(unlimited.getAttribute('aria-valuetext')).toBe('No limit')
  key(unlimited, 'End')
  expect(older).toEqual([{ type: 'workers.set', limit: 10 }])
  // Agents pick models: off by default, a switch alone, its explanation in the hint; off with agents' own switch.
  const picking = renderSettings(workFolder, [], { page: 'workers', workers })
  const pickRow = dialog().querySelector(`[id="${settingAnchor('workers', 'models')}"]`)!
  expect(pickRow.querySelector('[data-row-hint]')?.textContent).toBe(PICK_MODELS_HINT)
  const pick = pickRow.querySelector<HTMLButtonElement>('button[aria-label="Agents pick models"]')!
  expect(pick.getAttribute('aria-checked')).toBe('false')
  act(() => pick.click())
  expect(picking).toEqual([{ type: 'workers.set', pickModels: true }])
  renderSettings(workFolder, [], { page: 'workers', workers: { ...workers, start: false } })
  expect(dialog().querySelector<HTMLButtonElement>('button[aria-label="Agents pick models"]')!.disabled).toBe(true)
  // Not an extension any more: it isn't on the extensions page.
  expect([...dialog().querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toContain('Agents')
})

test('Settings → Prompts edits Kothar’s own prompts, each where the Inspector’s Edit link scrolls to', () => {
  const combine: PromptInfo = { id: 'combine', label: 'What you can use', where: 'instructions', default: 'Combine them.', text: 'Combine them.' }
  const sent = renderSettings(workFolder, [], { page: 'prompts', corePrompts: [combine] })
  const box = dialog().querySelector<HTMLElement>('#prompt-kothar-combine')!.querySelector('textarea')!
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  act(() => {
    setter.call(box, 'Mix them.')
    box.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => box.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
  expect(sent).toEqual([{ type: 'corePrompt.set', id: 'combine', text: 'Mix them.' }])
})

test('Settings → Permissions sets the default of each permission every chat follows', () => {
  expect(PERMISSION_SWITCHES).toContain('autoFetch')
  expect(PERMISSIONS.autoFetch.label).toBe('Fetch web pages without asking')
  expect(PERMISSIONS.autoNetworkCommands.label).toBe('Run network commands without asking')
  expect(PERMISSION_DEFAULTS.autoFetch).toBe(true)
  expect(PERMISSION_DEFAULTS.autoNetworkCommands).toBe(false)
  expect(PERMISSIONS.autoEnvCommands.label).toBe('Let commands use .env files without asking')
  expect(PERMISSION_DEFAULTS.autoEnvCommands).toBe(false)
  for (const name of PERMISSION_SWITCHES.filter((name) => name !== 'allowAll')) {
    const toggle = () =>
      dialog().querySelector(`[aria-label="${PERMISSIONS[name].label}"]`) as HTMLButtonElement
    const sent = renderSettings({ ...workFolder, path: '/garage/work' }, [], { page: 'permissions' })
    expect(toggle().getAttribute('aria-checked')).toBe(String(PERMISSION_DEFAULTS[name]))
    act(() => toggle().click())
    expect(sent).toEqual([{ type: 'permission.setDefault', name, enabled: !PERMISSION_DEFAULTS[name] }])
    renderSettings({ ...workFolder, path: '/garage/work', [name]: !PERMISSION_DEFAULTS[name] }, sent, { page: 'permissions' })
    expect(toggle().getAttribute('aria-checked')).toBe(String(!PERMISSION_DEFAULTS[name]))
  }
})

test('Settings → Permissions → Spaces can see each other: one switch, on unless saved off, its description a subtitle', () => {
  const sent = renderSettings({ ...workFolder, path: '/garage/work' }, [], { page: 'permissions' })
  const row = dialog().querySelector(`[id="${settingAnchor('spaces', 'see-each-other')}"]`)!
  expect(row.querySelector('[data-row-hint]')?.textContent).toBe(SPACES_SEE_HINT)
  const toggle = row.querySelector<HTMLButtonElement>('button[aria-label="Spaces can see each other"]')!
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  // One toggle, and no button holds the description.
  expect(row.querySelectorAll('button[role="switch"], button[aria-checked]')).toHaveLength(1)
  act(() => toggle.click())
  expect(sent).toEqual([{ type: 'spacesSeeEachOther.set', on: false }])
  renderSettings({ ...workFolder, path: '/garage/work', spacesApart: true }, sent, { page: 'permissions' })
  const off = dialog().querySelector<HTMLButtonElement>('button[aria-label="Spaces can see each other"]')!
  expect(off.getAttribute('aria-checked')).toBe('false')
  act(() => off.click())
  expect(sent.at(-1)).toEqual({ type: 'spacesSeeEachOther.set', on: true })
})

test('Settings → Permissions folds the other permission defaults away while Allow all is on', () => {
  const shown = () => PERMISSION_SWITCHES.filter((name) => dialog().querySelector(`[aria-label="${PERMISSIONS[name].label}"]`))
  renderSettings({ ...workFolder, path: '/garage/work', allowAll: true }, [], { page: 'permissions' })
  expect(shown()).toEqual(['allowAll'])
  expect(dialog().textContent).toContain('kept for when you turn Allow all off')
  expect(dialog().querySelector('[aria-label="Allowed SSH hosts"]')).toBeNull()
  renderSettings({ ...workFolder, path: '/garage/work', allowAll: false }, [], { page: 'permissions' })
  expect(shown()).toEqual(PERMISSION_SWITCHES)
  expect(dialog().querySelector('[aria-label="Allowed SSH hosts"]')).not.toBeNull()
})

test('Settings → Permissions adds and removes the allowed SSH hosts every chat follows', () => {
  const sent = renderSettings({ ...workFolder, path: '/garage/work' }, [], { page: 'permissions' })
  expect(dialog().querySelector('[aria-label="Allowed SSH hosts"]')!.textContent).toContain('None.')
  type(dialog().querySelector('input[aria-label="SSH host"]') as HTMLInputElement, 'build.example.com')
  act(() => button('Add')!.click())
  expect(sent).toEqual([{ type: 'permission.setSshHosts', hosts: [{ host: 'build.example.com' }] }])
  renderSettings({ ...workFolder, path: '/garage/work', sshHosts: [{ host: 'build.example.com' }] }, sent, { page: 'permissions' })
  act(() => (dialog().querySelector('button[aria-label="Remove build.example.com"]') as HTMLButtonElement).click())
  expect(sent.at(-1)).toEqual({ type: 'permission.setSshHosts', hosts: [] })
})

test('Settings → General picks the terminal Open in Terminal uses, where there is a choice', () => {
  const terminals = [
    { id: 'terminal', name: 'Terminal' },
    { id: 'ghostty', name: 'Ghostty' },
  ]
  const select = () => dialog().querySelector<HTMLButtonElement>('button[aria-label="Terminal"]')
  renderSettings(workFolder)
  expect(select()).toBeNull()
  const sent = renderSettings({ ...workFolder, terminals })
  expect(select()!.textContent).toBe('Automatic')
  act(() => select()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  const options = [...document.querySelectorAll('[role="option"]')]
  expect(options.map((o) => o.textContent?.replace('✓', ''))).toEqual(['Automatic', 'Terminal', 'Ghostty'])
  const ghostty = options.find((o) => o.textContent?.endsWith('Ghostty'))!
  act(() => ghostty.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(sent).toEqual([{ type: 'terminal.set', terminal: 'ghostty' }])
  renderSettings({ ...workFolder, terminals, terminal: 'ghostty' })
  expect(select()!.textContent).toBe('Ghostty')
})

test('Settings → General → Open files with picks what code and text files open with, as before', () => {
  const editors = [{ id: 'vscode', name: 'Visual Studio Code' }]
  const select = () => dialog().querySelector<HTMLButtonElement>('button[aria-label="Code and text files"]')!
  const sent = renderSettings({ ...workFolder, editors })
  expect(select().textContent).toBe('Default app')
  // The rows say what other files open with now: no line for it.
  expect(dialog().textContent).not.toContain('Other files, like PDFs and pictures, open in their default app.')
  act(() => select().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  const options = [...document.querySelectorAll('[role="option"]')]
  expect(options.map((o) => o.textContent?.replace('✓', ''))).toEqual(['Default app', 'Visual Studio Code', 'Terminal', 'Custom command'])
  const terminal = options.find((o) => o.textContent?.endsWith('Terminal'))!
  act(() => terminal.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(sent).toEqual([{ type: 'editor.set', editor: 'terminal' }])
  // An earlier pick from before the split carries over.
  renderSettings({ ...workFolder, editors, editor: 'vscode' })
  expect(select().textContent).toBe('Visual Studio Code')
})

const pickIn = (label: string, option: string) => {
  const trigger = dialog().querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
  act(() => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  const options = [...document.querySelectorAll('[role="option"]')]
  const names = options.map((o) => o.textContent?.replace('✓', ''))
  const row = options.find((o) => o.textContent?.replace('✓', '') === option)
  if (row) act(() => row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  return names
}

test('Settings → General → Open files with has a row each for PDFs, Pictures and Everything else, on the default app', () => {
  const sent: ClientMessage[] = []
  renderSettings(
    {
      ...workFolder,
      chooseApp: true,
      openWith: { image: '/Applications/Acorn.app' },
      openWithApps: { pdf: [{ path: '/System/Applications/Preview.app', name: 'Preview' }, { path: '/Applications/Skim.app', name: 'Skim' }] },
    },
    sent,
  )
  const rows = [...dialog().querySelectorAll('#section-open-files-with [data-row-name]')].map((n) => n.firstChild?.textContent)
  expect(rows).toEqual(['Code and text', 'PDFs', 'Pictures', 'Everything else'])
  const face = (label: string) => dialog().querySelector(`button[aria-label="${label}"]`)!.textContent
  expect([face('PDFs'), face('Pictures'), face('Everything else')]).toEqual(['Default app', 'Acorn', 'Default app'])
  // Only the apps macOS lists for the type, then Other app….
  expect(pickIn('PDFs', 'Skim')).toEqual(['Default app', 'Preview', 'Skim', 'Other app…'])
  // An app picked with Other app… shows by name though macOS didn't list it.
  expect(pickIn('Pictures', 'Other app…')).toEqual(['Default app', 'Acorn', 'Other app…'])
  expect(pickIn('Everything else', 'Default app')).toEqual(['Default app', 'Other app…'])
  expect(sent).toEqual([
    { type: 'openWith.set', row: 'pdf', app: '/Applications/Skim.app' },
    { type: 'openWith.choose', row: 'image' },
  ])
  // Off macOS there's no chooser: the default app only.
  renderSettings({ ...workFolder })
  expect(pickIn('PDFs', 'Default app')).toEqual(['Default app'])
})

test('Settings → General → Open files with adds a row for a file type in place, renames it in place, and removes it from its ⋯', () => {
  const sent: ClientMessage[] = []
  const shown: WorkFolder = { ...workFolder, chooseApp: true, openWith: { types: { '.md': '/Applications/Obsidian.app' } }, openWithApps: { '.md': [{ path: '/Applications/Obsidian.app', name: 'Obsidian' }] } }
  renderSettings(shown, sent)
  expect(dialog().querySelector('button[aria-label="Open .md files with"]')!.textContent).toBe('Obsidian')
  // Add a file type: a field where the button was, no dialog.
  act(() => dialog().querySelector<HTMLButtonElement>('[data-open-with-add]')!.click())
  const field = dialog().querySelector<HTMLInputElement>('input[aria-label="New file type"]')!
  // As tall as every other field, not as a name renamed in its row.
  expect(field.className).toContain('min-h-control')
  expect(document.activeElement).toBe(field)
  expect(field.placeholder).toBe('.md')
  type(field, 'csv')
  act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(sent).toEqual([{ type: 'openWith.add', ext: 'csv' }])
  expect(dialog().querySelector('[data-open-with-add]')).not.toBeNull()
  // Esc leaves without adding.
  act(() => dialog().querySelector<HTMLButtonElement>('[data-open-with-add]')!.click())
  act(() => dialog().querySelector('input[aria-label="New file type"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(sent).toHaveLength(1)
  // Its ⋯ opens the shared Actions list: Rename and Remove.
  const entries = () => {
    act(() => dialog().querySelector<HTMLElement>('[aria-label="More for .md"]')!.click())
    return [...document.querySelectorAll<HTMLElement>('[role="option"]')]
  }
  const list = entries()
  expect(list.map((o) => o.textContent)).toEqual(['Rename', 'Remove'])
  act(() => list[0]!.click())
  const rename = dialog().querySelector<HTMLInputElement>('input[aria-label="Rename .md"]')!
  type(rename, '.markdown')
  act(() => rename.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  // As the core sends it again, the row is back under its name; Remove is last, in red.
  renderSettings(shown, sent)
  const remove = entries()[1]!
  expect(remove.dataset.danger).toBe('true')
  act(() => remove.click())
  expect(sent.slice(1)).toEqual([
    { type: 'openWith.rename', from: '.md', to: '.markdown' },
    { type: 'openWith.remove', ext: '.md' },
  ])
})

test('Esc while a name is typed in place puts the name back and leaves Settings open; the next Esc closes it', () => {
  const close = vi.fn()
  const esc = () => act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  renderSettings(workFolder, [], { page: 'phone', close })
  act(() => serverFrames.listeners.forEach((l) => l({ type: 'access.phone', on: false, devices: [{ id: 'd1', name: 'iPhone', createdAt: 1, lastSeenAt: null }] } as never)))
  const name = () => dialog().querySelector<HTMLElement>('[data-device-name="d1"]')
  act(() => void name()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true })))
  type(dialog().querySelector('[data-name-field]')!, 'gone')
  esc()
  expect(name()!.textContent).toBe('iPhone')
  expect(document.activeElement).toBe(name())
  expect(close).not.toHaveBeenCalled()
  esc()
  expect(close).toHaveBeenCalledTimes(1)
})

test('Settings → General picks where agents edit git folders, in the folder or on a separate branch', () => {
  const select = () => dialog().querySelector<HTMLButtonElement>('button[aria-label="Where agents edit"]')!
  // An older core sends none: it always checks git folders out.
  renderSettings(workFolder)
  expect(select().textContent).toBe('On a separate branch')
  const sent = renderSettings({ ...workFolder, gitMode: 'folder' })
  expect(select().textContent).toBe('In the folder')
  act(() => select().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  const options = [...document.querySelectorAll('[role="option"]')]
  expect(options.map((o) => o.textContent?.replace('✓', ''))).toEqual(['In the folder', 'On a separate branch'])
  const branch = options.find((o) => o.textContent?.endsWith('On a separate branch'))!
  act(() => branch.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(sent).toEqual([{ type: 'gitMode.set', mode: 'worktree' }])
})

test('Settings → General sets the largest attachment, 200 MB by default, or no limit', () => {
  const select = () => dialog().querySelector<HTMLButtonElement>('button[aria-label="Largest attachment"]')!
  const sent = renderSettings(workFolder)
  expect(select().textContent).toBe('200 MB (default)')
  act(() => select().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  const options = [...document.querySelectorAll('[role="option"]')]
  expect(options.map((o) => o.textContent?.replace('✓', ''))).toEqual([
    '25 MB',
    '100 MB',
    '200 MB (default)',
    '500 MB',
    '1 GB',
    'No limit',
  ])
  const none = options.find((o) => o.textContent?.endsWith('No limit'))!
  act(() => none.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(sent).toEqual([{ type: 'attachmentLimit.set', bytes: 0 }])
  renderSettings({ ...workFolder, attachmentLimit: 0 })
  expect(select().textContent).toBe('No limit')
  // A size saved by hand shows as it is.
  renderSettings({ ...workFolder, attachmentLimit: 50_000_000 })
  expect(select().textContent).toBe('50 MB')
})

test('Settings has no Instructions page: the global AGENTS.md is edited in the Context panel', () => {
  renderSettings(workFolder)
  const tabs = [...dialog().querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)
  expect(tabs).toContain('General')
  expect(tabs).not.toContain('Instructions')
})

test('from Settings it starts at the current folder and can be cancelled', () => {
  const close = vi.fn()
  render({ workFolder: { ...workFolder, path: '/current/work' }, close })
  expect(dialog().querySelector('input')!.value).toBe('/current/work')
  act(() => button('Cancel')!.click())
  expect(close).toHaveBeenCalled()
})

const setupExtension = (enabled: boolean, setup: Omit<SetupState, 'description'>, settings: ExtensionSetting[] = []): ExtensionInfo => ({
  id: 'viewer',
  name: 'Viewer',
  description: 'Browse the web.',
  enabled,
  settings,
  values: {},
  setup: { description: 'Downloads a viewer.', ...setup },
})

function renderExtensions(extensions: ExtensionInfo[], page: SettingsPage, sent: ClientMessage[] = []) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <SettingsDialog
              open
              page={page}
              openPage={() => {}}
              close={() => {}}
              engines={[]}
              accounts={[]}
              extensions={extensions}
              modelLists={{ chat: [], planning: [], searching: [], workers: [] }}
              workFolder={workFolder}
              chooseWorkFolder={() => {}}
              communityExtensions
              connected
              send={(m) => void (m.type !== 'toolCost.get' && sent.push(m))}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  return sent
}

// Extensions lists only what's installed from the Marketplace: a fixture becomes one of those, with community
// extensions on, to test an extension's row and page.
const market = (extension: ExtensionInfo): ExtensionInfo => ({
  ...extension,
  community: { version: '1.0.0', author: 'Someone', uses: [], source: 'marketplace' },
})

test("an extension that didn't load is listed off, its switch disabled and the reason under it", () => {
  const loadError = "@playwright/mcp isn't installed. Run npm install in the Kothar folder, then restart Kothar."
  const broken: ExtensionInfo = { id: 'viewer', name: 'viewer', description: '', enabled: false, settings: [], values: {}, loadError }
  const sent = renderExtensions([market(broken)], 'extension:viewer')
  expect(dialog().querySelector('[data-installed-row="viewer"]')!.className).toContain('text-faint')
  const toggle = dialog().querySelector('[aria-label="viewer on"]') as HTMLButtonElement
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  expect(toggle.disabled).toBe(true)
  expect(dialog().textContent).toContain(`Couldn't load: ${loadError}`)
  act(() => toggle.click())
  expect(sent).toEqual([])
})

test("an extension's page shows its setup, with Install while it is missing, even when it has no settings", () => {
  const sent = renderExtensions([market(setupExtension(true, { status: 'missing', message: 'Viewer not installed' }))], 'extension:viewer')
  expect(dialog().querySelector('h2:not(.sr-only)')!.textContent).toBe('Viewer')
  expect(dialog().textContent).toContain('Viewer not installed')
  act(() => ([...dialog().querySelectorAll('button')].find((b) => b.textContent === 'Install') as HTMLElement).click())
  expect(sent).toEqual([{ type: 'extension.install', extensionId: 'viewer' }])
  renderExtensions([market(setupExtension(true, { status: 'ready', message: 'Viewer installed' }))], 'extension:viewer', sent)
  expect(dialog().textContent).toContain('Viewer installed')
  expect([...dialog().querySelectorAll('button')].some((b) => b.textContent === 'Install')).toBe(false)
})

test("an extension's web addresses are links, in its setup and its settings", () => {
  const url = 'https://chromewebstore.google.com/detail/playwright-extension/abc'
  const token: ExtensionSetting = { key: 'token', label: 'Token', description: `Copy it from ${url}.`, type: 'text', default: '' }
  const extension = setupExtension(true, { status: 'missing' }, [token])
  renderExtensions([{ ...extension, setup: { ...extension.setup!, description: `Add it (${url}), then wait.` } }], 'extension:viewer')
  const links = [...dialog().querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')])
  expect(links).toEqual([
    [url, url],
    [url, url],
  ])
  expect(dialog().textContent).toContain(`Add it (${url}), then wait.`)
})

test("an extension's text setting saves on blur and resets to its default while it differs", () => {
  const notes = { key: 'notes', label: 'Notes', type: 'text', default: 'Be brief.', rows: 3 } satisfies ExtensionSetting
  const notesExtension = (value: string): ExtensionInfo => ({
    id: 'tester',
    name: 'Tester',
    description: 'For tests.',
    enabled: true,
    settings: [notes],
    values: { notes: value },
  })
  const area = () => dialog().querySelector('textarea[aria-label="Notes"]') as HTMLTextAreaElement
  const reset = () => button('Reset to default')
  const edit = (value: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    act(() => {
      setter.call(area(), value)
      area().dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const blur = () => act(() => area().dispatchEvent(new FocusEvent('focusout', { bubbles: true })))

  const sent = renderExtensions([notesExtension(notes.default)], 'extension:tester')
  expect(area().value).toBe(notes.default)
  expect(area().rows).toBe(notes.rows)
  expect(reset()).toBeUndefined()
  blur()
  expect(sent).toEqual([])

  edit('Be thorough.\nCite files.')
  expect(sent).toEqual([])
  expect(reset()).toBeDefined()
  blur()
  expect(sent).toEqual([{ type: 'extension.setValue', extensionId: 'tester', key: 'notes', value: 'Be thorough.\nCite files.' }])

  renderExtensions([notesExtension('Be thorough.\nCite files.')], 'extension:tester', sent)
  act(() => reset()!.click())
  expect(sent.at(-1)).toEqual({ type: 'extension.setValue', extensionId: 'tester', key: 'notes', value: '' })
  expect(area().value).toBe(notes.default)
  renderExtensions([notesExtension(notes.default)], 'extension:tester', sent)
  expect(area().value).toBe(notes.default)
  expect(reset()).toBeUndefined()

  edit('  ')
  blur()
  expect(area().value).toBe(notes.default)
  expect(sent.at(-1)).toEqual({ type: 'extension.setValue', extensionId: 'tester', key: 'notes', value: '' })
})

test('Settings → Models lists each role once across engines, each model with its own thinking level', () => {
  Element.prototype.scrollIntoView = vi.fn()
  const cc: EngineInfo = {
    id: 'claude-code',
    name: 'Claude Code',
    enabled: true,
    installed: true,
    signedIn: true,
    thinking: ['low', 'medium', 'high'],
    defaultThinking: 'medium',
    models: [
      { id: 'opus', label: 'Opus' },
      { id: 'haiku', label: 'Haiku', thinking: [] },
      { id: 'sonnet', label: 'Sonnet', thinking: ['low', 'high'] },
    ],
  }
  const pi: EngineInfo = {
    id: 'pi',
    enabled: true,
    installed: true,
    signedIn: true,
    thinking: ['off', 'low', 'high'],
    models: [{ id: 'p/one', label: 'One' }],
  }
  const lists: ModelLists = {
    chat: [{ engine: 'claude-code', model: 'opus', thinking: 'medium' }],
    planning: [
      { engine: 'claude-code', model: 'opus', thinking: 'high' },
      { engine: 'claude-code', model: 'haiku' },
      { engine: 'pi', model: 'p/one', thinking: 'off' },
    ],
    searching: [],
    workers: [],
    // A list kept for an extension that's off (or gone): saved, but not shown.
    gone: [{ engine: 'pi', model: 'p/one' }],
  }
  // The roles come from the extensions that are on (the core sends an extension's modelRoles only while it runs).
  const roleOf = (id: string, name: string, role: string, label: string) =>
    ({ id, name, description: '', enabled: true, settings: [], values: {}, modelRoles: [{ id: role, label, description: `${label} work.` }] }) satisfies ExtensionInfo
  const extensions = [roleOf('plan', 'Plan', 'planning', 'Planning'), roleOf('deep-research', 'Deep Research', 'searching', 'Searching')]
  const sent: ClientMessage[] = []
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <SettingsDialog
              open
              page="models"
              openPage={() => {}}
              close={() => {}}
              engines={[cc, pi]}
              accounts={[]}
              extensions={extensions}
              modelLists={lists}
              workFolder={workFolder}
              chooseWorkFolder={() => {}}
              connected
              send={(m) => void (m.type !== 'toolCost.get' && sent.push(m))}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  const select = (label: string) => dialog().querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  const open = (label: string) =>
    act(() => select(label)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  const options = () => [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent?.replace('✓', ''))
  const pick = (text: string) => {
    const item = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.endsWith(text))!
    act(() => item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  }

  // One section, not one per engine, and no default anywhere.
  expect(dialog().querySelectorAll('section[aria-label="Models"]')).toHaveLength(1)
  expect(dialog().textContent).not.toMatch(/default/i)
  expect(dialog().querySelector('ol[aria-label="Planning models"]')!.textContent).toContain('One · pi')
  expect(select('Thinking for Opus · Claude Code in Planning')!.textContent).toBe('High')
  expect(select('Thinking for Haiku · Claude Code in Planning')).toBeNull()
  // Empty roles run what Chat does, and the Chat list's only model can't be removed.
  expect(dialog().textContent?.match(/Same as Chat/g)).toHaveLength(2)
  // Kothar's own lists first, then each extension's, and none for a role no extension that's on declares.
  const roleNames = [...dialog().querySelectorAll('button[aria-label^="Add a "]')].map((b) => b.getAttribute('aria-label'))
  expect(roleNames).toEqual(['Add a Chat model', 'Add a Subagents model', 'Add a Planning model', 'Add a Searching model'])
  expect(dialog().textContent).toContain('From Plan')
  expect(dialog().querySelector('ol[aria-label="Chat models"] [aria-label^="Remove"]')).toBeNull()
  expect(dialog().querySelector('ol[aria-label="Planning models"] [aria-label^="Remove"]')).toBeTruthy()

  open('Thinking for One · pi in Planning')
  expect(options()).toEqual(['Off', 'Low', 'High'])
  pick('High')
  expect(sent.at(-1)).toEqual({
    type: 'models.setList',
    role: 'planning',
    models: [lists.planning![0], lists.planning![1], { engine: 'pi', model: 'p/one', thinking: 'high' }],
  })

  // Adding a model offers every engine's, grouped; the core gives it the level it runs at.
  open('Add a Searching model')
  // (The picker's groups, not the Settings list's.)
  expect([...document.querySelectorAll('[role="group"]')].filter((g) => !g.closest('[role="tablist"]')).map((g) => g.firstElementChild?.textContent)).toEqual([
    'Claude Code',
    'pi',
  ])
  // Under its engine's heading a row says only the model.
  expect([...document.querySelectorAll('[role="option"]')].map((o) => o.textContent)).not.toContain('Sonnet · Claude Code')
  pick('Sonnet')
  expect(sent.at(-1)).toEqual({
    type: 'models.setList',
    role: 'searching',
    models: [{ engine: 'claude-code', model: 'sonnet' }],
  })
})

test("Settings' scrolling nav and page keep their scrollbars inset, the page's below the close button", () => {
  renderSettings(workFolder)
  const nav = dialog().querySelector('[data-settings-nav]')!
  const page = dialog().querySelector('[role="tabpanel"]')!
  expect(nav.classList).toContain('scroll-inset')
  expect(page.classList).toContain('scroll-inset')
  expect(page.className).toContain('[--scroll-top:48px]')
})

test('a number setting with an empty value shows an empty box with its placeholder; clearing the box saves that value', () => {
  const cap = { key: 'cap', label: 'Subagents per research', type: 'number', default: 0, min: 1, max: 20, integer: true, empty: { value: 0, placeholder: 'Depth default' } } satisfies ExtensionSetting
  const withValue = (value: number): ExtensionInfo => ({ id: 'capped', name: 'Capped', description: '', enabled: true, settings: [cap], values: { cap: value } })
  const box = () => dialog().querySelector('input[aria-label="Subagents per research"]') as HTMLInputElement
  const edit = (value: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      setter.call(box(), value)
      box().dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const blur = () => act(() => box().dispatchEvent(new FocusEvent('focusout', { bubbles: true })))

  const sent = renderExtensions([withValue(0)], 'extension:capped')
  expect(box().value).toBe('')
  expect(box().placeholder).toBe('Depth default')
  blur()
  expect(sent).toEqual([])

  edit('8')
  blur()
  expect(sent).toEqual([{ type: 'extension.setValue', extensionId: 'capped', key: 'cap', value: 8 }])

  renderExtensions([withValue(8)], 'extension:capped', sent)
  expect(box().value).toBe('8')
  edit('')
  blur()
  expect(sent.at(-1)).toEqual({ type: 'extension.setValue', extensionId: 'capped', key: 'cap', value: 0 })

  // Out of range goes back to what's saved, and nothing is sent.
  renderExtensions([withValue(8)], 'extension:capped', sent)
  const count = sent.length
  edit('40')
  blur()
  expect(sent).toHaveLength(count)
  expect(box().value).toBe('8')
})

test('an installed extension with settings gets a page: the header, its switch and what it uses', () => {
  const plain: ExtensionInfo = { id: 'plain', name: 'Plain', description: 'Does one quiet thing.', enabled: true, settings: [], values: {} }
  const setting = { key: 'n', label: 'Count', type: 'number', default: 1 } satisfies ExtensionSetting
  const sent = renderExtensions([market({ ...plain, settings: [setting], values: { n: 1 } })], 'extension:plain')
  expect(dialog().querySelector('h2:not(.sr-only)')!.textContent).toBe('Plain')
  const text = dialog().textContent
  expect(text).toContain('Does one quiet thing.')
  expect(text).toContain('Community extension · 1.0.0 by Someone')
  expect(text).toContain('Asks for')
  expect(dialog().querySelector('input[aria-label="Count"]')).not.toBeNull()
  const toggle = dialog().querySelector('[aria-label="Plain on"]') as HTMLButtonElement
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  act(() => toggle.click())
  expect(sent).toEqual([{ type: 'extension.setEnabled', extensionId: 'plain', enabled: false }])
})

test("a part of Kothar's page leaves out What it does: built-ins ship with the app, so there's nothing to vet", () => {
  const setting = { key: 'n', label: 'Count', type: 'number', default: 1 } satisfies ExtensionSetting
  const mcp: ExtensionInfo = { id: 'mcp', name: 'MCP servers', description: 'Tools.', enabled: true, settings: [setting], values: { n: 1 }, uses: ['tools', 'permissions'] }
  renderExtensions([mcp], 'extension:mcp')
  expect(dialog().querySelector('[data-tags]')).toBeNull()
  expect(dialog().textContent).not.toContain('What it does')
  expect(dialog().textContent).not.toContain(EXTENSION_USE_TAGS.permissions)
})

test('an extension with docs links to them beside its kind on its page, never on its row', () => {
  const docs = 'https://kothar.sh/docs/memory/'
  const setting = { key: 'n', label: 'Count', type: 'number', default: 1 } satisfies ExtensionSetting
  const paged: ExtensionInfo = { id: 'paged', name: 'Paged', description: 'Has a page.', docs, enabled: true, settings: [setting], values: { n: 1 } }
  renderExtensions([market(paged)], 'extension:paged')
  const link = dialog().querySelector('[data-testid="extension-kind"] a') as HTMLAnchorElement
  expect(link.textContent).toBe('Learn more ↗')
  expect(link.href).toBe(docs)
  expect(link.target).toBe('_blank')
  expect(link.rel).toBe('noopener noreferrer')
  expect(link.getAttribute('aria-label')).toBe('Learn more about Paged, opens in your browser')
  expect(dialog().querySelector('[data-testid="extension-kind"]')!.textContent).toBe('Community extension · 1.0.0 by Someone · Learn more ↗')

  // One with nothing to set has a page too, with the link there.
  const plain: ExtensionInfo = { id: 'plain', name: 'Plain', description: 'Nothing to set.', docs, enabled: true, settings: [], values: {} }
  renderExtensions([market(plain)], 'extension:plain')
  expect((dialog().querySelector('[data-testid="extension-docs"]') as HTMLAnchorElement).href).toBe(docs)

  // None set, no link.
  renderExtensions([market({ ...paged, docs: undefined })], 'extension:paged')
  expect(dialog().querySelector('[data-testid="extension-docs"]')).toBeNull()
  expect(dialog().querySelector('[data-testid="extension-kind"]')!.textContent).toBe('Community extension · 1.0.0 by Someone')
})

test('a setting that needs an extension that is off is greyed out and says which; so is an extension that requires one', () => {
  const shown = { key: 'shown', label: 'Show as subagents', type: 'boolean', default: false, requires: 'workers' } satisfies ExtensionSetting
  const depth = { key: 'depth', label: 'Depth', type: 'number', default: 1 } satisfies ExtensionSetting
  const extension: ExtensionInfo = {
    id: 'research',
    name: 'Research',
    description: '',
    enabled: true,
    settings: [shown, depth],
    values: { shown: false, depth: 1 },
    blockedSettings: { shown: 'Needs the Subagents extension' },
  }
  renderExtensions([market(extension)], 'extension:research')
  const toggle = dialog().querySelector('[aria-label="Show as subagents"]') as HTMLButtonElement
  expect(toggle.disabled).toBe(true)
  expect([...dialog().querySelectorAll('[data-testid="extension-blocked"]')].map((e) => e.textContent)).toEqual(['Needs the Subagents extension'])
  expect((dialog().querySelector('input[aria-label="Depth"]') as HTMLInputElement).disabled).toBe(false)

  renderExtensions([market({ ...extension, enabled: false, blocked: 'Needs the Subagents extension', blockedSettings: undefined })], 'extension:research')
  const main = dialog().querySelector('[aria-label="Research on"]') as HTMLButtonElement
  expect(main.disabled).toBe(true)
  expect(dialog().textContent).toContain('Needs the Subagents extension')
})

test('an on extension that still needs something says so on its page; off, it says nothing', () => {
  const browser: ExtensionInfo = {
    id: 'viewer',
    name: 'Viewer',
    description: 'Agents browse in your own Chrome.',
    enabled: true,
    settings: [],
    values: {},
    settingsView: { view: { type: 'text', text: 'Load unpacked' } },
    needs: 'Needs the Chrome extension',
  }
  const needs = () => [...dialog().querySelectorAll('[data-testid="extension-needs"]')].map((e) => e.textContent)
  renderExtensions([market(browser)], 'extension:viewer')
  expect(needs()).toEqual(['Needs the Chrome extension'])
  renderExtensions([market({ ...browser, enabled: false })], 'extension:viewer')
  expect(needs()).toEqual([])
  renderExtensions([market({ ...browser, needs: undefined })], 'extension:viewer')
  expect(needs()).toEqual([])
})

test("an off extension with settings keeps its page, saying to turn it on, and its settings stay hidden", () => {
  const setting = { key: 'n', label: 'Count', type: 'number', default: 1 } satisfies ExtensionSetting
  renderExtensions([{ id: 'off', name: 'Offish', description: '', enabled: false, settings: [setting], values: { n: 1 } }], 'extension:off')
  expect(dialog().textContent).toContain('Turn Offish on to change its settings.')
  expect(dialog().querySelector('input[aria-label="Count"]')).toBeNull()
})

test('a community extension with settings gets a page too, with its version and author, while community extensions are on', () => {
  const community: ExtensionInfo = {
    id: 'counter',
    name: 'Counter',
    description: 'Counts words.',
    enabled: true,
    settings: [{ key: 'size', label: 'Size', type: 'number', default: 2 }],
    values: { size: 2 },
    community: { version: '1.2.0', author: 'Someone', uses: ['events'], source: 'marketplace' },
  }
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <SettingsDialog
              open
              page="extension:counter"
              openPage={() => {}}
              close={() => {}}
              engines={[]}
              accounts={[]}
              extensions={[community]}
              communityExtensions
              modelLists={{ chat: [], planning: [], searching: [], workers: [] }}
              workFolder={workFolder}
              chooseWorkFolder={() => {}}
              connected
              send={() => {}}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  const text = dialog().textContent
  expect(text).toContain('Community extension · 1.2.0 by Someone')
  expect(text).toContain('Asks for')
  expect(dialog().querySelector('input[aria-label="Size"]')).not.toBeNull()
})

test('an extension with only prompts gets a page with its Prompts: edit, Reset to default, and the Edited and Updated default badges', () => {
  const prompt = (text: string, more: object = {}) => ({
    id: 'rule',
    label: 'When to act',
    where: 'instructions' as const,
    default: 'Only when asked.',
    text,
    ...more,
  })
  const withPrompts = (text: string, more: object = {}): ExtensionInfo => ({
    id: 'quiet',
    name: 'Quiet',
    description: '',
    enabled: true,
    settings: [],
    values: {},
    prompts: [prompt(text, more)],
    fixedInstructions: true,
  })
  const area = () => dialog().querySelector('textarea[aria-label="When to act"]') as HTMLTextAreaElement
  const sent = renderExtensions([market(withPrompts('Only when asked.'))], 'extension:quiet')
  expect(dialog().querySelector('h2:not(.sr-only)')!.textContent).toBe('Quiet')
  expect(dialog().querySelector('#prompt-quiet-rule')).not.toBeNull()
  expect(dialog().textContent).toContain('In every session’s instructions')
  expect(dialog().textContent).toContain('can’t be edited')
  expect(area().value).toBe('Only when asked.')
  expect(button('Reset to default')).toBeUndefined()

  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  act(() => {
    setter.call(area(), 'Whenever useful.')
    area().dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => area().dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
  expect(sent).toEqual([{ type: 'extension.prompt.set', extensionId: 'quiet', promptId: 'rule', text: 'Whenever useful.' }])

  renderExtensions([market(withPrompts('Whenever useful.', { edited: true, updatedDefault: true }))], 'extension:quiet', sent)
  expect(dialog().textContent).toContain('Edited')
  expect(dialog().textContent).toContain('Updated default')
  act(() => button('Reset to default')!.click())
  expect(sent.at(-1)).toEqual({ type: 'extension.prompt.set', extensionId: 'quiet', promptId: 'rule' })
  expect(area().value).toBe('Only when asked.')
})
