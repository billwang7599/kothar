import type { ChatDetail, ExtensionContext, ExtensionView, MemoryMessage } from '@kothar/extension-api'
import { describe, expect, it } from 'vitest'
import { isNode, keyOf, nodeOf, parseKey, rollingMap, treeMap, treeOutline } from './map.ts'
import { bandsOf } from './explore.ts'
import {
  BROWSE_LABEL,
  createMemoryPanels,
  CUT_GROUP_TEXT,
  fullSplitText,
  HOW_TITLE,
  labelKinds,
  MAP_ID,
  NO_MESSAGES_TEXT,
  NO_SUMMARIES_TEXT,
  PART_HINT,
  PART_LABEL,
  RECENT_LABEL,
  spanWhen,
  STATS_HINT,
  stripHtml,
  TAB_ID,
  totalsOf,
  WAITING_TEXT,
  when,
} from './panel.ts'
import { rollingView, type Rolling } from './rolling.ts'
import { memoryView, openSummaries, type Summary } from './tree.ts'

// Fixtures only: summaries are written by hand, never by a model.
const at = (id: number) => new Date(Date.UTC(2026, 10, 6) + id * 60_000).toISOString()
const chat = (count: number, chars = 2_000): MemoryMessage[] =>
  Array.from({ length: count }, (_, id) => ({ id, kind: id % 2 ? 'talk' : 'user', at: at(id), text: `message ${id} `.padEnd(chars, '.') }))

const summariesOf = (records: Summary[] = []) => {
  let text = records.map((record) => JSON.stringify(record) + '\n').join('')
  return openSummaries({ read: () => text, append: (more) => void (text += more), write: (all) => void (text = all) })
}
// Every block of the log summarized, except those `skip` picks.
const fullTree = (messages: MemoryMessage[], skip: (id: number, n: number) => boolean = () => false) => {
  const records: Summary[] = []
  for (let n = 1; n <= messages.length; n *= 2) {
    for (let id = 0; id + n <= messages.length; id += n) {
      if (!skip(id, n)) records.push({ id, n, text: `S${id}+${n}`, at: messages[id + n - 1]!.at })
    }
  }
  return summariesOf(records)
}

const covers = (parts: { from: number; to: number }[], count: number) => {
  let next = 0
  for (const part of parts) {
    expect(part.from).toBe(next)
    next = part.to
  }
  expect(next).toBe(count)
}

describe('treeMap', () => {
  it('says a short chat fits in full', () => {
    const messages = chat(4, 100)
    const map = treeMap(messages, summariesOf())
    expect(map.whole).toBe(true)
    expect(map.parts).toEqual([expect.objectContaining({ kind: 'full', from: 0, to: 4 })])
  })

  it('marks summaries, pending blocks and the tail, covering the whole log in order', () => {
    const messages = chat(200)
    const map = treeMap(messages, fullTree(messages))
    covers(map.parts, 200)
    expect(map.whole).toBe(false)
    expect(map.parts[0]!.kind).toBe('summary')
    expect(map.parts.at(-1)!.kind).toBe('full')
    expect(map.parts.some((part) => part.kind === 'pending')).toBe(false)

    const missing = treeMap(messages, summariesOf())
    covers(missing.parts, 200)
    expect(missing.parts[0]!.kind).toBe('pending')
  })

  it('counts what is sent the same as the view text', () => {
    const messages = chat(300)
    const summaries = fullTree(messages, (id, n) => n === 64 && id === 64)
    const map = treeMap(messages, summaries)
    // Each item is joined by one or two newlines; the map counts one per item and two per full message.
    const view = memoryView(messages, summaries)
    expect(Math.abs(map.sent - view.length)).toBeLessThan(map.parts.length * 4 + 40)
    expect(map.chars).toBe(messages.reduce((sum, m) => sum + m.text.length, 0))
  })
})

describe('rollingMap', () => {
  it('says a short chat fits in full', () => {
    const map = rollingMap(chat(3, 100), undefined)
    expect(map.whole).toBe(true)
    expect(map.parts).toEqual([expect.objectContaining({ kind: 'full', from: 0, to: 3 })])
  })

  it('shows the summary, what it covers, the lines and the latest in full', () => {
    const messages = chat(100)
    const rolling: Rolling = { upTo: 40, at: at(39), text: 'SUMMARY' }
    const map = rollingMap(messages, rolling)
    covers(map.parts, 100)
    expect(map.parts.map((part) => part.kind)).toEqual(['summary', 'lines', 'full'])
    expect(map.parts[0]).toMatchObject({ from: 0, to: 40 })
    expect(rollingView(messages, rolling, true)).toContain('SUMMARY')
  })

  it('marks messages too far back for the lines as left out', () => {
    const messages = chat(400)
    const map = rollingMap(messages, { upTo: 10, at: at(9), text: 'SUMMARY' })
    covers(map.parts, 400)
    expect(map.parts.map((part) => part.kind)).toEqual(['summary', 'left out', 'lines', 'full'])
    expect(map.parts[1]!.sent).toBe(0)
    expect(rollingView(messages, { upTo: 10, at: at(9), text: 'SUMMARY' }, true)).toContain(
      `messages 10 to ${map.parts[1]!.to - 1} are not summarized yet`,
    )
  })
})

describe('treeOutline', () => {
  it('starts at the view’s lines and opens a node into its halves, down to messages', () => {
    const messages = chat(200)
    const summaries = fullTree(messages)
    const top = treeOutline(messages, summaries, new Set())
    expect(top.every((row) => row.depth === 0)).toBe(true)
    const first = top[0]!
    expect(first.n).toBeGreaterThan(1)
    expect(first.text).toBe(`S${first.id}+${first.n}`)

    const opened = treeOutline(messages, summaries, new Set([first.key, keyOf(first.id, first.n / 2)]))
    expect(opened.slice(0, 4).map((row) => [row.key, row.depth])).toEqual([
      [first.key, 0],
      [keyOf(first.id, first.n / 2), 1],
      [keyOf(first.id, first.n / 4), 2],
      [keyOf(first.id + first.n / 4, first.n / 4), 2],
    ])
    expect(opened.length).toBe(top.length + 4)
  })

  it('marks nodes whose summary isn’t written as pending, with a stand-in text', () => {
    const messages = chat(200)
    const summaries = fullTree(messages, (id, n) => id === 0 && n <= 2)
    const top = treeOutline(messages, summaries, new Set())[0]!
    const path = new Set<string>()
    for (let n = top.n; n >= 2; n /= 2) path.add(keyOf(0, n))
    const rows = treeOutline(messages, summaries, path)
    const pending = rows.filter((row) => row.state === 'pending').map((row) => row.key)
    expect(pending).toContain(keyOf(0, 2))
    expect(pending).toContain(keyOf(0, 1))
    expect(rows.find((row) => row.key === keyOf(2, 2))!.state).toBe('summary')
    expect(rows.find((row) => row.key === keyOf(0, 1))!.text).toContain('message 0')
  })

  it('stays quick on a 10,000-message chat, walking only what is open', () => {
    const messages = chat(10_000, 300)
    const summaries = fullTree(messages)
    const started = performance.now()
    const rows = treeOutline(messages, summaries, new Set())
    expect(rows.length).toBeLessThan(400)
    expect(performance.now() - started).toBeLessThan(2_000)
  })

  it('checks node keys', () => {
    expect(parseKey('8+4')).toEqual({ id: 8, n: 4 })
    expect(parseKey('x')).toBeUndefined()
    expect(isNode(16, 8, 4)).toBe(true)
    expect(isNode(16, 6, 4)).toBe(false)
    expect(isNode(16, 16, 1)).toBe(false)
    expect(isNode(16, 0, 3)).toBe(false)
  })
})

describe('counts with tool calls', () => {
  // Each turn: a question, two tool calls with their output, the reply. 6 messages, 2 of them the conversation.
  const KINDS = ['user', 'tool', 'echo', 'tool', 'echo', 'talk'] as const
  const withTools = (turns: number): MemoryMessage[] =>
    Array.from({ length: turns * 6 }, (_, id) => ({ id, kind: KINDS[id % 6]!, at: at(id), text: `m ${id} `.padEnd(2_000, '.') }))

  it('counts the conversation only, in the bands, the totals and the map, with every id still in one run', () => {
    const messages = withTools(150)
    const map = treeMap(messages, fullTree(messages))
    covers(map.parts, messages.length)
    expect(map.count).toBe(300)
    expect(totalsOf(map).reduce((sum, t) => sum + t.count, 0)).toBe(300)
    expect(bandsOf(map).reduce((sum, band) => sum + band.count, 0)).toBe(300)
  })

  it('says so in the tab and the popup, and lists no tool calls in the popup', async () => {
    const messages = withTools(150)
    const summaries = fullTree(messages)
    const panels = createMemoryPanels({ mode: () => 'tree', messages: () => messages, tree: () => summaries, rolling: () => undefined })
    const [tab, popup] = panels.panels
    const c = { id: 'c1' } as ChatDetail
    const context = { host: {} } as unknown as ExtensionContext
    const text = JSON.stringify(await tab!.render(c, context))
    expect(text).toContain('"300 messages"')
    expect(text).toContain(JSON.stringify(STATS_HINT.messages))
    expect(STATS_HINT.messages).toMatch(/tool calls/)
    // Zoomed into a short stretch, the list is the conversation's messages only.
    await tab!.onAction!({ name: 'pick', value: 'range:0-48' }, c, context)
    const list = JSON.stringify(await popup!.render(c, context))
    expect(list).toContain('"label":"You","detail":"' + when(messages[0]!.at) + '","hint":"Message 0"')
    expect(list).toContain('"hint":"Message 5"')
    expect(list).not.toMatch(/"label":"Tool (call|output)"/)
  })
})

describe('the panels', () => {
  // counts: Show token counts on (the host gives an estimate); off by default, as in Settings.
  const setup = (mode: 'tree' | 'rolling', messages: MemoryMessage[], rolling?: Rolling, counts = false) => {
    const summaries = fullTree(messages, (id, n) => n === 1 && id < 2)
    const panels = createMemoryPanels({
      mode: () => mode,
      messages: () => messages,
      tree: () => summaries,
      rolling: () => rolling,
    })
    const [tab, map] = panels.panels
    const chatOf = { id: 'c1' } as ChatDetail
    const estimateTokens = (text: string) => (counts ? { tokens: Math.ceil(text.length / 4), label: '≈0' } : undefined)
    const context = { host: { estimateTokens } } as unknown as ExtensionContext
    return { tab: tab!, map: map!, chat: chatOf, context, panels }
  }
  const json = (view: unknown) => JSON.stringify(view)

  it('the stats around the rows explain themselves on hover: the mode, the message count, Next session', async () => {
    const { tab, chat: c, context } = setup('tree', chat(200), undefined, true)
    const text = json(await tab.render(c, context))
    const hinted = (pattern: RegExp, hint: string) => {
      const found = [...text.matchAll(/\{"type":"(?:text|badge)"[^{}]*\}/g)].map((m) => JSON.parse(m[0]) as { text: string; hint?: string })
      const view = found.find((v) => pattern.test(v.text))
      expect(view, String(pattern)).toBeDefined()
      expect(view!.hint).toBe(hint)
    }
    hinted(/^Summary tree$/, STATS_HINT.mode.tree)
    hinted(/^200 messages$/, STATS_HINT.messages)
    hinted(/^Next session: ≈[\d.k]+ tokens of memory$/, STATS_HINT.total)

    const rolling = setup('rolling', chat(200))
    expect(json(await rolling.tab.render(rolling.chat, rolling.context))).toContain(JSON.stringify(STATS_HINT.mode.rolling))
    // A few words each, as every tooltip.
    for (const hint of [STATS_HINT.mode.tree, STATS_HINT.mode.rolling, STATS_HINT.messages, STATS_HINT.total]) {
      expect(hint.split(/\s+/).length).toBeLessThanOrEqual(8)
    }
  })

  it('shows no ≈tokens or character counts while Show token counts is off (the default), and sizes once it’s on', async () => {
    for (const mode of ['tree', 'rolling'] as const) {
      const off = setup(mode, chat(200))
      const offText = json(await off.tab.render(off.chat, off.context)) + json(await off.map.render(off.chat, off.context))
      expect(offText, mode).not.toMatch(/tokens|chars|Next session:/)
      const on = setup(mode, chat(200), undefined, true)
      const onText = json(await on.tab.render(on.chat, on.context))
      expect(onText, mode).toMatch(/Next session: ≈[\d.k]+ tokens of memory"/)
      expect(onText, mode).toMatch(/chars, sent as ≈[\d.k]+ tokens/)
    }
  })

  // The tab: Learned and Browse history, then the fold with everything about how it works.
  type Stack = Extract<ExtensionView, { type: 'stack' }>
  type Section = Extract<ExtensionView, { type: 'section' }>
  const partsOf = (view: ExtensionView) => (view as Stack).children as [Stack, Section]

  it('the tab starts with Browse history, and the slider and the map wait folded under How memory works', async () => {
    const { tab, chat: c, context } = setup('tree', chat(200))
    const [top, how] = partsOf(await tab.render(c, context))
    expect(json(top)).toContain(BROWSE_LABEL)
    expect(json(top)).not.toMatch(/How the messages are sent|in full/)
    expect(how).toMatchObject({ type: 'section', title: HOW_TITLE, open: false })
    // How many of the latest go in full is a row of its own (label, count), with the older ones in its tooltip.
    const rows = (how.children[0] as Stack).children
    const recent = rows.find((v) => v.type === 'row' && json(v).includes(RECENT_LABEL)) as Extract<ExtensionView, { type: 'row' }>
    const [label, count] = recent.children as { text: string; hint?: string }[]
    expect(label!.text).toBe(RECENT_LABEL)
    expect(count!.text).toMatch(/^[\d,]+ in full$/)
    expect(count!.hint).toMatch(/^The latest [\d,]+ messages of this chat go to the next session word for word; the [\d,]+ older ones go as summaries or one line each\.$/)
    expect(label!.hint).toBe(count!.hint)
    expect(json(how)).toContain('How the messages are sent')
    // The way in is said once.
    expect(json(how)).not.toContain(BROWSE_LABEL)
  })

  it('How memory works stays as the user left it, in every chat', async () => {
    let open = false
    const panels = createMemoryPanels({
      mode: () => 'tree',
      messages: () => chat(4),
      tree: () => summariesOf(),
      rolling: () => undefined,
      howOpen: () => open,
      setHowOpen: (_context, value) => void (open = value),
    }).panels
    const context = {} as ExtensionContext
    const folded = async (id: string) => !partsOf(await panels[0]!.render({ id } as ChatDetail, context))[1].open
    expect(await folded('c1')).toBe(true)
    const [, how] = partsOf(await panels[0]!.render({ id: 'c1' } as ChatDetail, context))
    await panels[0]!.onAction!({ name: how.fold!, value: { key: how.key!, open: true } }, { id: 'c1' } as ChatDetail, context)
    expect([await folded('c1'), await folded('c2')]).toEqual([false, false])
    await panels[0]!.onAction!({ name: how.fold!, value: { key: how.key!, open: false } }, { id: 'c2' } as ChatDetail, context)
    expect(await folded('c1')).toBe(true)
  })

  it('a chat with no messages says so, with no history to browse', async () => {
    const { tab, chat: c, context } = setup('tree', [])
    const [top, how] = partsOf(await tab.render(c, context))
    expect(json(top)).toContain(NO_MESSAGES_TEXT)
    expect(json(top)).not.toContain(BROWSE_LABEL)
    expect(json(how)).not.toContain('How the messages are sent')
  })

  it('spaces the tab more between groups than inside one', async () => {
    const { tab, chat: c, context } = setup('tree', chat(200))
    const view = (await tab.render(c, context)) as Stack
    // The fold is 20 below, the rows of a group 12 apart.
    expect(view.gap).toBe('loose')
    const [top, how] = partsOf(view)
    const inside = how.children[0] as Stack
    expect([top.gap, inside.gap]).toEqual(['relaxed', 'relaxed'])
    // The map: the chip and its strip are one group (8 apart), then the list, then the totals.
    const log = inside.children.at(-1) as Stack
    expect(log.gap).toBe('relaxed')
    expect(log.children.map((v) => v.type)).toEqual(['stack', 'list', 'stack'])
    expect((log.children[0] as Stack).children.map((v) => v.type)).toEqual(['row', 'html'])
    // The strip is padded inside its frame, so the bar and its #0 and last labels don't touch the frame's edge.
    const strip = (log.children[0] as Stack).children[1] as { html: string; height: number }
    expect(strip.html).toContain('body{padding:8px}')
    expect(strip.height).toBe(58)
  })

  it('has a tab and a popup map', () => {
    const { tab, map } = setup('tree', chat(10))
    expect(tab.id).toBe(TAB_ID)
    expect(map.id).toBe(MAP_ID)
    expect(map.placement).toBe('popup')
  })

  it('says a long chat has no summaries yet, under its strip, until one is written', async () => {
    const messages = chat(200)
    const none = createMemoryPanels({ mode: () => 'tree', messages: () => messages, tree: () => summariesOf(), rolling: () => undefined })
    expect(json(await none.panels[0]!.render({ id: 'c1' } as ChatDetail, {} as ExtensionContext))).toContain(NO_SUMMARIES_TEXT)
    const { tab, chat: c, context } = setup('tree', messages)
    expect(json(await tab.render(c, context))).not.toContain(NO_SUMMARIES_TEXT)
  })

  it('says older messages wait for summaries in plain words, never as a count of the whole tree', async () => {
    // 80 long messages: the tree has 158 blocks (80 + 40 + 20 + … + 1), which once read "158 summaries still to write".
    const messages = chat(80)
    const render = async (summaries: ReturnType<typeof summariesOf>) => {
      const panels = createMemoryPanels({ mode: () => 'tree', messages: () => messages, tree: () => summaries, rolling: () => undefined })
      const chatOf = { id: 'c1' } as ChatDetail
      const context = { host: { estimateTokens: () => undefined } } as unknown as ExtensionContext
      return {
        tab: json(await panels.panels[0]!.render(chatOf, context)),
        all: json(await panels.panels[0]!.render(chatOf, context)) + json(await panels.panels[1]!.render(chatOf, context)),
      }
    }
    // None written: the tab says only the no-summaries line, not both (the larger window has only the plain one).
    const none = await render(summariesOf())
    expect(none.tab).toContain(NO_SUMMARIES_TEXT)
    expect(none.tab).not.toContain(WAITING_TEXT)
    // The oldest third unwritten: the next session gets stand-ins for them, so the plain line shows.
    const some = (await render(fullTree(messages, (id) => id < 32))).all
    expect(some).toContain(WAITING_TEXT)
    expect(some).not.toContain(NO_SUMMARIES_TEXT)
    // Every block the next session reads is written: nothing to say, even with blocks it doesn't read still unwritten.
    const done = (await render(fullTree(messages, (id, n) => n === 1 && id < 2))).all
    expect(done).not.toContain(WAITING_TEXT)
    for (const text of [none.all, some, done]) expect(text).not.toMatch(/still to write|\d+ summaries/)
  })

  it('says a short chat fits in full', async () => {
    const short = setup('rolling', chat(3, 100))
    expect(json(await short.tab.render(short.chat, short.context))).toContain('fits in full')
    expect(json(await short.tab.render(short.chat, short.context))).toContain('All 3 in full')
    expect(json(await short.map.render(short.chat, short.context))).toContain('fits in full')
  })

  type Icicle = Extract<ExtensionView, { type: 'icicle' }>
  const find = <T extends ExtensionView['type']>(view: unknown, type: T): Extract<ExtensionView, { type: T }> | undefined => {
    if (!view || typeof view !== 'object') return undefined
    if ((view as { type?: string }).type === type) return view as Extract<ExtensionView, { type: T }>
    for (const value of Object.values(view)) {
      const found = Array.isArray(value) ? value.map((v) => find(v, type)).find(Boolean) : find(value, type)
      if (found) return found
    }
    return undefined
  }

  it('opens on the whole chat as a few groups, zooms in level by level to the messages, and steps back out', async () => {
    const messages = chat(200)
    const { map, chat: c, context } = setup('tree', messages)
    const top = await map.render(c, context)
    // 200 messages: 13 groups of 16 (the last cut at the chat's end), one cell each on the bar, one row each below.
    const bar = find(top, 'icicle') as Icicle
    expect(bar.rows).toHaveLength(1)
    expect(bar.rows[0]!.label).toBe('Groups of 16')
    expect(bar.rows[0]!.cells.map((cell) => cell.key)).toEqual([...Array.from({ length: 12 }, (_, i) => `${i * 16}-${i * 16 + 16}`), '192-200'])
    expect(bar.range).toBe('zoom')
    expect(find(top, 'breadcrumb')!.items.map((item) => item.label)).toEqual(['Whole chat'])
    expect(find(top, 'breadcrumb')!.up).toBeUndefined()
    const groups = find(top, 'list')!
    expect(groups.items[0]).toMatchObject({ label: spanWhen(at(0), at(15)), hint: 'Messages 0–15', detail: '16 messages', description: 'S0+16', action: { name: 'zoom', value: '0-16' } })
    expect(groups.items.at(-1)!.description).toBe('The newest messages, not one group yet.')

    // Into a group: its own summary, then its messages, since 16 is short enough to list.
    await map.onAction!({ name: 'zoom', value: '16-32' }, c, context)
    const group = await map.render(c, context)
    expect(find(group, 'breadcrumb')!.items.map((item) => item.label)).toEqual(['Whole chat', spanWhen(at(16), at(31))])
    expect(json(group)).toContain('Summary of these 16 messages')
    expect(json(group)).toContain('Agents open it with zoom(16, 16)')
    expect((find(group, 'icicle') as Icicle).rows[0]!.label).toBe('Messages')
    expect(find(group, 'list')!.items[0]).toMatchObject({ label: 'You', detail: when(at(16)), hint: 'Message 16', action: { name: 'open', value: 16 } })

    // A message, whole, with its neighbours a step away; out again lands on it.
    await map.onAction!({ name: 'open', value: 20 }, c, context)
    const message = await map.render(c, context)
    expect(find(message, 'breadcrumb')!.items.map((item) => item.label)).toEqual(['Whole chat', spanWhen(at(16), at(31)), when(at(20))])
    expect(json(message)).toContain('Agents open it with zoom(20)')
    expect(json(message)).toContain('message 20 ')
    await map.onAction!({ name: 'up' }, c, context)
    expect((find(await map.render(c, context), 'icicle') as Icicle).selected).toBe('20-21')
    await map.onAction!({ name: 'up' }, c, context)
    const back = await map.render(c, context)
    expect(find(back, 'breadcrumb')!.items).toHaveLength(1)
    expect((find(back, 'icicle') as Icicle).selected).toBe('16-32')
    expect(find(back, 'list')!.items.find((item) => item.selected)?.label).toBe(spanWhen(at(16), at(31)))
  })

  it('zooms into a dragged stretch, and goes back to any level from the breadcrumb', async () => {
    const { map, chat: c, context } = setup('tree', chat(2000))
    // Dragged across the bar: any stretch, not only one block.
    await map.onAction!({ name: 'zoom', value: '384-1152' }, c, context)
    await map.onAction!({ name: 'zoom', value: '512-576' }, c, context)
    const deep = await map.render(c, context)
    const crumbs = find(deep, 'breadcrumb')!
    expect(crumbs.items.map((item) => item.label)).toEqual(['Whole chat', spanWhen(at(384), at(1151)), spanWhen(at(512), at(575))])
    expect(crumbs.items[1]!.action).toEqual({ name: 'crumb', value: 1 })
    // A stretch outside the one shown is ignored.
    await map.onAction!({ name: 'zoom', value: '0-64' }, c, context)
    expect(find(await map.render(c, context), 'breadcrumb')!.items).toHaveLength(3)
    await map.onAction!({ name: 'crumb', value: 1 }, c, context)
    expect(find(await map.render(c, context), 'breadcrumb')!.items.map((item) => item.label)).toEqual(['Whole chat', spanWhen(at(384), at(1151))])
    await map.onAction!({ name: 'crumb', value: 0 }, c, context)
    expect(find(await map.render(c, context), 'breadcrumb')!.items).toHaveLength(1)
  })

  it('reads only the groups on screen, so a huge chat opens as cheaply as a small one', async () => {
    const messages = chat(14_703, 10)
    const summaries = fullTree(messages, () => false)
    let reads = 0
    const counted = { ...summaries, get: (id: number, n: number) => (reads++, summaries.get(id, n)) }
    const panels = createMemoryPanels({ mode: () => 'tree', messages: () => messages, tree: () => counted, rolling: () => undefined })
    const [, map] = panels.panels
    const c = { id: 'big' } as ChatDetail
    const context = { host: { estimateTokens: () => undefined } } as unknown as ExtensionContext
    const view = await map!.render(c, context)
    // At most 17 groups on the bar and in the list, whatever the length.
    expect((find(view, 'icicle') as Icicle).rows[0]!.cells.length).toBeLessThanOrEqual(17)
    expect(find(view, 'list')!.items.length).toBeLessThanOrEqual(17)
    // The view (what the next session gets) reads its own few hundred lines; the popup adds a few per group, never
    // one per summary in the tree (about 2 × 14,703).
    expect(reads).toBeLessThan(3000)
    expect(JSON.stringify(view).length).toBeLessThan(20_000)
  })

  it('lists a short stretch’s messages a page at a time', async () => {
    const { map, chat: c, context } = setup('tree', chat(200))
    await map.onAction!({ name: 'zoom', value: '0-64' }, c, context)
    const first = await map.render(c, context)
    expect(find(first, 'list')!.items).toHaveLength(20)
    expect(json(first)).toContain('Show 20 more')
    expect(json(first)).toContain('20 of 64 shown')
    await map.onAction!({ name: 'more' }, c, context)
    expect(find(await map.render(c, context), 'list')!.items).toHaveLength(40)
    // The bar still shows every message of the stretch, to click any of them.
    expect((find(first, 'icicle') as Icicle).rows[0]!.cells).toHaveLength(64)
  })

  it('opens on the stretch a row of the tab names', async () => {
    const messages = chat(200)
    const { tab, map, chat: c, context } = setup('tree', messages)
    const rows = find(await tab.render(c, context), 'list')!.items
    const full = rows.find((row) => row.label.startsWith('Word for word'))!
    expect(full.label).toMatch(/^Word for word · \d+$/)
    expect(full.hint).toBe(PART_HINT.full)
    await map.onAction!({ name: 'pick', value: (full.action as { value: string }).value }, c, context)
    const view = await map.render(c, context)
    expect(find(view, 'breadcrumb')!.items).toHaveLength(2)
    // The summaries reach back to #0: their row opens the whole chat.
    const summarized = rows.find((row) => row.label.startsWith('Summarized'))!
    await map.onAction!({ name: 'pick', value: (summarized.action as { value: string }).value }, c, context)
    expect(find(await map.render(c, context), 'breadcrumb')!.items).toHaveLength(1)
  })

  it('names the parts in a couple of words, with a count, and says what each means in one short sentence', async () => {
    const { tab, chat: c, context } = setup('tree', chat(200))
    const rows = find(await tab.render(c, context), 'list')!.items
    for (const row of rows) expect(row.label).toMatch(/^[A-Z][a-z ]+ · [\d,]+$/)
    for (const hint of Object.values(PART_HINT)) {
      expect(hint.split(/\s+/).length).toBeLessThanOrEqual(12)
      expect(hint).toMatch(/\.$/)
    }
  })

  it('says a short chat in tree mode fits in full, once', async () => {
    const short = setup('tree', chat(3, 100))
    const view = (await short.map.render(short.chat, short.context)) as ExtensionView
    expect(view.type).toBe('empty')
    expect(json(view)).toContain('fits in full')
    // An empty state: a short title and one quiet sentence, not a paragraph in a big box.
    const empty = view as Extract<ExtensionView, { type: 'empty' }>
    expect(empty.title).toBe('Nothing summarized yet')
    expect(empty.text.split(/[.;:]\s/).length).toBeLessThanOrEqual(2)
    expect(empty.text.length).toBeLessThanOrEqual(90)
  })

  it('shows the rolling summary and what it covers', async () => {
    const messages = chat(100)
    const { map, tab, chat: c, context } = setup('rolling', messages, { upTo: 40, at: at(39), text: 'THE SUMMARY' })
    expect(json(await tab.render(c, context))).toContain('Summarized · 40')
    await map.onAction!({ name: 'pick', value: 'summary' }, c, context)
    const view = (await map.render(c, context)) as Extract<ExtensionView, { type: 'split' }>
    expect(json(view.main)).toContain('THE SUMMARY')
    expect(json(view.main)).toContain('Summary of the first 40 messages')
    expect(json(view.side)).toContain('"Full"')
  })

  it('forgets what was opened when told', async () => {
    const { map, chat: c, context, panels } = setup('tree', chat(200))
    await map.onAction!({ name: 'zoom', value: '0-16' }, c, context)
    const zoomed = `Messages ${spanWhen(at(0), at(15))}`
    expect(json(await map.render(c, context))).toContain(zoomed)
    panels.forget(c.id)
    expect(json(await map.render(c, context))).not.toContain(zoomed)
  })

  it('sums the parts by kind and draws them in the strip', () => {
    const messages = chat(100)
    const map = rollingMap(messages, { upTo: 40, at: at(39), text: 'S' })
    expect(totalsOf(map).reduce((sum, total) => sum + total.count, 0)).toBe(100)
    const html = stripHtml(map, { from: 0, to: 40 })
    expect(html).toContain('class="summary"')
    expect(html).toContain('class="full"')
    // Light and dark through light-dark(), which follows Kothar's scheme (the page's color-scheme, from its tokens);
    // a frame's prefers-color-scheme is the computer's in a browser tab.
    expect(html).toContain('--full:light-dark(#2563d9,#8a9dc4)')
    expect(html).not.toContain('prefers-color-scheme')
  })

  it("writes the strip's ends in the app's text font, like the popup's times", () => {
    const html = stripHtml(rollingMap(chat(10), { upTo: 4, at: at(3), text: 'S' }))
    expect(html).toMatch(/body\{font:var\(--k-text-xs,11px\) var\(--k-font,/)
  })

  it('draws the strip as an estimate: one band per kind, however the runs interleave', () => {
    const messages = chat(600)
    // Every other block unwritten, so summaries, stand-ins and own-word lines alternate along the log.
    const map = treeMap(messages, fullTree(messages, (id, n) => n >= 2 && (id / n) % 2 === 1))
    expect(map.parts.length).toBeGreaterThan(5)
    const html = stripHtml(map)
    const bands = [...html.matchAll(/<i class="([a-z-]+)" style="flex:(\d+) 1 0"><\/i>/g)].map((m) => [m[1], Number(m[2])] as const)
    expect(new Set(bands.map(([kind]) => kind)).size).toBe(bands.length)
    expect(bands.reduce((sum, [, count]) => sum + count, 0)).toBe(600)
    expect(bands.map(([kind]) => kind)).toEqual(bandsOf(map).map((band) => band.kind.replace(' ', '-')))
  })
})

describe('the Memory popup in plain words (ME-01, ME-03, ME-04, ME-06)', () => {
  const json = (view: unknown) => JSON.stringify(view)
  const find = <T extends ExtensionView['type']>(view: unknown, type: T): Extract<ExtensionView, { type: T }> | undefined => {
    if (!view || typeof view !== 'object') return undefined
    if ((view as { type?: string }).type === type) return view as Extract<ExtensionView, { type: T }>
    for (const value of Object.values(view)) {
      const found = Array.isArray(value) ? value.map((v) => find(v, type)).find(Boolean) : find(value, type)
      if (found) return found
    }
    return undefined
  }
  const setup = (messages: MemoryMessage[], nextIds?: number[]) => {
    const summaries = fullTree(messages, (id, n) => n === 1 && id < 2)
    const panels = createMemoryPanels({
      mode: () => 'tree',
      messages: () => messages,
      tree: () => summaries,
      rolling: () => undefined,
      ...(nextIds && {
        full: () => ({ value: 4, from: 'default' as const, fallback: 4 }),
        nextFull: () => ({ ids: new Set(nextIds) }),
      }),
    })
    const [tab, map] = panels.panels
    const context = { host: { estimateTokens: () => undefined } } as unknown as ExtensionContext
    return { tab: tab!, map: map!, chat: { id: 'c1' } as ChatDetail, context }
  }

  it('titles stretches, cells and the axis by when they were written, never by message numbers', async () => {
    const { map, chat: c, context } = setup(chat(200))
    const top = await map.render(c, context)
    const bar = find(top, 'icicle')!
    for (const cell of bar.rows[0]!.cells) expect(cell.label).not.toMatch(/#/)
    expect(bar.rows[0]!.cells[1]!.hint).toBe('Messages 16–31')
    expect(bar.ends!.join(' ')).not.toMatch(/#/)
    for (const item of find(top, 'list')!.items) expect(item.label).not.toMatch(/#\d/)
    // The tab's strip too: its ends are the first and last message's times.
    const { tab } = setup(chat(200))
    const strip = find(await tab.render(c, context), 'html')!
    expect(strip.html).toContain(`<span>${when(at(0))}</span>`)
    expect(strip.html).not.toContain('<span>#0</span>')
  })

  it('adds a group’s numbers only when two would read the same', async () => {
    // A burst: every message in the same minute.
    const burst = chat(200).map((message) => ({ ...message, at: at(0) }))
    const { map, chat: c, context } = setup(burst)
    const labels = find(await map.render(c, context), 'list')!.items.map((item) => item.label)
    expect(new Set(labels).size).toBe(labels.length)
    expect(labels[1]).toBe(`${when(at(0))} · 16–31`)
  })

  it('says a time span once where its halves share it', () => {
    const local = (h: number, m: number, day = 7) => new Date(2026, 11, day, h, m).toISOString()
    expect(spanWhen(local(15, 35), local(16, 10))).toBe('Dec 7, 3:35 – 4:10 PM')
    expect(spanWhen(local(11, 50), local(12, 10))).toBe('Dec 7, 11:50 AM – 12:10 PM')
    expect(spanWhen(local(15, 35), local(15, 35))).toBe('Dec 7, 3:35 PM')
    expect(spanWhen(local(15, 35), local(13, 2, 9))).toBe('Dec 7, 3:35 PM – Dec 9, 1:02 PM')
  })

  it('has a button into the popup, not only legend-like rows', async () => {
    const { tab, chat: c, context } = setup(chat(200))
    const view = await tab.render(c, context)
    const buttons: Extract<ExtensionView, { type: 'button' }>[] = []
    const walk = (v: unknown) => {
      if (!v || typeof v !== 'object') return
      if ((v as { type?: string }).type === 'button') buttons.push(v as Extract<ExtensionView, { type: 'button' }>)
      for (const value of Object.values(v)) (Array.isArray(value) ? value : [value]).forEach(walk)
    }
    walk(view)
    expect(buttons.find((b) => b.label === BROWSE_LABEL)).toMatchObject({ popup: MAP_ID, action: { name: 'pick', value: 'range:' } })
  })

  it('says why Word for word counts more than Messages in full', async () => {
    const messages = chat(200)
    const { tab, chat: c, context } = setup(messages, [194, 195, 196, 197, 198, 199])
    const rows = find(await tab.render(c, context), 'list')!.items
    const full = rows.find((row) => row.key === 'full')!
    expect(full.label).toBe(`${PART_LABEL.full} · 6`)
    expect(full.description).toBe(fullSplitText(4, 2))
    expect(fullSplitText(4, 2)).toBe('4 from Messages in full, plus the 2 newest')
    // Nothing to explain when they match.
    const same = setup(messages, [196, 197, 198, 199])
    const row = find(await same.tab.render(same.chat, same.context), 'list')!.items.find((r) => r.key === 'full')!
    expect(row.description).toBeUndefined()
  })

  it('shows a stand-in with You and Agent, while agents keep the user: and talk: tags', async () => {
    const messages = chat(200)
    // The first 16 messages have no summaries at any level, so their group shows the cut-short stand-in.
    const summaries = fullTree(messages, (id, n) => id < 16 && n <= 16)
    const { chat: c, context } = setup(messages)
    const panels = createMemoryPanels({ mode: () => 'tree', messages: () => messages, tree: () => summaries, rolling: () => undefined })
    const popup = panels.panels[1]!
    const first = find(await popup.render(c, context), 'list')!.items[0]!
    expect(first.description).toMatch(/^Not summarized yet\. You: message 0 /)
    expect(first.description).toContain(' Agent: message ')
    expect(first.description).not.toMatch(/\b(user|talk): /)
    // One level in: the stretch's own line reads the same way.
    await popup.onAction!({ name: 'zoom', value: '0-16' }, c, context)
    const inside = json(await popup.render(c, context))
    expect(inside).toContain('agents get this cut-short stand-in')
    expect(inside).toMatch(/"text":"You: message 0 /)
    expect(inside).not.toMatch(/"text":"(user|talk): /)
    // What agents get is unchanged.
    expect(nodeOf(messages, summaries, 0, 16)).toMatchObject({ state: 'pending', text: expect.stringMatching(/^user: message 0 .* talk: message /) })
  })

  it('renames only the tags, not the same words in a message', () => {
    expect(labelKinds('user: wants x talk: did y work: found z note: cut')).toBe('You: wants x Agent: did y Subagent: found z Agent (cut off): cut')
    expect(labelKinds('user: tell the user: hi, a note: here')).toBe('You: tell the user: hi, a note: here')
    expect(labelKinds('user: see User: as written')).toBe('You: see User: as written')
  })

  it('opens a part’s stretch named for its row, counts what’s in view, and says a cut group’s gap in plain words', async () => {
    const messages = chat(200)
    const { map, chat: c, context } = setup(messages)
    await map.onAction!({ name: 'pick', value: 'range:0-141:lines' }, c, context)
    const view = await map.render(c, context)
    expect(find(view, 'breadcrumb')!.items.map((item) => item.label)).toEqual(['Whole chat', PART_LABEL.lines])
    expect(json(view)).toContain('"141 of 200 messages"')
    const last = find(view, 'list')!.items.at(-1)!
    expect(last.description).toBe(CUT_GROUP_TEXT)
    expect(json(view)).not.toContain('reaches past this stretch')
  })
})
