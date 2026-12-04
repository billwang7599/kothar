// @vitest-environment jsdom
// A folder's AGENTS.md, CLAUDE.md and GEMINI.md in the Context panel: one read-only row each, under the folder.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { showTokenCounts } from './token-counts.ts'
import type { ClientMessage, ContextItem, FolderInstruction, WorkFolder } from '@kothar/core/shared'
import { NO_FOLDER_INSTRUCTIONS, PanelBody } from './context-panel.tsx'
import type { ChatView } from './state.ts'
import { receiveToolCost } from './settings/tool-cost.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  // These check the counts, which show only with Show token counts on.
  showTokenCounts(true)
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  showTokenCounts(false)
  act(() => root.unmount())
  container.remove()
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
const workFolder: WorkFolder = { defaultPath: '/garage/work', canSandbox: true }

const file = (name: FolderInstruction['name'], more: Partial<FolderInstruction> = {}): FolderInstruction => ({
  name,
  path: `/p/api/${name}`,
  text: `${name} rules`,
  enabled: true,
  ...more,
})
const folder = (instructions: FolderInstruction[], more: Partial<ContextItem> = {}): ContextItem => ({
  section: 'folders',
  path: '/p/api',
  from: 'c1',
  enabled: true,
  text: '',
  git: true,
  instructions,
  ...more,
})

function show(items: ContextItem[], send: (m: ClientMessage) => void = () => {}) {
  // Rows start closed; open them, as a click would, so what they hold shows.
  localStorage.setItem('kothar.contextOpen', JSON.stringify(items.map((i) => i.path)))
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <PanelBody chatId="c1" items={items} chats={[chat]} workFolder={workFolder} readOnly={false} connected send={send} tab="context" />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const rows = () => [...container.querySelectorAll('[data-instruction-file]')]

test('lists AGENTS.md then CLAUDE.md under their folder, each read-only with its own switch', () => {
  show([folder([file('AGENTS.md'), file('CLAUDE.md')])])
  expect(rows().map((r) => r.getAttribute('data-instruction-file'))).toEqual(['AGENTS.md', 'CLAUDE.md'])
  for (const row of rows()) expect(row.textContent).toContain('Read-only')
  expect(container.querySelector('[aria-label="Use /p/api/AGENTS.md"]')).not.toBeNull()
  expect(container.querySelector('[aria-label="Use /p/api/CLAUDE.md"]')).not.toBeNull()
  expect(container.querySelector('textarea[aria-label*="/p/api"]')).toBeNull()
})

test("a folder with only a CLAUDE.md doesn't say it has no AGENTS.md", () => {
  show([folder([file('CLAUDE.md')])])
  expect(rows()).toHaveLength(1)
  expect(container.textContent).not.toContain('No AGENTS.md')
})

test('a folder with none says so, naming all three', () => {
  show([folder([])])
  expect(container.textContent).toContain(NO_FOLDER_INSTRUCTIONS)
})

test('switching a file off sends its own path, and an off file looks off', () => {
  const sent: ClientMessage[] = []
  show([folder([file('AGENTS.md'), file('CLAUDE.md', { enabled: false })])], (m) => void (m.type !== 'toolCost.get' && sent.push(m)))
  const claude = container.querySelector<HTMLButtonElement>('[aria-label="Use /p/api/CLAUDE.md"]')!
  expect(claude.getAttribute('aria-checked')).toBe('false')
  act(() => claude.click())
  expect(sent).toEqual([{ type: 'context.set', chatId: 'c1', path: '/p/api/CLAUDE.md', enabled: true }])
})

test("a file's name unfolds its text under the row, and an empty one says Empty", () => {
  show([folder([file('AGENTS.md', { text: '' }), file('CLAUDE.md')])])
  expect(rows()[0]!.textContent).toContain('Empty')
  expect(container.textContent).not.toContain('CLAUDE.md rules')
  const name = rows()[1]!.querySelector('button[aria-expanded]')!
  act(() => (name as HTMLButtonElement).click())
  expect(name.getAttribute('aria-expanded')).toBe('true')
  expect(rows()[1]!.querySelector('pre')!.textContent).toBe('CLAUDE.md rules')
})

test('a copy of an earlier file says which, with no switch of its own', () => {
  show([folder([file('AGENTS.md'), file('CLAUDE.md', { text: '', sameAs: 'AGENTS.md' })])])
  expect(rows()[1]!.textContent).toContain('CLAUDE.md: same as AGENTS.md')
  expect(container.querySelector('[aria-label="Use /p/api/CLAUDE.md"]')).toBeNull()
})

test("a folder switched off turns its files' switches off too", () => {
  show([folder([file('AGENTS.md')], { enabled: false })])
  expect(container.querySelector<HTMLButtonElement>('[aria-label="Use /p/api/AGENTS.md"]')!.disabled).toBe(true)
})

test('each item and instruction file shows its ≈tokens, and the tab its total once the core counts it', () => {
  const sent: ClientMessage[] = []
  show([folder([file('AGENTS.md', { tokens: 120 }), file('CLAUDE.md', { tokens: 1300, enabled: false })], { tokens: 120 })], (m) => sent.push(m))
  expect(sent).toEqual([{ type: 'toolCost.get', chatId: 'c1' }])
  const counts = () => [...container.querySelectorAll('[data-tokens]')].map((el) => el.textContent)
  // The folder counts only the files that are on; each file shows its own, on or off.
  // The folder's, then each file's; the tab's total waits for the core's count.
  expect(counts()).toEqual(['≈120', '≈120', '≈1.3k'])
  act(() =>
    receiveToolCost({
      type: 'toolCost',
      for: 'c1',
      cost: { chat: { id: 'c1', name: 'Payments API', engine: 'fake', engineName: 'Fake' }, tokens: 5400, sections: [{ id: 'context', source: 'context', label: 'Instructions', tokens: 2100, items: [] }], declared: {} },
    }),
  )
  // The tab's total, as the rows show theirs, then the folder's and its files' (one folder: its section adds no total of
  // its own), then Also in every message: its total, Kothar's rules (the instructions' 2.1k, none of them the user's
  // here) and the tools (none).
  expect(counts()).toEqual(['≈5.4k', '≈120', '≈120', '≈1.3k', '≈2.1k', '≈2.1k', '≈0'])
})
