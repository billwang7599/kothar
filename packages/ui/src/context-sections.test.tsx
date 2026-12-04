// @vitest-environment jsdom
// The Context tab's sections: Your instructions first (no About you card), then folders and files, then extensions' (Pinned).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { GLOBAL_CONTEXT, type ContextItem, type FolderInstruction, type WorkFolder } from '@kothar/core/shared'
import { ABOUT_YOU, guessSection, instructionChip, KOTHAR_HINT, NO_PATHS, PanelBody, previewOf, YOUR_INSTRUCTIONS } from './context-panel.tsx'
import { panelKey, type ChatView, type State } from './state.ts'
import { SettingsLinkContext } from './extension-view.tsx'
import { receiveToolCost } from './settings/tool-cost.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  localStorage.clear()
  // No count for c1 yet: an earlier test's stays in tool-cost.tsx's store otherwise.
  receiveToolCost({ type: 'toolCost', for: 'c1', cost: { tokens: 0, sections: [], declared: {} } })
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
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

const group = (id: string) => container.querySelector<HTMLElement>(`section[data-context-group="${id}"]`)
const section = (id: string) => container.querySelector<HTMLElement>(`section[data-context-section="${id}"]`)
// A row's or section's own count, in the slot at its end (not a card's inside it).
const total = (id: string) => (group(id) ?? section(id))!.querySelector(':scope > div > span:last-child [data-tokens]')?.textContent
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
  // Then one section for folders and files (named for both once there's a file), then Pinned.
  expect(section('paths')!.getAttribute('aria-label')).toBe('Folders and files')
  const pinned = container.querySelector('[role="region"][aria-label="Pinned"]')!
  expect(section('paths')!.compareDocumentPosition(pinned) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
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
  // Nothing till the core has counted, in a slot that keeps its width.
  expect(total('instructions')).toBeUndefined()
  expect(section('instructions')!.querySelector(':scope > div > span.w-44')).not.toBeNull()
  counted()
  // The space's 50 and the linked file's 200.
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

test('a folder is one row: its name, its instruction files’ chip, ≈tokens and a switch; a click opens the rest', async () => {
  const sent: { type: string }[] = []
  const folder: ContextItem = {
    section: 'folders',
    path: '/p/api',
    from: 'c1',
    enabled: true,
    text: '',
    tokens: 400,
    instructions: [
      { name: 'AGENTS.md', path: '/p/api/AGENTS.md', text: 'x', enabled: true, tokens: 300 },
      { name: 'CLAUDE.md', path: '/p/api/CLAUDE.md', text: 'y', enabled: true, tokens: 100 },
    ],
  }
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <PanelBody chatId="c1" items={[folder]} chats={[chat]} workFolder={workFolder} readOnly={false} connected send={(m) => void sent.push(m)} tab="context" />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  const row = container.querySelector<HTMLElement>('[data-path-row="folders"]')!
  expect(row.querySelector('[data-row-name]')!.textContent).toBe('api')
  expect(row.querySelector('[data-instruction-chip]')!.textContent).toBe('AGENTS.md +1')
  expect(row.querySelector('[data-tokens]')!.textContent).toBe('≈400')
  // Closed: no box, nothing it holds, and the switch works without opening it.
  expect(row.className).not.toContain('border')
  expect(row.querySelector('[aria-label="Remove /p/api"]')).toBeNull()
  act(() => row.querySelector<HTMLButtonElement>('[role="switch"]')!.click())
  expect(sent.at(-1)).toEqual({ type: 'context.set', chatId: 'c1', path: '/p/api', enabled: false })
  const toggle = row.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  expect(toggle.className).toContain('after:inset-0')
  expect(toggle.className).toContain('min-w-[min(16ch,100%)]')
  act(() => toggle.click())
  await vi.waitFor(() => expect(row.querySelector('[aria-label="Remove /p/api"]')).not.toBeNull())
  expect(row.querySelector('[aria-label="Open /p/api in Terminal"]')).not.toBeNull()
  expect(row.querySelector('[data-instruction-file="CLAUDE.md"]')).not.toBeNull()
  // Its chips give way before its name does.
  expect(row.querySelector('[data-instruction-chip]')!.parentElement!.className).toContain('basis-0')
})

test('a folder’s chip names its instruction files that are on and have text', () => {
  const folder = (files: { name: FolderInstruction['name']; enabled: boolean; text: string; sameAs?: string }[]): ContextItem => ({
    section: 'folders',
    path: '/p',
    from: 'c1',
    enabled: true,
    text: '',
    instructions: files.map((f) => ({ ...f, path: `/p/${f.name}` })),
  })
  expect(instructionChip(folder([]))).toBeUndefined()
  expect(instructionChip(folder([{ name: 'CLAUDE.md', enabled: true, text: 'x' }]))).toBe('CLAUDE.md')
  expect(instructionChip(folder([{ name: 'AGENTS.md', enabled: false, text: 'x' }, { name: 'CLAUDE.md', enabled: true, text: '' }]))).toBeUndefined()
  expect(instructionChip(folder([{ name: 'AGENTS.md', enabled: true, text: 'x' }, { name: 'CLAUDE.md', enabled: true, text: 'x', sameAs: 'AGENTS.md' }]))).toBe('AGENTS.md')
})

test('one Add row under folders and files; a typed path with an extension is taken for a file', () => {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <Tooltip.Provider>
          <PanelBody chatId="c1" items={[]} chats={[chat]} workFolder={workFolder} readOnly={false} connected send={() => {}} tab="context" />
        </Tooltip.Provider>
      </LazyMotion>,
    ),
  )
  expect(container.querySelectorAll('[data-add-row]')).toHaveLength(1)
  expect(section('paths')!.textContent).toContain(NO_PATHS)
  expect(guessSection('/p/notes.md')).toBe('files')
  expect(guessSection('/p/repo')).toBe('folders')
  expect(guessSection('/p/repo.v2/')).toBe('folders')
  expect(guessSection('~/.config')).toBe('files')
})

test('the work folder and install command are quiet rows at the end of the folders section', () => {
  const space: ChatView = { ...chat, workDir: '/w/c1', setupScript: 'npm ci' }
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <Tooltip.Provider>
          <PanelBody chatId="c1" items={[]} chats={[space]} workFolder={workFolder} readOnly={false} connected send={() => {}} tab="context" />
        </Tooltip.Provider>
      </LazyMotion>,
    ),
  )
  const quiet = [...section('paths')!.querySelectorAll('[data-quiet-row]')]
  expect(quiet.map((q) => q.getAttribute('aria-label'))).toEqual(['Work folder', 'Install command'])
  expect(quiet[0]!.textContent).toContain('/w/c1')
  expect(quiet[1]!.textContent).toContain('npm ci')
  expect(quiet[1]!.querySelector('textarea')).toBeNull()
})

test('a folded, read-only Kothar row comes last: the total less what’s listed, split into instructions and tools', async () => {
  const opened: string[] = []
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <SettingsLinkContext.Provider value={(page) => opened.push(page)}>
              <PanelBody chatId="c1" items={items} chats={[chat]} workFolder={workFolder} readOnly={false} connected send={() => {}} tab="context" extensionUi={ui} />
            </SettingsLinkContext.Provider>
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  act(() =>
    receiveToolCost({
      type: 'toolCost',
      for: 'c1',
      cost: {
        chat: { id: 'c1', name: 'Payments API', engine: 'fake', engineName: 'Fake' },
        tokens: 8000,
        sections: [{ id: 'context', source: 'context', label: 'Instructions', tokens: 2000, items: [{ name: 'Memory Tree: pinned', tokens: 250, block: { title: 'Pinned', counted: 'context', from: 'Memory Tree' } }] }],
        declared: {},
      },
    }),
  )
  const row = group('kothar')!
  expect(container.querySelector('[data-context-sections]')!.lastElementChild).toBe(row)
  expect(row.textContent).not.toContain('built-in')
  expect(row.querySelector('button[aria-expanded]')!.textContent).toBe('Kothar')
  // 8000 less the items' 950 (the file is off) and Pinned's 250.
  expect(total('kothar')).toBe('≈6.8k')
  const toggle = row.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(row.querySelector('textarea, input, [role="switch"]')).toBeNull()
  act(() => toggle.click())
  // Instructions: 2000 less the groups' 1200; tools: 8000 less the 2000 of instructions.
  await vi.waitFor(() => expect(row.textContent).toContain('Tool descriptions'))
  expect([...row.querySelectorAll('p [data-tokens]')].map((t) => t.textContent)).toEqual(['≈800', '≈6k'])
  act(() => [...row.querySelectorAll('button')].find((b) => b.textContent === 'Settings → Tools and context')!.click())
  expect(opened).toEqual(['tools'])
})

test('Kothar’s name owns its row: wrapping at word boundaries, never cut, what it is in its hover hint', () => {
  show(ui)
  counted()
  const toggle = group('kothar')!.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  expect(toggle.textContent).toBe('Kothar')
  // A row, not a heading: UI text at weight 500.
  expect(toggle.className).toContain('text-ui')
  expect(toggle.className).toContain('font-medium')
  expect(toggle.querySelector('span.truncate, span.wrap-anywhere')).toBeNull()
  expect(toggle.hasAttribute('data-hint')).toBe(true)
  expect(KOTHAR_HINT).toContain('read-only')
})

test("a group header's focus ring goes round the whole row, its ≈tokens included", () => {
  show(ui)
  counted()
  const toggle = group('kothar')!.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  const row = toggle.parentElement!
  expect(toggle.className).toContain('focus-visible:outline-none')
  expect(row.className).toContain('has-[>button:focus-visible]:outline-2')
  expect(row.querySelector('[data-tokens]')!.textContent).toBe('≈7k')
})

test('the total and Kothar’s share wait for the chat’s items, so Kothar never takes in what the groups haven’t listed', () => {
  const cost = {
    type: 'toolCost' as const,
    for: 'c1',
    cost: { chat: { id: 'c1', name: 'Payments API', engine: 'fake', engineName: 'Fake' }, tokens: 8000, sections: [], declared: {} },
  }
  const render = (list: ContextItem[] | undefined, stale = false) =>
    act(() =>
      root.render(
        <LazyMotion features={domAnimation} strict>
          <Tooltip.Provider>
            <PanelBody chatId="c1" items={list} itemsStale={stale} chats={[chat]} workFolder={workFolder} readOnly={false} connected send={() => {}} tab="context" />
          </Tooltip.Provider>
        </LazyMotion>,
      ),
    )
  render(undefined)
  act(() => receiveToolCost(cost))
  expect(group('kothar')).toBeNull()
  expect(container.querySelector('[data-tokens="8000"]')).toBeNull()
  render(items, true)
  expect(group('kothar')).toBeNull()
  render(items)
  // 8000 less the items' 950.
  expect(total('kothar')).toBe('≈7k')
})

test('a pin or an unpin asks for the counts again, though no item changed', () => {
  const sent: { type: string }[] = []
  // One send for every render, as the app's is.
  const send = (m: { type: string }) => void sent.push(m)
  const render = (pins: number) =>
    act(() =>
      root.render(
        <LazyMotion features={domAnimation} strict>
          <Tooltip.Provider>
            <PanelBody
              chatId="c1"
              items={items}
              chats={[chat]}
              workFolder={workFolder}
              readOnly={false}
              connected
              send={send}
              tab="context"
              extensionUi={ui}
              panelViews={{ [panelKey('c1', 'memory', 'pinned')]: { view: { type: 'text', text: `${pins} pinned` } } }}
            />
          </Tooltip.Provider>
        </LazyMotion>,
      ),
    )
  render(1)
  const asked = () => sent.filter((m) => m.type === 'toolCost.get').length
  const before = asked()
  render(1)
  expect(asked()).toBe(before)
  render(2)
  expect(asked()).toBe(before + 1)
})

test('every section’s ≈count sits in one right-aligned slot of the same width, muted, as the header total is drawn', () => {
  show(ui)
  counted()
  const slots = [...container.querySelectorAll('section[data-context-group] > div > span:last-child, section[data-context-section] > div > span:last-child')]
  expect(slots.length).toBe(3)
  for (const slot of slots) expect(slot.className).toContain('w-44')
  for (const count of slots.map((slot) => slot.querySelector('[data-tokens]')!)) {
    expect(count.className).toContain('text-muted')
    expect(count.className).toContain('tabular-nums')
  }
  // The header's total reads like the rows: no unit beside it.
  expect(container.querySelector('[data-panel-heading] [data-tokens]')!.textContent).toBe('≈8k')
})
