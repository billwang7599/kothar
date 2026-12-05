// @vitest-environment jsdom
// The Context tab's sections: Your instructions first (no About you card), then extensions' (Pinned).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { showTokenCounts } from './token-counts.ts'
import { GLOBAL_CONTEXT, type ContextItem, type WorkFolder } from '@kothar/core/shared'
import { ABOUT_YOU, PanelBody, previewOf, YOUR_INSTRUCTIONS } from './context-panel.tsx'
import { type ChatView, type State } from './state.ts'
import { receiveToolCost } from './settings/tool-cost.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  // These check the counts, which show only with Show token counts on.
  showTokenCounts(true)
  localStorage.clear()
  // No count for c1 yet: an earlier test's stays in tool-cost.tsx's store otherwise.
  receiveToolCost({ type: 'toolCost', for: 'c1', cost: { tokens: 0, sections: [], declared: {} } })
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  showTokenCounts(false)
  act(() => root.unmount())
  container.remove()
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
const workFolder: WorkFolder = { defaultPath: '/garage/work', canSandbox: true }
const items: ContextItem[] = [
  { section: 'agents', path: '/g/AGENTS.md', from: GLOBAL_CONTEXT, enabled: true, text: 'Be brief.', tokens: 300 },
  { section: 'agents', path: '/Users/me/.claude/CLAUDE.md', from: GLOBAL_CONTEXT, linked: true, enabled: true, text: 'x', tokens: 200 },
  { section: 'agents', path: '/s/AGENTS.md', from: 'c1', enabled: true, text: 'Use pnpm.', tokens: 50 },
  { section: 'folders', path: '/p/api', from: 'c1', enabled: true, text: '', tokens: 400 },
  { section: 'files', path: '/p/notes.md', from: 'c1', enabled: false, text: 'notes', tokens: 900 },
]
const ui: State['extensionUi'] = { chatId: 'c1', panels: [{ extension: 'memory', id: 'pinned', title: 'Pinned', placement: 'context' }], commands: [] }

function show(extensionUi?: State['extensionUi']) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <PanelBody chatId="c1" items={items} chats={[chat]} workFolder={workFolder} readOnly={false} connected send={() => {}} tab="context" extensionUi={extensionUi} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const section = (id: string) => container.querySelector<HTMLElement>(`section[data-context-section="${id}"]`)
// A row's or section's own count, in the slot at its end (not a card's inside it).
const total = (id: string) => section(id)!.querySelector(':scope > div > span:last-child [data-tokens]')?.textContent
const cardNames = () => [...section('instructions')!.querySelectorAll('[data-instruction-card] button[aria-expanded]')].map((b) => b.textContent)
// The core's count for c1, with nothing pinned: the sections show theirs once it's in.
const counted = () =>
  act(() =>
    receiveToolCost({
      type: 'toolCost',
      for: 'c1',
      cost: { chat: { id: 'c1', name: 'Payments API', engine: 'fake', engineName: 'Fake' }, tokens: 8000, sections: [], declared: {} },
    }),
  )

test('Your instructions comes first: the space’s own, then linked files; the global AGENTS.md has no card', () => {
  show(ui)
  const sections = container.querySelector('[data-context-sections]')!
  expect(sections.firstElementChild!.getAttribute('aria-label')).toBe(YOUR_INSTRUCTIONS)
  expect(cardNames()).toEqual(['Instructions for Payments API', '~/.claude/CLAUDE.md'])
  expect(container.textContent).not.toContain(ABOUT_YOU)
  expect(container.querySelector('section[data-context-group]')).toBeNull()
  // A space's folders and files are in its folders panel now, not here; then Pinned.
  expect(section('paths')).toBeNull()
  const pinned = container.querySelector('[role="region"][aria-label="Pinned"]')!
  expect(section('instructions')!.compareDocumentPosition(pinned) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

test('a subagent sees its own card first, then its space’s as From <space>', () => {
  const sub: ChatView = { ...chat, id: 's1', name: 'Fix tests', parentId: 'c1', worker: true }
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <Tooltip.Provider>
          <PanelBody
            chatId="s1"
            items={[items[2]!, { section: 'agents', path: '/s1/AGENTS.md', from: 's1', enabled: true, text: '' }, items[1]!]}
            chats={[chat, sub]}
            workFolder={workFolder}
            readOnly={false}
            connected
            send={() => {}}
            tab="context"
          />
        </Tooltip.Provider>
      </LazyMotion>,
    ),
  )
  expect(cardNames()).toEqual(['Instructions for this subagent', 'From Payments API', '~/.claude/CLAUDE.md'])
})

test('Your instructions shows what its cards that are on add; the global AGENTS.md isn’t counted there', () => {
  show(ui)
  // The space's 50 and the linked file's 200, in a slot that keeps its width; no wait for the core's count.
  expect(section('instructions')!.querySelector(':scope > div > span.w-44')).not.toBeNull()
  expect(total('instructions')).toBe('≈250')
})

test('section names wrap at word boundaries and are never cut; they don’t break mid-word', () => {
  show(ui)
  const title = section('instructions')!.querySelector('[data-section-title]')!
  expect(title.className).toContain('wrap-break-word')
  expect(title.className).not.toMatch(/wrap-anywhere|truncate|overflow-wrap:anywhere|break-all/)
  // A minimum width, so the count beside it can't squeeze it into a column (DESIGN.md, Never a collapsed column).
  expect(title.className).toContain('min-w-[min(16ch,100%)]')
  const cardButton = section('instructions')!.querySelector('[data-instruction-card="own"] button[aria-expanded]')!
  expect(cardButton.className).toContain('min-w-[min(16ch,100%)]')
  for (const name of section('instructions')!.querySelectorAll('[data-card-title]')) expect(name.className).not.toMatch(/wrap-anywhere|truncate|break-all/)
})

test('no UI text in the Context tab can break mid-word: only mono paths may break anywhere', async () => {
  const { readFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const source = readFileSync(join(import.meta.dirname, 'context-panel.tsx'), 'utf8')
  expect(source).not.toMatch(/wrap-anywhere|overflow-wrap:anywhere/)
  // break-all only on mono text: paths and branches.
  for (const line of source.split('\n').filter((l) => l.includes('break-all'))) expect(line).toContain('font-mono')
})

test('a card’s preview reads as prose', () => {
  expect(previewOf('# Rules\n\n- Use pnpm.\n1. Test first\n> quoted')).toBe('Rules Use pnpm. Test first quoted')
})

test('an extension’s own chat (Home) has no folders: its linked files, then its Pinned', () => {
  const home: ChatView = { ...chat, id: 'c1', extension: 'home' }
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <Tooltip.Provider>
          <PanelBody chatId="c1" items={items.slice(0, 2)} chats={[home]} workFolder={workFolder} readOnly={false} connected send={() => {}} tab="context" extensionUi={ui} />
        </Tooltip.Provider>
      </LazyMotion>,
    ),
  )
  expect(cardNames()).toEqual(['~/.claude/CLAUDE.md'])
  expect(container.querySelector('section[aria-label="Folders"]')).toBeNull()
  expect(container.querySelector('[role="region"][aria-label="Pinned"]')).not.toBeNull()
})

test('each section’s ≈count sits in a right-aligned slot, muted; the tab has no total of its own', () => {
  show(ui)
  counted()
  const slots = [...container.querySelectorAll('section[data-context-section] > div > span:last-child')]
  // Your instructions only: folders are in the folders panel, and what every message starts with is in Settings.
  expect(slots.length).toBe(1)
  for (const slot of slots) expect(slot.className).toContain('w-44')
  expect(section('every-message')).toBeNull()
  expect(container.querySelector('[data-panel-heading] [data-tokens]')).toBeNull()
})
