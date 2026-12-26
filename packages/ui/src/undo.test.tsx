// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ClientMessage, ContextItem, EngineInfo, EngineToolRow, PromptInfo, SpaceGroup, WorkFolder } from '@kothar/core/shared'
import { FoldersBody } from './chat/folders-body.tsx'
import { confirm, ConfirmDialog, setToastSink, Toasts, type ToastItem, type ToastRequest } from './controls.tsx'
import { EngineToolsSections } from './settings/engine-tools.tsx'
import { EnginesPage } from './settings/engines.tsx'
import { ExtensionSettingRow, PromptRow } from './settings/extensions.tsx'
import { SettingsDialog } from './settings.tsx'
import { searchSettings, settingsIndex } from './settings/search-index.ts'
import { ChatNav } from './sidebar.tsx'
import { SshHostsEditor } from './ssh-hosts.tsx'
import { initialState, reduce, type ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
let sent: ClientMessage[]
let toasts: ToastRequest[]

beforeEach(() => {
  localStorage.clear()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  sent = []
  toasts = []
  setToastSink((toast) => toasts.push(toast))
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  setToastSink()
  vi.useRealTimers()
})

const send = (m: ClientMessage) => void sent.push(m)

function render(node: ReactNode) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            {node}
            <ConfirmDialog />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const buttons = (within: ParentNode = document) => [...within.querySelectorAll<HTMLButtonElement>('button')]
const button = (label: string, within: ParentNode = document) => buttons(within).find((b) => b.textContent === label)
const dialog = () => document.querySelector('[role="alertdialog"]')
const answer = async (label: string) => act(async () => button(label, dialog()!)!.click())
const undo = () => act(() => toasts.at(-1)!.action!.run())

const chat = (change: Partial<ChatView>): ChatView => ({
  id: 'c1',
  name: 'demo',
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
  ...change,
})

describe('Toast', () => {
  const show = (items: ToastItem[], dismiss = vi.fn()) => {
    render(<Toasts toasts={items} dismiss={dismiss} />)
    return dismiss
  }
  const toastEl = () => document.querySelector('[data-kind]') as HTMLElement

  test('only an error wears the red edge; the stack is a live region', () => {
    show([{ id: 1, message: 'Archived “a”', kind: 'info' }])
    expect(toastEl().className).not.toContain('border-l-red')
    expect(document.querySelector('[aria-live="polite"]')!.textContent).toContain('Archived “a”')
    show([{ id: 2, message: 'Broke', kind: 'error' }])
    expect(document.querySelector('[data-kind="error"]')!.className).toContain('border-l-red')
  })

  test('its action runs once and closes it, and the button and Dismiss are 24 px', () => {
    const run = vi.fn()
    const dismiss = show([{ id: 3, message: 'Removed x', kind: 'info', action: { label: 'Undo', run } }])
    expect(button('Undo')!.className).toContain('h-24')
    expect(document.querySelector('[aria-label="Dismiss"]')!.className).toContain('size-24')
    act(() => button('Undo')!.click())
    expect(run).toHaveBeenCalledOnce()
    expect(dismiss).toHaveBeenCalledWith(3)
  })

  test('a toast with an action stays 10 s, and waits while hovered', () => {
    vi.useFakeTimers()
    const dismiss = show([{ id: 4, message: 'Removed x', kind: 'info', action: { label: 'Undo', run: () => {} } }])
    act(() => void vi.advanceTimersByTime(9_000))
    expect(dismiss).not.toHaveBeenCalled()
    act(() => void toastEl().dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    act(() => void vi.advanceTimersByTime(30_000))
    expect(dismiss).not.toHaveBeenCalled()
    act(() => void toastEl().dispatchEvent(new MouseEvent('mouseout', { bubbles: true })))
    act(() => void vi.advanceTimersByTime(2_100))
    expect(dismiss).toHaveBeenCalledWith(4)
  })

  test('a plain info toast goes after 6 s', () => {
    vi.useFakeTimers()
    const dismiss = show([{ id: 5, message: 'Saved', kind: 'info' }])
    act(() => void vi.advanceTimersByTime(6_100))
    expect(dismiss).toHaveBeenCalledWith(5)
  })

  test('the reducer keeps core errors as errors and takes the UI’s toasts with their kind and action', () => {
    const run = () => {}
    let state = reduce(initialState, { type: 'error', message: 'No such chat' })
    state = reduce(state, { type: 'toast', toast: { message: 'Archived', kind: 'info', action: { label: 'Undo', run } } })
    expect(state.toasts).toEqual([
      { id: 1, message: 'No such chat', kind: 'error' },
      { id: 2, message: 'Archived', kind: 'info', action: { label: 'Undo', run } },
    ])
  })
})

test('a danger confirm starts on Cancel, so Enter never confirms', async () => {
  render(null)
  let answered: boolean | undefined
  await act(async () => void confirm({ text: 'Delete it?', ok: 'Delete', danger: true }).then((ok) => (answered = ok)))
  expect(document.activeElement?.textContent).toBe('Cancel')
  await answer('Cancel')
  expect(answered).toBe(false)
  await act(async () => void confirm({ text: 'Restart?', ok: 'Restart' }))
  expect(document.activeElement?.textContent).toBe('Restart')
  await answer('Cancel')
})

test('Esc over a typed new ACP agent asks with Cancel focused, and Esc again keeps the form', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  const close = vi.fn()
  render(
    <SettingsDialog
      open
      page="engines"
      openPage={() => {}}
      close={close}
      engines={[]}
      accounts={[]}
      extensions={[]}
      modelLists={{ chat: [], workers: [] }}
      workFolder={{ defaultPath: '/w', canSandbox: true } as WorkFolder}
      chooseWorkFolder={() => {}}
      connected
      send={send}
    />,
  )
  const esc = (target: Element) =>
    act(() => void target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })))
  const name = () => document.querySelector<HTMLInputElement>('form[aria-label="Add ACP agent"] input')
  act(() => button('Add ACP agent')!.click())
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name()!, 'Reviewer')
    name()!.dispatchEvent(new Event('input', { bubbles: true }))
  })
  esc(name()!)
  await act(async () => {})
  expect(dialog()!.textContent).toContain('Discard this ACP agent?')
  expect(document.activeElement?.textContent).toBe('Cancel')
  esc(document.activeElement!)
  await act(async () => {})
  expect(dialog()).toBeNull()
  expect(name()!.value).toBe('Reviewer')
  expect(close).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
})

describe('the sidebar', () => {
  const WORK: SpaceGroup = { id: 'g1', name: 'Work' }
  const PLAY: SpaceGroup = { id: 'g2', name: 'Play' }
  const A = chat({ id: 'a', name: 'Alpha', order: 1, group: 'g2' })
  const B = chat({ id: 'b', name: 'Beta', order: 0, group: 'g2' })
  const C = chat({ id: 'c', name: 'Gamma', order: 0, workDir: '/Users/me/Library/Kothar/work/c' })
  const W = chat({ id: 'w', name: 'Helper', parentId: 'c', worker: true })
  const nav = (chats: ChatView[]) =>
    render(<ChatNav chats={chats} selectedId="" connected send={send} select={() => {}} askName={() => {}} groups={[WORK, PLAY]} />)
  // A row's ⋯ opens the shared Actions list (menu.tsx MoreMenu); its rows are options.
  const menuOf = (label: string) => act(() => container.querySelector<HTMLButtonElement>(`[aria-label="More for ${label}"]`)!.click())
  const pick = (label: string) =>
    act(() => [...document.querySelectorAll<HTMLElement>('[role="option"]')].findLast((i) => i.textContent === label)!.click())

  test('Delete asks with a danger confirm that names what goes and what stays', async () => {
    nav([C, W])
    menuOf('Gamma')
    await act(async () => pick('Delete…'))
    const text = dialog()!.textContent!
    expect(text).toContain('Delete “Gamma”?')
    expect(text).toContain('its 1 subagent')
    expect(text).toContain("can't be undone")
    // Its work folder by its path from home, each thing said in a paragraph of its own.
    const path = dialog()!.querySelector('[data-path]')!
    expect(path.textContent!.replaceAll('\u200e', '')).toBe('~/Library/Kothar/work/c')
    expect(path.querySelector('[data-path-name]')!.textContent).toBe('c')
    expect(text).not.toContain('/Users/me')
    expect(dialog()!.querySelectorAll('p')).toHaveLength(3)
    expect(text).toContain('Your own folders and files stay on disk.')
    expect(text).toContain('Uncommitted work in its git worktrees is saved on a git branch first')
    // A confirm's destructive answer is filled red (DESIGN.md → Elements today, Dialog answers).
    expect(button('Delete', dialog()!)!.className).toContain('enabled:bg-red')
    await answer('Delete')
    expect(sent.at(-1)).toEqual({ type: 'chat.delete', chatId: 'c' })
  })

  test('Archive shows an Undo that unarchives', () => {
    nav([C])
    menuOf('Gamma')
    pick('Archive')
    expect(sent.at(-1)).toEqual({ type: 'chat.archive', chatId: 'c', archived: true })
    expect(toasts.at(-1)!.message).toBe('Archived “Gamma”')
    undo()
    expect(sent.at(-1)).toEqual({ type: 'chat.archive', chatId: 'c', archived: false })
  })

  test('Delete group shows an Undo that brings it back in its place with its spaces in order', () => {
    nav([A, B, C])
    menuOf('Play')
    pick('Delete group')
    expect(sent.at(-1)).toEqual({ type: 'group.delete', groupId: 'g2' })
    expect(toasts.at(-1)!.message).toBe('Deleted group “Play”')
    undo()
    expect(sent.at(-1)).toEqual({ type: 'group.create', name: 'Play', restore: { id: 'g2', index: 1, chatIds: ['b', 'a'] } })
  })
})

test('removing a folder offers an Undo that restores its place and mode', () => {
  const item = (path: string, more: Partial<ContextItem> = {}): ContextItem => ({
    section: 'folders',
    path,
    from: 'space',
    text: '',
    mode: 'edit',
    ...more,
  })
  const space = chat({ id: 'space', name: 'Space', folders: ['/p/one', '/p/two'] })
  // Remove sits in a row's opened part.
  localStorage.setItem('kothar.contextOpen', JSON.stringify(['/p/one', '/p/two']))
  render(
    <FoldersBody chat={space} items={[item('/p/one'), item('/p/two', { mode: 'readOnly' })]} chats={[space]} readOnly={false} connected send={send} />,
  )
  const remove = container.querySelector<HTMLButtonElement>('[aria-label="Remove /p/two"]')!
  expect(remove.textContent).toBe('Remove')
  act(() => remove.click())
  expect(sent.at(-1)).toEqual({ type: 'context.remove', chatId: 'space', section: 'folders', path: '/p/two' })
  expect(toasts.at(-1)!.message).toBe('Removed two')
  undo()
  expect(sent.at(-1)).toEqual({
    type: 'context.add',
    chatId: 'space',
    section: 'folders',
    path: '/p/two',
    restore: { index: 1, mode: 'readOnly' },
  })
})

test('removing an SSH host offers an Undo that puts it back where it was', () => {
  const hosts = [{ host: 'a.example.com' }, { host: 'b.example.com', key: '~/.ssh/b' }]
  const changes: unknown[] = []
  render(<SshHostsEditor hosts={hosts} disabled={false} onChange={(next) => changes.push(next)} />)
  act(() => container.querySelector<HTMLButtonElement>('[aria-label="Remove b.example.com"]')!.click())
  expect(changes.at(-1)).toEqual([hosts[0]])
  render(<SshHostsEditor hosts={[hosts[0]!]} disabled={false} onChange={(next) => changes.push(next)} />)
  undo()
  expect(changes.at(-1)).toEqual(hosts)
})

describe('resets', () => {
  const prompt: PromptInfo = { id: 'p', label: 'Plan prompt', where: 'instructions', default: 'Default text', text: 'Mine', edited: true }

  test('Reset to default on a prompt offers an Undo that saves the edit again', () => {
    const saved: (string | undefined)[] = []
    render(<PromptRow prompt={prompt} anchor="x" disabled={false} save={(text) => saved.push(text)} />)
    act(() => button('Reset to default')!.click())
    expect(saved).toEqual([undefined])
    expect(toasts.at(-1)!.message).toBe('Plan prompt: back to the default')
    undo()
    expect(saved.at(-1)).toBe('Mine')
  })

  test('an emptied prompt says the default will be used, and leaving it resets with an Undo', () => {
    const saved: (string | undefined)[] = []
    render(<PromptRow prompt={prompt} anchor="x" disabled={false} save={(text) => saved.push(text)} />)
    const box = container.querySelector<HTMLTextAreaElement>('textarea')!
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(box, '')
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(container.textContent).toContain('Empty: the default is used once you leave the box.')
    act(() => box.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
    expect(saved).toEqual([undefined])
    undo()
    expect(saved.at(-1)).toBe('Mine')
  })

  test('a text setting’s Reset to default offers an Undo', () => {
    const saved: unknown[] = []
    render(
      <ExtensionSettingRow
        setting={{ key: 'k', label: 'Greeting', type: 'text', default: 'Hi' }}
        value="Hello there"
        disabled={false}
        save={(value) => saved.push(value)}
      />,
    )
    act(() => button('Reset to default')!.click())
    expect(saved).toEqual([''])
    undo()
    expect(saved.at(-1)).toBe('Hello there')
  })

  test('Reset to defaults on an engine’s tools offers an Undo that sets each choice again', () => {
    const tool = (name: string, more: Partial<EngineToolRow> = {}): EngineToolRow => ({ name, group: 'core', defaultOn: true, on: true, ...more })
    const tools = [tool('Bash', { on: false, saved: true }), tool('Read'), tool('Cron', { defaultOn: false, on: true, saved: true })]
    render(
      <EngineToolsSections
        settings={{ enabled: true, engines: [{ engine: 'claude-code', name: 'Claude Code', enabled: true, tools }] }}
        engines={[{ id: 'claude-code', enabled: true, installed: true, signedIn: true }]}
        connected
        send={send}
      />,
    )
    act(() => button('Reset to defaults')!.click())
    expect(sent.at(-1)).toEqual({ type: 'engineTools.reset', engine: 'claude-code' })
    undo()
    expect(sent.slice(-2)).toEqual([
      { type: 'engineTools.setTool', engine: 'claude-code', tool: 'Bash', on: false },
      { type: 'engineTools.setTool', engine: 'claude-code', tool: 'Cron', on: true },
    ])
  })

  test('Settings search finds the resets by “reset”', () => {
    const index = settingsIndex({ engines: [], extensions: [], corePrompts: [prompt] } as never)
    const found = searchSettings(index, 'reset', () => '').map((e) => e.label)
    expect(found).toEqual(expect.arrayContaining(['Reset all shortcuts', 'Engine tools', 'Plan prompt']))
  })
})

describe('turning an engine off', () => {
  const engine = (id: string, name: string, models: string[]): EngineInfo => ({
    id,
    name,
    enabled: true,
    installed: true,
    signedIn: true,
    models: models.map((m) => ({ id: m, label: m.toUpperCase() })),
  })
  const engines = [engine('claude-code', 'Claude Code', ['opus']), engine('pi', 'pi', ['gpt'])]
  const switchOf = (id: string) => container.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${id} on"]`)!
  const page = (chats: ChatView[], chat = [{ engine: 'claude-code', model: 'opus' }, { engine: 'pi', model: 'gpt' }]) =>
    render(<EnginesPage engines={engines} chats={chats} modelLists={{ chat, workers: [] }} connected send={send} />)

  test('in use: names the running chats and the model chats use next, and waits for Turn off', async () => {
    page([chat({ id: 'a', name: 'Alpha', engine: 'claude-code', status: 'running' }), chat({ id: 'b', name: 'Beta', engine: 'pi', status: 'running' })])
    await act(async () => switchOf('Claude Code').click())
    const text = dialog()!.textContent!
    expect(text).toContain('Turn off Claude Code?')
    expect(text).toContain('“Alpha” is running on it. Their turns finish first.')
    expect(text).not.toContain('Beta')
    expect(text).toContain('use GPT on pi next')
    expect(sent).toEqual([])
    await answer('Turn off')
    expect(sent).toEqual([{ type: 'engine.setEnabled', engine: 'claude-code', enabled: false }])
  })

  test('not in use: turns off at once', async () => {
    page([chat({ engine: 'claude-code', status: 'idle' })])
    await act(async () => switchOf('pi').click())
    expect(dialog()).toBeNull()
    expect(sent).toEqual([{ type: 'engine.setEnabled', engine: 'pi', enabled: false }])
  })
})
