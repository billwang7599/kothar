// @vitest-environment jsdom
// A space's folders panel, opened from the folder button in the chat's top bar: its folders and files, each folder's
// line naming the instruction files agents read from it, the Add row, and the work folder and install command.
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, ContextItem, FolderInstruction } from '@kothar/core/shared'
import { guessSection, NO_PATHS, readFiles } from '../context-panel.tsx'
import { showTokenCounts } from '../token-counts.ts'
import type { ChatView } from '../state.ts'
import { ChatHeader } from './header.tsx'
import { FoldersBody } from './folders-body.tsx'
import { FOLDERS_TITLE, FoldersPanelBody, NO_FOLDER_AWAY, NO_FOLDER_LABEL } from './space-folders.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
// The folders panel's body loads late (late.ts); in before any test opens the panel.
beforeAll(async () => void (await FoldersPanelBody.late.start()))

beforeEach(() => {
  localStorage.clear()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  showTokenCounts(false)
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  localStorage.clear()
})

const chat: ChatView = {
  id: 'c1',
  name: 'Payments API',
  folders: ['/p/api'],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
}
const file = (name: FolderInstruction['name'], more: Partial<FolderInstruction> = {}): FolderInstruction => ({
  name,
  path: `/p/api/${name}`,
  text: `${name} rules`,
  ...more,
})
const folder = (instructions: FolderInstruction[], more: Partial<ContextItem> = {}): ContextItem => ({
  section: 'folders',
  path: '/p/api',
  from: 'c1',
  text: '',
  instructions,
  ...more,
})

const wrap = (children: ReactNode) => (
  <LazyMotion features={domAnimation} strict>
    <MotionConfig transition={{ duration: 0 }} reducedMotion="always">
      <Tooltip.Provider delayDuration={0}>{children}</Tooltip.Provider>
    </MotionConfig>
  </LazyMotion>
)

function body(items: ContextItem[] | undefined, chats: ChatView[] = [chat], chatView: ChatView = chat) {
  const sent: ClientMessage[] = []
  act(() =>
    root.render(
      wrap(<FoldersBody chat={chatView} chats={chats} items={items} readOnly={false} connected send={(m) => void sent.push(m)} failures={[]} dismiss={() => {}} />),
    ),
  )
  return sent
}

function header(items?: ContextItem[], chatView: ChatView = chat) {
  const sent: ClientMessage[] = []
  act(() =>
    root.render(
      wrap(
        <ChatHeader
          chat={chatView}
          line={[chatView]}
          chats={[chatView]}
          items={items}
          workFolder={{ defaultPath: '/w', canSandbox: true }}
          engineOff={false}
          send={(m) => sent.push(m)}
          openSettings={() => {}}
          sidebarOpen
          toggleSidebar={() => {}}
          contextOpen={false}
          toggleContext={() => {}}
          connected
        />,
      ),
    ),
  )
  return sent
}
const button = () => container.querySelector<HTMLButtonElement>('[data-space-folders-button]')

test('the top bar’s folder button names the space’s first folder, +N for more, and opens the panel', async () => {
  header([folder([]), folder([], { path: '/p/web' })])
  expect(button()!.textContent).toBe('api+1')
  expect(button()!.getAttribute('aria-label')).toBe(`${FOLDERS_TITLE}: api, web`)
  act(() => {
    button()!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    button()!.click()
  })
  await vi.waitFor(() => expect(document.querySelector('[data-space-folders]')).not.toBeNull())
  const panel = document.querySelector('[data-space-folders]')!
  expect(panel.querySelector('h2')!.textContent).toBe(FOLDERS_TITLE)
  expect(panel.querySelectorAll('[data-path-row="folders"]')).toHaveLength(2)
})

test('a space with no folder says Add a folder, and Home has no button', () => {
  header([], { ...chat, folders: [] })
  expect(button()!.textContent).toBe(NO_FOLDER_LABEL)
  header([], { ...chat, id: 'main', extension: 'home', folders: [] })
  expect(button()).toBeNull()
})

test('a subagent’s view-only chat never offers to add a folder: its running session would not be told', () => {
  const sub: ChatView = { ...chat, id: 's1', name: 'Fix tests', parentId: 'c1', worker: true, folders: [] }
  header([], sub)
  expect(button()!.textContent).toBe(NO_FOLDER_AWAY)
  body([folder([])], [chat, sub], sub)
  expect(container.querySelector('[data-path-row="folders"]')).not.toBeNull()
  expect(container.querySelector('[data-add-row]')).toBeNull()
})

test('a folder is one row: its name, the files agents read from it and ≈tokens; a click opens the rest', async () => {
  showTokenCounts(true)
  body([folder([file('AGENTS.md', { tokens: 300 }), file('CLAUDE.md', { tokens: 100 })], { tokens: 400 })])
  const row = container.querySelector<HTMLElement>('[data-path-row="folders"]')!
  expect(row.querySelector('[data-row-name]')!.textContent).toBe('api')
  expect(row.querySelector('[data-read-files]')!.textContent).toBe('Agents also read AGENTS.md, CLAUDE.md')
  expect(row.querySelector('[data-tokens]')!.textContent).toBe('≈400')
  // Closed: no box and nothing it holds; always on, so no switch.
  expect(row.className).not.toContain('border')
  expect(row.querySelector('[aria-label="Remove /p/api"]')).toBeNull()
  expect(row.querySelector('[role="switch"]')).toBeNull()
  const toggle = row.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  expect(toggle.className).toContain('after:inset-0')
  expect(toggle.parentElement!.className).toContain('flex-wrap')
  act(() => toggle.click())
  await vi.waitFor(() => expect(row.querySelector('[aria-label="Remove /p/api"]')).not.toBeNull())
  expect(row.querySelector('[aria-label="Open /p/api in Terminal"]')).not.toBeNull()
  expect(row.querySelector('[data-row-name]')!.className).not.toContain('truncate')
})

test('each file agents read opens in the editor from its name, above the row’s own click area', () => {
  const sent = body([folder([file('AGENTS.md'), file('CLAUDE.md')])])
  const open = container.querySelector<HTMLButtonElement>('[aria-label="Open CLAUDE.md from api"]')!
  // Positioned, so it sits over the row's stretched button.
  expect(open.className).toContain('relative')
  act(() => open.click())
  expect(sent.at(-1)).toEqual({ type: 'file.open', chatId: 'c1', path: '/p/api/CLAUDE.md', in: 'editor' })
})

test('the line leaves out empty files and copies, and a folder with none read has no line', () => {
  const both = folder([file('AGENTS.md'), file('CLAUDE.md', { text: '', sameAs: 'AGENTS.md' }), file('GEMINI.md', { text: '  ' })])
  expect(readFiles(both).map((f) => f.name)).toEqual(['AGENTS.md'])
  body([folder([])])
  expect(container.querySelector('[data-read-files]')).toBeNull()
})

test('a file that can’t be read says so on its row, never Pasted in full or Empty; one that’s empty still does', async () => {
  const attached = (more: Partial<ContextItem>): ContextItem => ({ section: 'files', path: '/p/notes.txt', from: 'c1', text: '', ...more })
  const row = () => container.querySelector<HTMLElement>('[data-path-row="files"]')!
  body([attached({ unreadable: true })])
  const note = 'Kothar can\'t read this file just now. Agents work without it until it can.'
  expect(row().querySelector('[data-unread]')!.textContent).toBe(note)
  act(() => row().querySelector<HTMLButtonElement>('button[aria-expanded]')!.click())
  await vi.waitFor(() => expect(row().querySelector('[aria-label="Remove /p/notes.txt"]')).not.toBeNull())
  expect(row().textContent).not.toMatch(/Pasted in full|Empty|Contents/)
  // It reads again: the note goes, and the row says what the file is.
  body([attached({})])
  expect(row().querySelector('[data-unread]')).toBeNull()
  expect(row().textContent).toMatch(/Pasted in full.*Empty/)
})

test('a folder names its instruction files that can’t be read, apart from those agents read', () => {
  const closed = { text: '', unreadable: true as const }
  body([folder([file('AGENTS.md', closed), file('CLAUDE.md')])])
  const row = container.querySelector<HTMLElement>('[data-path-row="folders"]')!
  expect(row.querySelector('[data-read-files]')!.textContent).toBe('Agents also read CLAUDE.md')
  expect(row.querySelector('[data-unread]')!.textContent).toBe('Kothar can\'t read AGENTS.md just now. Agents work without it until it can.')
  body([folder([file('AGENTS.md', closed), file('CLAUDE.md', closed)])])
  expect(row.querySelector('[data-read-files]')).toBeNull()
  expect(row.querySelector('[data-unread]')!.textContent).toBe('Kothar can\'t read AGENTS.md, CLAUDE.md just now. Agents work without them until it can.')
})

test('one Add row under folders and files; a typed path with an extension is taken for a file', () => {
  body([])
  expect(container.querySelectorAll('[data-add-row]')).toHaveLength(1)
  expect(container.textContent).toContain(NO_PATHS)
  expect(guessSection('/p/notes.md')).toBe('files')
  expect(guessSection('/p/repo')).toBe('folders')
  expect(guessSection('/p/repo.v2/')).toBe('folders')
  expect(guessSection('~/.config')).toBe('files')
})

test('the work folder and install command are quiet rows at the end', () => {
  const space: ChatView = { ...chat, workDir: '/w/c1', setupScript: 'npm ci' }
  body([], [space], space)
  const quiet = [...container.querySelectorAll('[data-quiet-row]')]
  expect(quiet.map((q) => q.getAttribute('aria-label'))).toEqual(['Work folder', 'Install command'])
  expect(quiet[0]!.textContent).toBe('Work folder')
  expect(quiet[0]!.querySelector('[aria-label="Show the work folder in Finder"]')).not.toBeNull()
  expect(quiet[1]!.textContent).toContain('npm ci')
})

test('a subagent sees its space’s work folder and no install command of its own', () => {
  const space: ChatView = { ...chat, workDir: '/w/c1' }
  const sub: ChatView = { ...chat, id: 's1', name: 'Fix tests', parentId: 'c1', worker: true }
  body([folder([])], [space, sub], sub)
  const quiet = [...container.querySelectorAll('[data-quiet-row]')]
  expect(quiet.map((q) => q.getAttribute('aria-label'))).toEqual(['Work folder'])
})

test('no UI text in the folders panel can break mid-word', async () => {
  const { readFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const source = readFileSync(join(import.meta.dirname, 'space-folders.tsx'), 'utf8')
  expect(source).not.toMatch(/wrap-anywhere|overflow-wrap:anywhere|break-all/)
})
