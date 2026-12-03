// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ClientMessage, ExtensionInfo, ToolCost } from '@kothar/core/shared'
import { ExtensionTools, receiveToolCost, useToolCost } from './settings/tool-cost.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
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
  expect(container.querySelector('h3')!.textContent).toBe('Tools it adds≈300 tokens')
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
