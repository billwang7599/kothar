// @vitest-environment jsdom
// The Context tab's sections: Your instructions first (no About you card), then folders and files, then extensions' (Pinned).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { showTokenCounts } from './token-counts.ts'
import { GLOBAL_CONTEXT, type ContextItem, type FolderInstruction, type ToolCost, type WorkFolder } from '@kothar/core/shared'
import { ABOUT_YOU, everyMessage, guessSection, HEAVY_TOOLS, instructionChip, NO_PATHS, PanelBody, previewOf, TOOLS_HINT, YOUR_INSTRUCTIONS } from './context-panel.tsx'
import { panelKey, type ChatView, type State } from './state.ts'
import { SettingsLinkContext } from './extension-view.tsx'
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
  // The name and its chips share one wrapping line, so the chips move under the name rather than draw over it.
  expect(toggle.parentElement!.className).toContain('flex-wrap')
  act(() => toggle.click())
  await vi.waitFor(() => expect(row.querySelector('[aria-label="Remove /p/api"]')).not.toBeNull())
  expect(row.querySelector('[aria-label="Open /p/api in Terminal"]')).not.toBeNull()
  expect(row.querySelector('[data-instruction-file="CLAUDE.md"]')).not.toBeNull()
  // Its chips give way before its name does: they're cut, never the name.
  expect(row.querySelector('[data-instruction-chip]')!.className).toContain('truncate')
  expect(row.querySelector('[data-row-name]')!.className).not.toContain('truncate')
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
  // Kothar's own folder, named by the space's id: the row names it and doesn't show the path.
  expect(quiet[0]!.textContent).toBe('Work folder')
  expect(quiet[0]!.querySelector('[aria-label="Show the work folder in Finder"]')).not.toBeNull()
  expect(quiet[1]!.textContent).toContain('npm ci')
  expect(quiet[1]!.querySelector('textarea')).toBeNull()
})

// What the core counts for c1: its instructions part by part (Kothar's, the user's, extensions' blocks) and its tools.
const COST: ToolCost = {
  chat: { id: 'c1', name: 'Payments API', engine: 'fake', engineName: 'Fake' },
  tokens: 0,
  sections: [
    {
      id: 'context',
      source: 'context',
      label: 'Instructions',
      // The parts' 2,620, and 10 for the blank lines joining them.
      tokens: 2630,
      items: [
        { name: 'Showing files', tokens: 1000, source: 'core' },
        { name: 'Notes: instructions', tokens: 200, source: 'extension' },
        { name: 'AGENTS.md: /g/AGENTS.md', tokens: 300, source: 'context' },
        { name: 'AGENTS.md: /s/AGENTS.md', tokens: 50, source: 'context' },
        { name: 'Folder /p/api', tokens: 400, source: 'context' },
        { name: 'Memory Tree: pinned', tokens: 250, source: 'extension', block: { title: 'Pinned', counted: 'context', from: 'Memory Tree' } },
        { name: 'Memory Tree: learned', tokens: 120, source: 'extension', block: { title: 'Learned', counted: 'own', from: 'Memory Tree' } },
        { name: 'Linked', tokens: 200, source: 'context' },
        { name: 'Role of this chat', tokens: 100, source: 'core' },
      ],
    },
    { id: 'kothar', source: 'kothar', label: 'Kothar', tokens: 3000, items: [{ name: 'zoom', tokens: 3000 }] },
    {
      id: 'extension:mcp',
      source: 'extension',
      label: 'MCP servers',
      extension: 'mcp',
      tokens: 27000,
      items: [
        { name: 'render', tokens: 20000, group: 'DaVinci Resolve' },
        { name: 'timeline', tokens: 6000, group: 'DaVinci Resolve' },
        { name: 'search', tokens: 1000, group: 'GitHub' },
      ],
    },
    { id: 'engine', source: 'engine', label: 'Fake', tokens: 0, items: [{ name: 'Bash' }] },
  ],
  declared: {},
}
COST.tokens = 2630 + 3000 + 27000

test('Also in every message sums each part directly: Kothar’s rules, tools, a heavy MCP server on its own line, About you and Learned', () => {
  const parts = everyMessage(COST, 300)
  // The core's 1,100 and the Notes extension's 200, plus the 10 joining the parts; not the user's items or blocks.
  expect(parts.rules).toBe(1310)
  // DaVinci Resolve's 26k is over HEAVY_TOOLS, so it's its own line; Kothar's 3k and GitHub's 1k stay under Tools.
  expect(HEAVY_TOOLS).toBe(5000)
  expect(parts.heavy).toEqual([{ name: 'DaVinci Resolve', tokens: 26000 }])
  expect(parts.tools).toBe(4000)
  expect(parts.blocks).toEqual([{ title: 'Learned', from: 'Memory Tree', tokens: 120 }])
  expect(parts.tokens).toBe(1310 + 30000 + 300 + 120)
  // With the rows above (About you's 300 aside: your cards' 250, the folder's 400 and Pinned's 250), it adds up to the
  // total the core counted.
  expect(parts.tokens + 250 + 400 + 250).toBe(COST.tokens)
  // Where the rows show less than the core counts for the same items (the words Kothar wraps them in), the rest is
  // Kothar's, so it still adds up.
  const wrapped = everyMessage(COST, 300, 250 + 380 + 300)
  expect(wrapped.rules).toBe(1310 + 20)
  expect(wrapped.tokens + 250 + 380 + 250).toBe(COST.tokens)
})

test('the block is the tab’s last section, its heavy server in amber, About you and Manage tools opening Settings', async () => {
  const opened: [string, string?][] = []
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <SettingsLinkContext.Provider value={(page, anchor) => opened.push([page, anchor])}>
              <PanelBody chatId="c1" items={items} chats={[chat]} workFolder={workFolder} readOnly={false} connected send={() => {}} tab="context" extensionUi={ui} />
            </SettingsLinkContext.Provider>
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  expect(section('every-message')).toBeNull()
  act(() => receiveToolCost({ type: 'toolCost', for: 'c1', cost: COST }))
  const block = section('every-message')!
  expect(container.querySelector('[data-context-sections]')!.lastElementChild).toBe(block)
  const lines = [...block.querySelectorAll('[data-every-line]')].map((l) => [l.getAttribute('data-every-line'), l.querySelector('[data-tokens]')!.textContent])
  expect(lines).toEqual([
    ['Kothar’s rules', '≈1.3k'],
    ['Tools', '≈4k'],
    ['DaVinci Resolve', '≈26k'],
    [ABOUT_YOU, '≈300'],
    ['Learned', '≈120'],
  ])
  expect(block.querySelector('[data-every-line="DaVinci Resolve"]')!.className).toContain('text-amber')
  expect(block.querySelector('[data-every-line="Tools"]')!.className).not.toContain('text-amber')
  // The engine's own tools aren't counted, and the Tools line's hint says so.
  expect(TOOLS_HINT).toContain('built-in tools')
  // The header's total is everything sent, Learned included.
  expect(container.querySelector('[data-panel-heading] [data-tokens]')!.textContent).toBe('≈33k')
  // No About you card, but its tokens show here, with the way to edit it.
  expect(container.querySelector('[data-instruction-card]')!.textContent).not.toContain(ABOUT_YOU)
  act(() => [...block.querySelectorAll('button')].find((b) => b.textContent === 'Edit →')!.click())
  act(() => [...block.querySelectorAll('button')].find((b) => b.textContent === 'Manage tools →')!.click())
  expect(opened).toEqual([
    ['agents', 'section-about-you'],
    ['tools', undefined],
  ])
})

test('the total and the block wait for the chat’s items, so nothing is counted for the wrong chat', () => {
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
  act(() => receiveToolCost({ type: 'toolCost', for: 'c1', cost: COST }))
  expect(section('every-message')).toBeNull()
  expect(container.querySelector('[data-panel-heading] [data-tokens]')).toBeNull()
  render(items, true)
  expect(section('every-message')).toBeNull()
  render(items)
  expect(section('every-message')).not.toBeNull()
})

test('a switched-off About you adds nothing and has no line', () => {
  expect(everyMessage(COST, 0).tokens).toBe(1310 + 30000 + 120)
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <Tooltip.Provider>
          <PanelBody chatId="c1" items={[{ ...items[0]!, enabled: false }, ...items.slice(1)]} chats={[chat]} workFolder={workFolder} readOnly={false} connected send={() => {}} tab="context" />
        </Tooltip.Provider>
      </LazyMotion>,
    ),
  )
  act(() => receiveToolCost({ type: 'toolCost', for: 'c1', cost: COST }))
  expect(section('every-message')!.querySelector(`[data-every-line="${ABOUT_YOU}"]`)).toBeNull()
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
  const slots = [...container.querySelectorAll('section[data-context-section] > div > span:last-child')]
  // Your instructions, Folders and files, Also in every message.
  expect(slots.length).toBe(3)
  for (const slot of slots) expect(slot.className).toContain('w-44')
  for (const count of slots.flatMap((slot) => [...slot.querySelectorAll('[data-tokens]')])) {
    expect(count.className).toContain('text-muted')
    expect(count.className).toContain('tabular-nums')
  }
  // The header's total reads like the rows: no unit beside it.
  expect(container.querySelector('[data-panel-heading] [data-tokens]')!.textContent).toBe('≈8k')
})
