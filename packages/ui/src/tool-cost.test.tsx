// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { showTokenCounts } from './token-counts.ts'
import type { ClientMessage, ExtensionInfo, ToolCost } from '@kothar/core/shared'
import type { ChatView } from './state.ts'
import { ExtensionTools, receiveToolCost, useToolCost } from './settings/tool-cost.tsx'
import { ToolsPage } from './settings/tools-page.tsx'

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

const extension = (id: string, enabled = true) => ({ id, name: id, enabled, values: {} }) as unknown as ExtensionInfo

const COST: ToolCost = {
  chat: { id: 'c', name: 'Space', engine: 'fake', engineName: 'Fake' },
  tokens: 900,
  sections: [
    {
      id: 'extension:notes',
      source: 'extension',
      label: 'Notes',
      extension: 'notes',
      tokens: 300,
      items: [
        { name: 'write_note', description: 'Writes a note', tokens: 180 },
        { name: 'read_note', description: 'Reads one', tokens: 120 },
      ],
    },
    {
      id: 'extension:mcp',
      source: 'extension',
      label: 'MCP servers',
      extension: 'mcp',
      tokens: 90,
      items: [{ name: 'mcp__linear__find', description: '[Linear] Finds issues', tokens: 90, group: 'Linear' }],
      pending: ['GitHub'],
    },
  ],
  declared: {
    notes: [{ name: 'write_note', description: 'Writes a note', tokens: 180 }],
    off: [{ name: 'off_tool', description: 'Idles', tokens: 40 }],
    plain: [],
    mcp: [],
  },
}

function Page({ id, enabled = true, send }: { id: string; enabled?: boolean; send: (m: ClientMessage) => void }) {
  const ext = extension(id, enabled)
  const cost = useToolCost(send, true, [ext])
  return <ExtensionTools extension={ext} cost={cost} />
}

function render(id: string, enabled = true) {
  const sent: ClientMessage[] = []
  act(() =>
    root.render(
      <Tooltip.Provider>
        <Page id={id} enabled={enabled} send={(m) => sent.push(m)} />
      </Tooltip.Provider>,
    ),
  )
  act(() => receiveToolCost({ type: 'toolCost', cost: COST }))
  return sent
}

const rows = () => [...container.querySelectorAll('li')].map((li) => li.textContent)

test('asks the core for the count, and lists the tools an extension adds with each ≈tokens and the total', () => {
  const sent = render('notes')
  expect(sent).toEqual([{ type: 'toolCost.get' }])
  expect(container.querySelector('h3')!.textContent).toBe('Tools it adds')
  expect(container.querySelector('h3')!.parentElement!.textContent).toBe('Tools it adds≈300 tokens')
  expect(rows()).toEqual(['write_noteWrites a note≈180', 'read_noteReads one≈120'])
})

test("shows an MCP server's tools under its name, and a server not listed yet as not counted yet", () => {
  render('mcp')
  expect(container.textContent).toContain('Linear')
  expect(rows()).toEqual(['mcp__linear__find[Linear] Finds issues≈90'])
  expect(container.textContent).toContain('GitHubnot counted yet')
})

test("lists an off extension's own tools, and says when one adds none", () => {
  render('off', false)
  expect(rows()).toEqual(['off_toolIdles≈40'])
  act(() => root.unmount())
  root = createRoot(container)
  render('plain')
  expect(container.textContent).toContain('Adds no tools.')
})

test('a community extension whose code hasn’t run says how to see its tools, never that it has none', () => {
  const show = (enabled: boolean, running?: string) => {
    const ext: ExtensionInfo = { ...extension('plain', enabled), community: { version: '1.0.0', author: 'Someone', uses: [], source: 'marketplace', ...(running && { running }) } }
    act(() => root.render(<Tooltip.Provider><ExtensionTools extension={ext} cost={COST} /></Tooltip.Provider>))
    return container.querySelector('p')!.textContent
  }
  expect(show(false)).toBe('Turn it on to see its tools.')
  expect(show(true)).toBe('Its tools show here once it starts.')
  expect(show(true, '1.0.0')).toBe('Adds no tools.')
  expect(show(false, '1.0.0')).toBe('Adds no tools.')
})

const PAGE_COST: ToolCost = {
  ...COST,
  tokens: 1590,
  sections: [
    { id: 'context', source: 'context', label: 'Instructions', tokens: 1200, items: [{ name: 'Where you can write', tokens: 1200 }] },
    ...COST.sections,
  ],
}

function renderPage() {
  const sent: ClientMessage[] = []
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
          connected
          send={(m) => sent.push(m)}
        />
      </Tooltip.Provider>,
    ),
  )
  act(() => receiveToolCost({ type: 'toolCost', cost: PAGE_COST }))
  return sent
}

// What a person or a screen reader can get at: not what only keeps its room.
const readable = () => {
  const copy = container.cloneNode(true) as HTMLElement
  copy.querySelectorAll('[inert]').forEach((el) => el.remove())
  return copy.textContent!
}

for (const connected of [true, false])
  test(`a space picked but not counted yet never shows the last one's figures (${connected ? 'connected' : 'not connected'})`, () => {
    const other = `not-counted-${connected}`
    const space = (id: string, name: string) => ({ id, name, folders: [], archived: false }) as unknown as ChatView
    act(() =>
      root.render(
        <Tooltip.Provider>
          <ToolsPage
            engines={[]}
            accounts={[]}
            extensions={[]}
            chats={[space('c', 'Space'), space(other, 'Other space')]}
            modelLists={{ chat: [], planning: [], searching: [], workers: [] }}
            workFolder={{ defaultPath: '/w', canSandbox: true }}
            chooseWorkFolder={() => {}}
            connected={connected}
            send={() => {}}
          />
        </Tooltip.Provider>,
      ),
    )
    act(() => receiveToolCost({ type: 'toolCost', cost: PAGE_COST }))
    expect(readable()).toContain('1.6k tokens')
    const picker = container.querySelector<HTMLElement>('[role="combobox"]')!
    Element.prototype.scrollIntoView = () => {}
    const press = (el: Element, key: string) => act(() => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
    press(picker, 'ArrowDown')
    press([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent!.includes('Other space'))!, 'Enter')
    expect(picker.textContent).toContain('Other space')
    for (const old of ['1.6k', 'Fake', 'Instructions', 'Notes', 'MCP servers', 'write_note']) expect(readable()).not.toContain(old)
    expect(container.querySelector('[data-testid="tools-total"] [role="status"]')!.textContent).toBe(
      connected ? 'Counting…' : 'Can’t be counted right now: Kothar isn’t connected.',
    )
    act(() => receiveToolCost({ type: 'toolCost', for: other, cost: { ...PAGE_COST, chat: { ...PAGE_COST.chat!, id: other, name: 'Other space' }, tokens: 4200 } }))
    expect(readable()).toContain('4.2k tokens')
    expect(container.querySelector('[inert]')).toBeNull()
  })

const summaries = () => [...container.querySelectorAll('summary')].map((s) => s.textContent)

test('Tools and context totals what a session gets, then each source folded, biggest first', () => {
  const sent = renderPage()
  expect(sent).toEqual([{ type: 'toolCost.get' }])
  expect(container.querySelector('[data-testid="tools-total"]')!.textContent).toBe('≈1.6k tokens before your first message')
  expect(container.textContent).toContain('Not counted: Fake’s own instructions and tools, and the conversation.')
  expect(summaries()).toEqual(['Instructions1 part≈1.2k tokens', 'Notes2 tools≈300 tokens', 'MCP servers1 tool · 1 not counted yet≈90 tokens'])
  expect([...container.querySelectorAll('details')].every((d) => !d.open)).toBe(true)
})

test('the filter keeps the sources with a matching tool, opened', () => {
  renderPage()
  const input = container.querySelector('input[type="search"]') as HTMLInputElement
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'read')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(summaries()).toEqual(['Notes1 tool≈300 tokens'])
  expect(container.querySelector('details')!.open).toBe(true)
  expect([...container.querySelectorAll('#section-tools-sources li')].map((li) => li.textContent)).toEqual(['read_noteReads one≈120'])
})

test('the sources sit in one card with hairlines between them, not a card each; Engine tools says why it isn’t counted', () => {
  renderPage()
  const card = container.querySelector('[data-testid="tools-sources"]')!
  const folds = [...container.querySelectorAll('details')]
  expect(folds.length).toBe(3)
  expect(folds.every((d) => d.parentElement === card)).toBe(true)
  expect(folds.some((d) => /shadow|bg-elevated|rounded/.test(d.className))).toBe(false)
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
          engineTools={{ enabled: true, engines: [] }}
          connected
          send={() => {}}
        />
      </Tooltip.Provider>,
    ),
  )
  const engine = container.querySelector('#section-engine-tools')!
  expect(engine.querySelector('[data-section-hint]')!.textContent).toBe('Fake sends these itself, so they aren’t counted.')
})
