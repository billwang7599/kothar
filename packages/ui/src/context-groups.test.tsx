// @vitest-environment jsdom
// The Context tab's groups by reach: You (every chat) and This space (Pinned included); each folds and shows its ≈tokens.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { GLOBAL_CONTEXT, type ContextItem, type WorkFolder } from '@kothar/core/shared'
import { ABOUT_YOU, GROUPS, KOTHAR_HINT, PanelBody, SPACE_INSTRUCTIONS } from './context-panel.tsx'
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
// A group row's own count, in the slot at its end (not a card's inside it).
const total = (id: string) => group(id)!.querySelector(':scope > div > span:last-child [data-tokens]')?.textContent
const cardNames = (id: string) => [...group(id)!.querySelectorAll('button[aria-expanded] > span.truncate')].map((s) => s.textContent)
// The core's count for c1, with nothing pinned: the groups show theirs once it's in.
const counted = () =>
  act(() =>
    receiveToolCost({
      type: 'toolCost',
      for: 'c1',
      cost: { chat: { id: 'c1', name: 'Payments API', engine: 'fake', engineName: 'Fake' }, tokens: 8000, sections: [], declared: {} },
    }),
  )

test('groups the items by reach, and names the two AGENTS.md cards for who they reach', () => {
  show(ui)
  expect([...container.querySelectorAll('section[data-context-group]')].map((s) => s.getAttribute('data-context-group'))).toEqual(['you', 'space'])
  // What a group reaches is its header's hint, not a suffix beside its name.
  expect(group('you')!.querySelector('button[aria-expanded]')!.textContent).toBe('You')
  expect(cardNames('you')).toEqual([ABOUT_YOU, '~/.claude/CLAUDE.md'])
  expect(cardNames('space')[0]).toBe(SPACE_INSTRUCTIONS)
  expect(group('space')!.querySelector('section[aria-label="Folders"]')).not.toBeNull()
  expect(group('space')!.querySelector('section[aria-label="Files"]')).not.toBeNull()
  // Pinned sits in This space, after its files.
  const pinned = group('space')!.querySelector('[role="region"][aria-label="Pinned"]')!
  expect(pinned).not.toBeNull()
  expect(group('space')!.querySelector('section[aria-label="Files"]')!.compareDocumentPosition(pinned) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

test('each group shows what its items that are on add, and This space adds what Pinned adds', () => {
  show(ui)
  // Nothing till the core has counted, in a slot that keeps its width.
  expect(total('you')).toBeUndefined()
  expect(group('you')!.querySelector(':scope > div > span.w-44')).not.toBeNull()
  counted()
  expect(total('you')).toBe('≈500')
  // The space's AGENTS.md and the folder; the file is off.
  expect(total('space')).toBe('≈450')
  act(() =>
    receiveToolCost({
      type: 'toolCost',
      for: 'c1',
      cost: {
        chat: { id: 'c1', name: 'Payments API', engine: 'fake', engineName: 'Fake' },
        tokens: 8000,
        sections: [{ id: 'context', source: 'context', label: 'Instructions', tokens: 1200, items: [{ name: 'Memory Tree: pinned', tokens: 250, block: { title: 'Pinned', counted: 'context', from: 'Memory Tree' } }, { name: 'Memory Tree: learned', tokens: 120, block: { title: 'Learned', counted: 'own', from: 'Memory Tree' } }, { name: 'Showing files', tokens: 90 }] }],
        declared: {},
      },
    }),
  )
  // 450 and Pinned's 250; Learned is counted in its extension's own tab.
  expect(total('space')).toBe('≈700')
})

test('no This chat group, and an extension’s own chat has no This space: its Pinned is a group under its name', () => {
  show(ui)
  expect(group('chat')).toBeNull()
  act(() => root.unmount())
  root = createRoot(container)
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
  expect(group('you')).not.toBeNull()
  expect(group('space')!.querySelector('button[aria-expanded]')!.textContent).toBe('Payments API')
  expect(group('space')!.querySelector('section[aria-label="Folders"]')).toBeNull()
  expect(group('space')!.querySelector('[role="region"][aria-label="Pinned"]')).not.toBeNull()
})

test('a group folds to its header and stays folded after a remount', async () => {
  show(ui)
  counted()
  const toggle = () => container.querySelector<HTMLButtonElement>('button[aria-label$=" This space"][aria-expanded]')!
  expect(toggle().getAttribute('aria-expanded')).toBe('true')
  act(() => toggle().click())
  await vi.waitFor(() => expect(group('space')!.querySelector('section[aria-label="Folders"]')).toBeNull())
  // Its total stays in view while folded.
  expect(total('space')).toBe('≈450')
  act(() => root.render(<></>))
  show(ui)
  expect(toggle().getAttribute('aria-expanded')).toBe('false')
  expect(group('you')!.querySelector('textarea')).not.toBeNull()
})

test('a folded, read-only Kothar row comes first: the total less the groups, split into instructions and tools', async () => {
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
  expect([...container.querySelectorAll('section[data-context-group]')].map((s) => s.getAttribute('data-context-group'))).toEqual(['kothar', 'you', 'space'])
  const row = group('kothar')!
  expect(row.textContent).not.toContain('built-in')
  expect(row.querySelector('button[aria-expanded]')!.textContent).toBe('Kothar')
  // 8000 less You 500 and This space 700 (its items' 450 and Pinned's 250).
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

test('group names own their row: no suffix beside them; what You reaches is its hover hint instead', () => {
  show(ui)
  for (const id of ['you', 'space'] as const) {
    const toggle = group(id)!.querySelector<HTMLButtonElement>('button[aria-expanded]')!
    expect(toggle.querySelector('span.wrap-anywhere')!.textContent).toBe(GROUPS[id].label)
    // A row, not a heading: UI text at weight 500. The name wraps rather than being cut, and nothing beside it in the
    // button takes its width.
    expect(toggle.className).toContain('text-ui')
    expect(toggle.className).toContain('font-medium')
    expect(toggle.className).not.toContain('font-semibold')
    expect(toggle.querySelector('span.truncate')).toBeNull()
    expect(toggle.className).not.toContain('whitespace-nowrap')
    expect(toggle.querySelector('span.font-normal')).toBeNull()
  }
  expect(group('you')!.querySelector('button[aria-expanded]')!.hasAttribute('data-hint')).toBe(true)
  expect(KOTHAR_HINT).toContain('read-only')
})

test("a group header's focus ring goes round the whole row, its ≈tokens included", () => {
  show(ui)
  counted()
  const toggle = group('space')!.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  const row = toggle.parentElement!
  expect(toggle.className).toContain('focus-visible:outline-none')
  expect(row.className).toContain('has-[>button:focus-visible]:outline-2')
  expect(row.querySelector('[data-tokens]')!.textContent).toBe('≈450')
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
  // 8000 less You 500 and This space 450.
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

test('every group row’s ≈count sits in one right-aligned slot of the same width, muted, as the header total is drawn', () => {
  show(ui)
  counted()
  const slots = [...container.querySelectorAll('section[data-context-group] > div > span:last-child')]
  expect(slots.length).toBe(3)
  for (const slot of slots) expect(slot.className).toContain('w-44')
  for (const count of slots.map((slot) => slot.querySelector('[data-tokens]')!)) {
    expect(count.className).toContain('text-muted')
    expect(count.className).toContain('tabular-nums')
  }
  // The header's total reads like the rows: no unit beside it.
  expect(container.querySelector('[data-panel-heading] [data-tokens]')!.textContent).toBe('≈8k')
})
