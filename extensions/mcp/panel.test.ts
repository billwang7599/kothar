import type { ExtensionView } from '@kothar/extension-api'
import { describe, expect, it } from 'vitest'
import { SEARCH_FROM, filtered, matchOf, renderTab, subtitleOf, type TabServer } from './panel.ts'

const SETTINGS = 'kothar:settings/extension:mcp'
const ADD = 'kothar:settings/extension:mcp#setting-extension-mcp-add'
const server = (id: string, change: Partial<TabServer> = {}): TabServer => ({ id, name: id[0]!.toUpperCase() + id.slice(1), on: true, reach: 'every', tools: ['a', 'b'], ...change })
const draw = (servers: TabServer[], state: { open?: string[]; query?: string } = {}) =>
  renderTab(servers, { open: new Set(state.open), query: state.query ?? '', settings: SETTINGS, add: ADD }) as Extract<ExtensionView, { type: 'stack' }>
const lists = (view: ReturnType<typeof draw>) => view.children.filter((c) => c.type === 'list')
const keys = (view: ReturnType<typeof draw>) => lists(view).flatMap((l) => l.items.map((i) => i.key))
const many = (n: number) => Array.from({ length: n }, (_, i) => server(`server${i}`))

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

  it('toggles only by its switch; the row itself unfolds', () => {
    const [row] = lists(draw([server('linear')]))[0]!.items
    expect(row).toMatchObject({ label: 'Linear', action: { name: 'open', value: 'linear' }, button: { switch: true, pressed: true, action: { name: 'off', value: 'linear' } } })
    expect(row).not.toHaveProperty('hint')
    const needs = lists(draw([server('github', { problem: 'Needs sign-in' })]))[0]!.items[0]!
    expect(needs).toMatchObject({ dot: 'warning', link: { text: 'Fix in Settings', url: SETTINGS } })
    expect(needs).not.toHaveProperty('button')
  })
})

describe('unfolding a server', () => {
  it('lists its tools under its row, in a short scrolling list, and keeps the rows in order', () => {
    const view = draw([server('a'), server('b', { tools: ['create_issue', 'list_issues'] }), server('c')], { open: ['b'] })
    expect(keys(view)).toEqual(['a', 'b', 'c'])
    expect(view.children.map((c) => c.type)).toEqual(['list', 'stack', 'list', 'link'])
    const tools = view.children[1] as Extract<ExtensionView, { type: 'stack' }>
    expect(tools.children[0]).toMatchObject({ type: 'stack', maxHeight: expect.any(Number), children: [{ type: 'text', text: 'create_issue', mono: true, tone: 'muted' }, { type: 'text', text: 'list_issues', mono: true, tone: 'muted' }] })
    expect(tools.children[1]).toEqual({ type: 'link', text: 'Open in Settings', url: SETTINGS })
    expect(lists(view)[0]!.items[0]).not.toHaveProperty('selected')
    expect(lists(view)[0]!.items[1]).toMatchObject({ selected: true })
  })

  it('says so when it has no tools, or hasn’t started yet', () => {
    expect(JSON.stringify(draw([server('a', { tools: [] })], { open: ['a'] }))).toContain('No tools')
    expect(JSON.stringify(draw([server('a', { tools: undefined })], { open: ['a'] }))).toContain('Its tools show once it has started')
  })
})

describe('searching servers', () => {
  it(`shows a search box only from ${SEARCH_FROM} servers`, () => {
    expect(draw(many(SEARCH_FROM - 1)).children.some((c) => c.type === 'search')).toBe(false)
    expect(draw(many(SEARCH_FROM)).children[0]).toMatchObject({ type: 'search', placeholder: 'Search servers', action: 'search', submit: 'top' })
    // Under the threshold, an old query filters nothing.
    expect(keys(draw(many(3), { query: 'zzz' }))).toHaveLength(3)
  })

  it('filters by name as you type, highlights the match, and says when nothing matches', () => {
    const servers = [...many(6), server('linear'), server('github')]
    const view = draw(servers, { query: 'LIN' })
    expect(keys(view)).toEqual(['linear'])
    expect(lists(view)[0]!.items[0]).toMatchObject({ marks: [[0, 3]] })
    const none = draw(servers, { query: 'figma' })
    expect(keys(none)).toEqual([])
    expect(none.children).toContainEqual({ type: 'text', small: true, tone: 'faint', text: 'No servers match' })
    expect(matchOf('DaVinci Resolve', ' resolve ')).toEqual([[8, 15]])
    expect(filtered(servers, 'git').map((s) => s.server.id)).toEqual(['github'])
  })
})

describe('no servers', () => {
  it('says so, with Add servers… to the row in Settings whose button of the same name adds them', () => {
    expect(draw([]).children).toEqual([{ type: 'empty', text: 'No MCP servers yet' }, { type: 'link', text: 'Add servers…', url: ADD }])
  })
})
