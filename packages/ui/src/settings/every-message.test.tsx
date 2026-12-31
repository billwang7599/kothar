// @vitest-environment jsdom
// Settings → Tools and context → In every message: what a space's every message starts with, line by line, including
// the instruction files agents read from each of its folders. It took over from the Context tab's Also in every message.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ToolCost } from '@kothar/core/shared'
import { showTokenCounts } from '../token-counts.ts'
import type { ChatView } from '../state.ts'
import { EveryMessage, HEAVY_TOOLS, messageParts, ONLY_KOTHARS, TOOLS_HINT } from './every-message.tsx'
import { receiveToolCost } from './tool-cost.tsx'
import { ToolsPage } from './tools-page.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  showTokenCounts(false)
  act(() => root.unmount())
  container.remove()
})

// What the core counts for a space with one folder (/p/api, with an AGENTS.md and a CLAUDE.md), a linked file and an
// attached file, as instructions.ts labels each part.
const COST: ToolCost = {
  chat: { id: 'c1', name: 'Payments API', engine: 'fake', engineName: 'Fake' },
  tokens: 0,
  sections: [
    {
      id: 'context',
      source: 'context',
      label: 'Instructions',
      // The parts' 2,820, and 10 for the blank lines joining them.
      tokens: 2830,
      items: [
        { name: 'Showing files', tokens: 1000, source: 'core' },
        { name: 'Notes: instructions', tokens: 200, source: 'extension' },
        { name: 'Instructions file: /g/AGENTS.md', tokens: 300, source: 'context' },
        { name: 'Instructions file: /Users/me/.claude/CLAUDE.md', tokens: 200, source: 'context' },
        { name: 'Memory: learned', tokens: 120, source: 'extension', block: { title: 'Learned', counted: 'own', from: 'Memory' } },
        { name: 'Instructions file: /p/api/AGENTS.md', tokens: 300, source: 'context' },
        { name: 'Instructions file: /p/api/CLAUDE.md', tokens: 100, source: 'context' },
        { name: 'File: /p/notes.md', tokens: 500, source: 'context' },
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
COST.tokens = 2830 + 3000 + 27000

test('each line is summed directly, and together they add up to what the core counted', () => {
  const parts = messageParts(COST, ['/p/api'], '/g/AGENTS.md')
  // The core's 1,100 and the Notes extension's 200, plus the 10 joining the parts.
  expect(parts.rules).toBe(1310)
  expect(HEAVY_TOOLS).toBe(5000)
  expect(parts.heavy).toEqual([{ name: 'DaVinci Resolve', tokens: 26000 }])
  expect(parts.tools).toBe(4000)
  expect(parts.aboutYou).toBe(300)
  expect(parts.others).toEqual([{ name: '/Users/me/.claude/CLAUDE.md', path: '/Users/me/.claude/CLAUDE.md', tokens: 200 }])
  expect(parts.read).toEqual([{ folder: '/p/api', files: ['AGENTS.md', 'CLAUDE.md'], tokens: 400 }])
  expect(parts.attached).toEqual({ count: 1, tokens: 500 })
  expect(parts.blocks).toEqual([{ title: 'Learned', from: 'Memory', tokens: 120 }])
  const lines = parts.rules + parts.tools + 26000 + 300 + 200 + 400 + 500 + 120
  expect(lines).toBe(COST.tokens)
})

test('the list names the files agents read from each folder, About you with Edit, and a heavy server in amber', () => {
  showTokenCounts(true)
  const edits: string[] = []
  act(() =>
    root.render(
      <Tooltip.Provider>
        <EveryMessage cost={COST} folders={['/p/api']} aboutYou="/g/AGENTS.md" editAboutYou={() => edits.push('about')} />
      </Tooltip.Provider>,
    ),
  )
  // A path's folders carry invisible left-to-right marks (PathLabel).
  const lines = [...container.querySelectorAll('li')].map((l) => l.textContent!.replaceAll('\u200e', ''))
  expect(lines).toEqual([
    'Kothar’s rules≈1.3k',
    'Tools≈4k',
    'DaVinci Resolve≈26k',
    'About you · Edit →≈300',
    '~/.claude/CLAUDE.md≈200',
    'Read from api: AGENTS.md, CLAUDE.md≈400',
    'An attached file≈500',
    'Learned · Memory≈120',
  ])
  expect(container.querySelector('[data-every-line="DaVinci Resolve"]')!.className).toContain('text-amber')
  expect(TOOLS_HINT).toContain('The engine’s own aren’t counted')
  act(() => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Edit →')!.click())
  expect(edits).toEqual(['about'])
})

test('without Show token counts, the user’s own lines show, with no count and nothing that’s only there for its count', () => {
  act(() => root.render(<Tooltip.Provider><EveryMessage cost={COST} folders={['/p/api']} /></Tooltip.Provider>))
  expect(container.textContent).toContain('Read from api: AGENTS.md, CLAUDE.md')
  expect(container.textContent).not.toContain('≈')
  expect(container.querySelector('[data-every-line="Kothar’s rules"], [data-every-line="Tools"]')).toBeNull()
  // A heavy MCP server is one the user can turn off, so it stays.
  expect(container.querySelector('[data-every-line="DaVinci Resolve"]')).not.toBeNull()
  // Without About you's path, it's listed like any other instruction file.
  expect(container.textContent).not.toContain('About you')
})

test('without Show token counts and with nothing of the user’s own, one line says so', () => {
  const cost: ToolCost = { ...COST, sections: [{ id: 'context', source: 'context', label: 'Instructions', tokens: 10, items: [{ name: 'Role of this chat', tokens: 10, source: 'core' }] }] }
  const draw = () => act(() => root.render(<Tooltip.Provider><EveryMessage cost={cost} folders={[]} /></Tooltip.Provider>))
  draw()
  expect(container.textContent).toBe(ONLY_KOTHARS)
  act(() => showTokenCounts(true))
  draw()
  expect([...container.querySelectorAll('li')].map((l) => l.textContent)).toEqual(['Kothar’s rules≈10', 'Tools≈0'])
})

test('the Tools and context page shows In every message for the picked space, before By source', () => {
  const space = { id: 'c1', name: 'Payments API', folders: ['/p/api'], files: [] } as unknown as ChatView
  const opened: string[] = []
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ToolsPage
          engines={[]}
          accounts={[]}
          extensions={[]}
          modelLists={{ chat: [], planning: [], searching: [], workers: [] }}
          workFolder={{ defaultPath: '/w', canSandbox: true }}
          chooseWorkFolder={() => {}}
          chats={[space]}
          aboutYou={{ section: 'agents', path: '/g/AGENTS.md', from: 'global', text: 'x' }}
          openPage={(page) => opened.push(page)}
          connected
          send={() => {}}
        />
      </Tooltip.Provider>,
    ),
  )
  act(() => receiveToolCost({ type: 'toolCost', cost: COST }))
  const every = container.querySelector('#section-tools-every')!
  expect(every.textContent).toContain('Read from api: AGENTS.md, CLAUDE.md')
  expect(every.compareDocumentPosition(container.querySelector('#section-tools-sources')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  act(() => [...every.querySelectorAll('button')].find((b) => b.textContent === 'Edit →')!.click())
  expect(opened).toEqual(['agents#section-about-you'])
  // Counts are off, so nothing says what isn't counted.
  expect(container.textContent).not.toMatch(/not counted|aren’t counted/i)
  // The Instructions hint no longer sends you to a Context tab.
  expect(container.innerHTML).not.toContain('Context tab')
})

test('a file attached from inside a folder counts as attached, not as read from the folder', () => {
  const cost: ToolCost = {
    ...COST,
    sections: [
      {
        id: 'context',
        source: 'context',
        label: 'Instructions',
        tokens: 400,
        items: [
          { name: 'Instructions file: /p/api/AGENTS.md', tokens: 300, source: 'context' },
          { name: 'File: /p/api/brief.md', tokens: 100, source: 'context' },
        ],
      },
    ],
  }
  const parts = messageParts(cost, ['/p/api'])
  expect(parts.read).toEqual([{ folder: '/p/api', files: ['AGENTS.md'], tokens: 300 }])
  expect(parts.attached).toEqual({ count: 1, tokens: 100 })
})
