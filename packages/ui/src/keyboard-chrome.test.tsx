// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { ExtensionViewer as LateExtensionViewer } from './extension-viewer.tsx'
import { MarkdownEditor } from './markdown-editor.tsx'
import type { ExtensionView } from '@kothar/extension-api'
import type { ClientMessage, PanelTab } from '@kothar/core/shared'
import { ExtensionPopup } from './extension-popups.tsx'
import { currentPopup, openPopup } from './panel-tab.ts'
import { reloadPopupSizes } from './popup-size.ts'
import { SearchPalette } from './search.tsx'
import { editsText, reloadShortcuts, useShortcuts } from './shortcuts.ts'
import { NameDialog } from './name-dialog.tsx'
import type { NameRequest } from './sidebar.tsx'
import { panelKey, type ChatView, type State } from './state.ts'

// Extension panels load late (extension-viewer.tsx); these tests draw them with their code already in.
beforeAll(async () => void (await LateExtensionViewer.late.start()))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
// The Notes editor loads late (markdown-editor.tsx); its tests draw it with its code already in.
beforeAll(async () => void (await MarkdownEditor.late.start()))

let root: Root
let host: HTMLDivElement
let sent: ClientMessage[]

beforeEach(() => {
  localStorage.clear()
  reloadShortcuts()
  reloadPopupSizes()
  sent = []
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => openPopup(null))
  act(() => root.unmount())
  document.body.replaceChildren()
  vi.useRealTimers()
})

const wrap = (node: ReactNode) => (
  <LazyMotion features={domAnimation} strict>
    <MotionConfig transition={{ duration: 0 }}>
      <Tooltip.Provider delayDuration={0}>{node}</Tooltip.Provider>
    </MotionConfig>
  </LazyMotion>
)

const press = (target: Element, key: string, mods: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods })
  act(() => void target.dispatchEvent(event))
  return event
}

function Keys({ ran }: { ran: string[] }) {
  useShortcuts({ previousSpace: () => ran.push('previous'), nextSpace: () => ran.push('next') })
  return null
}

test('⌘↑ in a box with text is left to the box; in an empty box or outside fields it switches spaces', () => {
  const ran: string[] = []
  act(() => root.render(<Keys ran={ran} />))
  const box = document.body.appendChild(document.createElement('textarea'))
  box.value = 'A long draft\nwith two lines'
  // Off macOS, Mod is Ctrl.
  const up = press(box, 'ArrowUp', { ctrlKey: true })
  expect(ran).toEqual([])
  expect(up.defaultPrevented).toBe(false)
  box.value = ''
  press(box, 'ArrowUp', { ctrlKey: true })
  press(document.body, 'ArrowDown', { ctrlKey: true })
  expect(ran).toEqual(['previous', 'next'])
})

test('the keys left to text are arrows, Home, End, Backspace and Delete, in fields that hold text', () => {
  const field = (tag: 'input' | 'textarea', value: string, type = 'text') => {
    const el = document.createElement(tag)
    if (el instanceof HTMLInputElement) el.type = type
    el.value = value
    return el
  }
  for (const key of ['ArrowUp', 'ArrowLeft', 'Home', 'End', 'Backspace', 'Delete'])
    expect(editsText({ key, target: field('input', 'name') })).toBe(true)
  expect(editsText({ key: 'O', target: field('input', 'name') })).toBe(false)
  expect(editsText({ key: 'ArrowUp', target: field('input', 'on', 'checkbox') })).toBe(false)
  expect(editsText({ key: 'ArrowUp', target: field('textarea', '') })).toBe(false)
  const editable = document.createElement('div')
  editable.contentEditable = 'true'
  editable.textContent = 'Some note'
  document.body.append(editable)
  // jsdom doesn't compute isContentEditable.
  Object.defineProperty(editable, 'isContentEditable', { value: true })
  expect(editsText({ key: 'End', target: editable })).toBe(true)
})

const chat = (id: string, name: string): ChatView => ({
  id,
  name,
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
})

test('closing ⌘O search gives focus back to what had it', async () => {
  const opener = document.body.appendChild(document.createElement('textarea'))
  opener.focus()
  const render = (open: boolean) =>
    act(() =>
      root.render(
        wrap(
          <SearchPalette
            open={open}
            close={() => {}}
            chats={[chat('web', 'Website')]}
            selectedId="web"
            connected
            send={(m) => sent.push(m)}
            select={() => {}}
          />,
        ),
      ),
    )
  render(true)
  expect(document.activeElement).toBe(document.querySelector('input[aria-label="Search"]'))
  render(false)
  await vi.waitFor(() => expect(document.activeElement).toBe(opener))
})

const notes: PanelTab = { extension: 'notes', id: 'notes', title: 'Notes', placement: 'popup', shortcut: 'Mod+Shift+N', launcher: true }
const notesView = (view: ExtensionView): State['panelViews'] => ({ [panelKey('space', 'notes', 'notes')]: { view } })
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')

function renderNotes(view: ExtensionView) {
  act(() => root.render(wrap(<ExtensionPopup chatId="space" panels={[notes]} panelViews={notesView(view)} connected send={(m) => sent.push(m)} />)))
}

test('Esc in the Notes editor leaves the editor for the popup, and a second Esc closes it, keeping the text', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const view: ExtensionView = { type: 'editor', key: 'n1', text: 'Tag the build', change: 'save', autofocus: true }
  renderNotes(view)
  act(() => openPopup('extension:notes/notes'))
  renderNotes(view)
  const editor = dialog()!.querySelector<HTMLElement>('.cm-content')!
  act(() => editor.focus())
  expect(dialog()!.contains(document.activeElement)).toBe(true)
  expect(document.activeElement).not.toBe(dialog())
  press(document.activeElement!, 'Escape')
  expect(currentPopup()).toBe('extension:notes/notes')
  expect(document.activeElement).toBe(dialog())
  press(document.activeElement!, 'Escape')
  expect(currentPopup()).toBeNull()
})

test('Esc in the Notes rename form cancels only the rename', () => {
  const view: ExtensionView = {
    type: 'form',
    key: 'rename:n1',
    fields: [{ name: 'name', label: 'Name', value: 'Release checklist' }],
    submit: { label: 'Save', action: 'renamed' },
    cancel: { label: 'Cancel', action: { name: 'cancel' } },
  }
  renderNotes(view)
  act(() => openPopup('extension:notes/notes'))
  renderNotes(view)
  const name = dialog()!.querySelector<HTMLInputElement>('input[aria-label="Name"]')!
  act(() => name.focus())
  press(name, 'Escape')
  expect(currentPopup()).toBe('extension:notes/notes')
  expect(sent.at(-1)).toEqual({ type: 'extension.panel.action', chatId: 'space', extension: 'notes', panel: 'notes', action: { name: 'cancel' } })
})

function renderName(request: NameRequest | null) {
  act(() => root.render(wrap(<NameDialog request={request} connected send={(m) => sent.push(m)} close={() => renderName(null)} />)))
}

test('creating a space leaves focus for its message box, not the New space button; Cancel goes back to the button', async () => {
  const button = document.body.appendChild(document.createElement('button'))
  button.focus()
  renderName({ kind: 'new' })
  const name = [...document.querySelectorAll<HTMLInputElement>('[role="dialog"] input')][0]!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Docs site')
    name.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => document.querySelector('form')!.requestSubmit())
  expect(sent.at(-1)).toEqual({ type: 'chat.create', name: 'Docs site' })
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(document.activeElement).not.toBe(button)

  button.focus()
  renderName({ kind: 'new' })
  act(() => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')!.click())
  await vi.waitFor(() => expect(document.activeElement).toBe(button))
})
