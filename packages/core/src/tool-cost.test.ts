import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import { estimateTokens, formatTokens, toolTokens, type ContextItem, type CoreMessage, type ToolCost } from './shared.ts'
import { toolCostOf } from './tool-cost.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

describe('estimateTokens', () => {
  it('is characters / 4, rounded up', () => {
    expect(estimateTokens('')).toBe(0)
    expect(estimateTokens('abc')).toBe(1)
    expect(estimateTokens('abcd')).toBe(1)
    expect(estimateTokens('abcde')).toBe(2)
  })
  it("counts a tool's name, description and input schema", () => {
    const schema = { type: 'object', properties: { q: { type: 'string' } } }
    expect(toolTokens({ name: 'find', description: 'Finds', schema })).toBe(estimateTokens(`find\nFinds\n${JSON.stringify(schema)}`))
  })
  it('formats as ≈N, ≈N.Nk and ≈Nk', () => {
    expect(formatTokens(840)).toBe('≈840')
    expect(formatTokens(1000)).toBe('≈1k')
    expect(formatTokens(1240)).toBe('≈1.2k')
    expect(formatTokens(12_400)).toBe('≈12k')
  })
})

describe('toolCostOf', () => {
  const tool = (name: string, extension?: string, group?: string) => ({
    name,
    description: `${name} does things\nMore detail`,
    schema: { type: 'object' },
    ...(extension && { extension }),
    ...(group && { group }),
  })
  const names: Record<string, string> = { notes: 'Notes', mcp: 'MCP servers', off: 'Off one' }
  const cost = toolCostOf({
    chat: { id: 'c', name: 'Space', engine: 'fake', engineName: 'Fake' },
    instructions: [
      { source: 'core', label: 'Showing files', text: 'x'.repeat(40) },
      { source: 'extension', label: 'Instructions', text: 'y'.repeat(20), extension: 'notes' },
      { source: 'context', label: 'AGENTS.md: /space', text: 'z'.repeat(8) },
    ],
    tools: [tool('zoom'), tool('write_note', 'notes'), tool('mcp__linear__find', 'mcp', 'Linear')],
    pending: { mcp: ['GitHub'] },
    engineTools: ['Bash', 'Edit'],
    extensionName: (id) => names[id] ?? id,
    declared: [
      { id: 'notes', tools: [tool('write_note')] },
      { id: 'off', tools: [tool('off_tool')] },
      { id: 'mcp', tools: [] },
    ],
  })
  const section = (id: string) => cost.sections.find((s) => s.id === id)!

  it('counts the instructions as joined, item by item, naming whose each is', () => {
    expect(section('context').items).toEqual([
      { name: 'Showing files', tokens: 10, source: 'core' },
      { name: 'Notes: instructions', tokens: 5, source: 'extension' },
      { name: 'AGENTS.md: /space', tokens: 2, source: 'context' },
    ])
    expect(section('context').tokens).toBe(estimateTokens(`${'x'.repeat(40)}\n\n${'y'.repeat(20)}\n\n${'z'.repeat(8)}`))
  })
  it("says whose each instruction part is, so Kothar's own rules sum directly", () => {
    const kothar = section('context').items.filter((item) => item.source === 'core')
    expect(kothar.reduce((total, item) => total + (item.tokens ?? 0), 0)).toBe(10)
  })
  it("groups tools by source, Kothar's own then each extension's, with the first line of each description", () => {
    expect(section('kothar').items).toEqual([{ name: 'zoom', description: 'zoom does things', tokens: toolTokens(tool('zoom')) }])
    expect(section('extension:notes')).toMatchObject({ label: 'Notes', extension: 'notes', items: [{ name: 'write_note' }] })
    expect(section('extension:mcp')).toMatchObject({ items: [{ name: 'mcp__linear__find', group: 'Linear' }], pending: ['GitHub'] })
    expect(cost.sections.some((s) => s.id === 'extension:off')).toBe(false)
  })
  it("lists the engine's tools without counting them, and totals the rest", () => {
    expect(section('engine')).toEqual({ id: 'engine', source: 'engine', label: 'Fake', tokens: 0, items: [{ name: 'Bash' }, { name: 'Edit' }] })
    expect(cost.tokens).toBe(cost.sections.reduce((total, s) => total + s.tokens, 0))
  })
  it("keeps every extension's own tools, on or off", () => {
    expect(Object.keys(cost.declared)).toEqual(['notes', 'off', 'mcp'])
    expect(cost.declared.off![0]).toMatchObject({ name: 'off_tool', description: 'off_tool does things' })
  })
})

describe('Settings → Tools and context', () => {
  function start(extensions: Extension[], options: { mcp?: boolean; chat?: boolean } = {}) {
    const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-toolcost-')))
    cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
    const adapter = { ...createFakeAdapter([], 0), kotharMcp: options.mcp !== false }
    const core = openCore({ garage, adapters: [adapter], defaultEngine: 'fake', machine: sandboxingMachine, extensions })
    cleanups.push(() => core.close(true))
    core.serveMcp('http://127.0.0.1:9/mcp')
    core.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true }, () => {})
    core.handle({ type: 'workFolder.set', path: join(garage, 'work') }, () => {})
    if (options.chat !== false) core.handle({ type: 'chat.create', name: 'Space' }, () => {})
    const get = (chatId?: string) => {
      let cost: ToolCost | undefined
      core.handle({ type: 'toolCost.get', ...(chatId && { chatId }) }, (message: CoreMessage) => {
        if (message.type === 'toolCost') cost = message.cost
        if (message.type === 'error') throw new Error(message.message)
      })
      return cost!
    }
    return { core, garage, get }
  }
  const listings: unknown[] = []
  const maker = (): Extension => ({
    id: 'maker',
    name: 'Maker',
    description: '',
    enabledByDefault: true,
    tools: [{ name: 'make_thing', description: 'Makes a thing', inputSchema: { type: 'object', properties: { title: { type: 'string' } } }, offered: () => true, run: () => 'ok' }],
    toolsFor: (_caller, _context, options) => {
      listings.push(options)
      return [{ name: 'made_for_chat', description: 'Made for this chat', inputSchema: { type: 'object' }, offered: () => true, run: () => 'ok', group: 'Server A' }]
    },
    toolsPending: () => ['Server B'],
    instructions: () => 'Use the maker well.',
  })
  const off: Extension = {
    id: 'idle',
    name: 'Idle',
    description: '',
    enabledByDefault: false,
    tools: [{ name: 'idle_tool', description: 'Idles', inputSchema: { type: 'object' }, offered: () => true, run: () => 'ok' }],
  }

  it("counts a space's instructions and tools, asking extensions only to list theirs", () => {
    const t = start([maker(), off])
    listings.splice(0)
    const cost = t.get()
    expect(cost.chat).toMatchObject({ name: 'Space', engine: 'fake' })
    expect(listings.length).toBeGreaterThan(0)
    expect(listings.every((options) => JSON.stringify(options) === '{"listing":true}')).toBe(true)
    const maker_ = cost.sections.find((s) => s.extension === 'maker')!
    expect(maker_.items.map((i) => [i.name, i.group])).toEqual([
      ['make_thing', undefined],
      ['made_for_chat', 'Server A'],
    ])
    expect(maker_.pending).toEqual(['Server B'])
    expect(cost.sections.find((s) => s.id === 'kothar')!.items.map((i) => i.name)).toContain('forget')
    const context = cost.sections.find((s) => s.id === 'context')!
    expect(context.items.map((i) => i.name)).toContain('Maker: instructions')
    expect(context.items.map((i) => i.name)).toContain('Where you can write')
    expect(cost.sections.some((s) => s.extension === 'idle')).toBe(false)
    expect(cost.declared.idle!.map((i) => i.name)).toEqual(['idle_tool'])
    expect(cost.tokens).toBeGreaterThan(0)
  })

  it('counts the global AGENTS.md with the rest', () => {
    const t = start([])
    const before = t.get().tokens
    writeFileSync(join(t.garage, 'AGENTS.md'), 'Always answer in French. '.repeat(40))
    const after = t.get()
    expect(after.tokens - before).toBeGreaterThanOrEqual(estimateTokens('Always answer in French. '.repeat(40).trim()))
  })

  it("gives an engine without Kothar's MCP server no Kothar tools", () => {
    const cost = start([maker()], { mcp: false }).get()
    expect(cost.sections.some((s) => s.source === 'kothar' || s.source === 'extension')).toBe(false)
  })

  it('says whose sessions these are only when there is a chat', () => {
    const cost = start([off], { chat: false }).get()
    expect(cost.chat).toBeUndefined()
    expect(cost.sections).toEqual([])
    expect(cost.declared.idle).toHaveLength(1)
  })
})

describe('the Context tab’s counts', () => {
  it('match Settings → Tools and context, item by item', () => {
    const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-ctxcount-')))
    cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
    const core = openCore({ garage, adapters: [{ ...createFakeAdapter([], 0), kotharMcp: true }], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [] })
    cleanups.push(() => core.close(true))
    core.serveMcp('http://127.0.0.1:9/mcp')
    core.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true }, () => {})
    core.handle({ type: 'workFolder.set', path: join(garage, 'work') }, () => {})
    const folder = join(garage, 'project')
    mkdirSync(folder)
    writeFileSync(join(folder, 'AGENTS.md'), 'Use pnpm. '.repeat(30))
    writeFileSync(join(folder, 'CLAUDE.md'), 'Prefer small commits. '.repeat(20))
    const notes = join(garage, 'notes.txt')
    writeFileSync(notes, 'Deploy on Fridays only.\n')
    writeFileSync(join(garage, 'AGENTS.md'), 'Answer briefly.')
    core.handle({ type: 'chat.create', name: 'Space', folders: [folder], files: [notes] }, () => {})
    const chatId = core.chats()[0]!.id
    let items: ContextItem[] = []
    let cost: ToolCost | undefined
    core.handle({ type: 'context.get', chatId }, (m: CoreMessage) => void (m.type === 'chat.context' && (items = m.items)))
    core.handle({ type: 'toolCost.get', chatId }, (m: CoreMessage) => void (m.type === 'toolCost' && (cost = m.cost)))
    const counted = Object.fromEntries(cost!.sections.find((s) => s.id === 'context')!.items.map((i) => [i.name, i.tokens]))
    const folderItem = items.find((i) => i.section === 'folders')!
    expect(folderItem.instructions!.map((f) => f.tokens)).toEqual([estimateTokens('Use pnpm. '.repeat(30).trim()), estimateTokens('Prefer small commits. '.repeat(20).trim())])
    expect(folderItem.tokens).toBe(counted[`Instructions file: ${join(folder, 'AGENTS.md')}`]! + counted[`Instructions file: ${join(folder, 'CLAUDE.md')}`]!)
    const fileItem = items.find((i) => i.section === 'files')!
    expect(fileItem.tokens).toBe(counted[`File: ${notes}`])
    expect(items.find((i) => i.path === join(garage, 'AGENTS.md'))!.tokens).toBe(estimateTokens('Answer briefly.'))
  })
})
