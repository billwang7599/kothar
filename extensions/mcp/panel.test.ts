import type { ExtensionView } from '@kothar/extension-api'
import { describe, expect, it } from 'vitest'
import { renderTab, subtitleOf, type TabServer } from './panel.ts'

const SETTINGS = 'kothar:settings/extension:mcp'
const server = (id: string, change: Partial<TabServer> = {}): TabServer => ({ id, name: id[0]!.toUpperCase() + id.slice(1), on: true, reach: 'every', tools: ['a', 'b'], ...change })
const draw = (servers: TabServer[]) => renderTab(servers, { settings: SETTINGS }) as Extract<ExtensionView, { type: 'stack' }>
const lists = (view: ReturnType<typeof draw>) => view.children.filter((c) => c.type === 'list')

describe('a server row', () => {
  it('says what it gives, where, or why it can’t', () => {
    expect(subtitleOf(server('linear', { tools: ['x'] }))).toBe('1 tool · every space')
    expect(subtitleOf(server('linear', { reach: 'space' }))).toBe('2 tools · this space only')
    expect(subtitleOf(server('linear', { reach: 'inherited' }))).toBe('2 tools · on in this space')
    expect(subtitleOf(server('linear', { tools: undefined }))).toBe('Starts when first used · every space')
    expect(subtitleOf(server('linear', { on: false, problem: 'Needs sign-in' }))).toBe('Off')
    expect(subtitleOf(server('linear', { problem: 'Needs sign-in' }))).toBe('Needs sign-in')
    expect(subtitleOf(server('linear', { on: false, pending: true }))).toBe('From your next message')
  })

  it('toggles only by its switch', () => {
    const [row] = lists(draw([server('linear')]))[0]!.items
    expect(row).toMatchObject({ label: 'Linear', button: { switch: true, pressed: true, action: { name: 'off', value: 'linear' } } })
    expect(row).not.toHaveProperty('hint')
    expect(row).not.toHaveProperty('action')
    const needs = lists(draw([server('github', { problem: 'Needs sign-in' })]))[0]!.items[0]!
    expect(needs).toMatchObject({ dot: 'warning', link: { text: 'Fix in Settings', url: SETTINGS } })
    expect(needs).not.toHaveProperty('button')
  })
})

describe('no servers', () => {
  it('says so, with where to add them', () => {
    expect(draw([]).children).toEqual([{ type: 'empty', text: 'No MCP servers yet' }, { type: 'link', text: 'Add servers in Settings', url: SETTINGS }])
  })
})
