import type { ChatDetail, ExtensionContext, ExtensionView, MemoryMessage } from '@kothar/extension-api'
import { describe, expect, it } from 'vitest'
import { isNode, keyOf, parseKey, rollingMap, treeMap, treeOutline } from './map.ts'
import { createMemoryPanels, GROUP_EVERY, GROUP_HISTORY, MAP_ID, NO_SUMMARIES_TEXT, RECENT_LABEL, STATS_HINT, WAITING_TEXT, stripHtml, TAB_ID, totalsOf } from './panel.ts'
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
    const view = memoryView(messages, summaries, { zoom: true })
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

  // The tab's two groups, each a stack: its heading over its line, then its rows.
  type Stack = Extract<ExtensionView, { type: 'stack' }>
  const groupsOf = (view: ExtensionView) => (view as Stack).children.filter((v): v is Stack => v.type === 'stack')
  const titleOf = (group: Stack) => ((group.children[0] as Stack).children[0] as { text: string }).text

  it('the tab is two groups: In every message, with how many of the latest go in full, then In the full history', async () => {
    const { tab, chat: c, context } = setup('tree', chat(200))
    const view = await tab.render(c, context)
    const [every, history] = groupsOf(view)
    expect([every!, history!].map(titleOf)).toEqual([GROUP_EVERY.text, GROUP_HISTORY.text])
    // How many of the latest go in full is a row of its own (label, count), with the older ones in its tooltip.
    const recent = every!.children.find((v) => v.type === 'row' && json(v).includes(RECENT_LABEL)) as Extract<ExtensionView, { type: 'row' }>
    const [label, count] = recent.children as { text: string; hint?: string }[]
    expect(label!.text).toBe(RECENT_LABEL)
    expect(count!.text).toMatch(/^[\d,]+ in full$/)
    expect(count!.hint).toMatch(/^The latest [\d,]+ messages of this chat go to the next session word for word; the [\d,]+ older ones go as summaries or one line each\.$/)
    expect(label!.hint).toBe(count!.hint)
    // The strip and the parts list are under In the full history.
    expect(json(history)).toContain('How the messages are sent')
    expect(json(every)).not.toContain('How the messages are sent')
  })

  it('spaces the tab more between groups than inside one', async () => {
    const { tab, chat: c, context } = setup('tree', chat(200))
    const view = (await tab.render(c, context)) as Stack
    // The groups are 20 apart with a divider between, their rows 12 apart, and a heading 4 above its line.
    expect(view.gap).toBe('loose')
    expect(view.children.map((v) => v.type)).toEqual(['stack', 'divider', 'stack'])
    for (const group of groupsOf(view)) {
      expect(group.gap).toBe('relaxed')
      expect((group.children[0] as Stack).gap).toBe('tight')
    }
    // In the full history: the chip and its strip are one group (8 apart), then the list, then the totals.
    const log = groupsOf(view)[1]!.children[1] as Stack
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

  it('says an empty chat has nothing, and a short one fits in full', async () => {
    const empty = setup('rolling', [])
    const history = groupsOf(await empty.tab.render(empty.chat, empty.context)).at(-1)!
    expect(history.children.at(-1)!.type).toBe('empty')
    const short = setup('rolling', chat(3, 100))
    expect(json(await short.tab.render(short.chat, short.context))).toContain('fits in full')
    expect(json(await short.tab.render(short.chat, short.context))).toContain('All 3 in full')
    expect(json(await short.map.render(short.chat, short.context))).toContain('fits in full')
  })

  it('draws the tree as a chart, and shows a picked block and a picked message whole', async () => {
    const messages = chat(200)
    const { map, chat: c, context } = setup('tree', messages)
    const before = (await map.render(c, context)) as Extract<ExtensionView, { type: 'stack' }>
    const icicle = (view: ExtensionView) => (view as Extract<ExtensionView, { type: 'stack' }>).children.find((v) => v.type === 'icicle') as Extract<ExtensionView, { type: 'icicle' }>
    expect(icicle(before).rows.at(-1)!.label).toBe('Next session')
    expect(icicle(before).rows[0]!.cells[0]).toMatchObject({ key: '0+128', text: 'S0+128' })
    expect(json(before)).toContain('Pick a block')

    await map.onAction!({ name: 'pick', value: keyOf(0, 64) }, c, context)
    const block = await map.render(c, context)
    expect(icicle(block).selected).toBe('0+64')
    expect(icicle(block).marked).toContain('0+32')
    expect(json(block)).toContain('Messages #0–63')
    expect(json(block)).toContain('Zoom into messages')

    await map.onAction!({ name: 'read', value: keyOf(0, 64) }, c, context)
    expect(json(await map.render(c, context))).toContain('Show 20 more')
    await map.onAction!({ name: 'more' }, c, context)
    expect(json(await map.render(c, context))).toContain('40 of 64 shown')

    // A message too small for the chart's rows moves the chart to a block that shows it.
    await map.onAction!({ name: 'pick', value: keyOf(0, 1) }, c, context)
    const leaf = await map.render(c, context)
    expect(icicle(leaf).selected).toBe('0+1')
    expect(icicle(leaf).rows.some((row) => row.cells.some((cell) => cell.key === '0+1'))).toBe(true)
    expect(json(leaf)).toContain('Message #0')
    expect(json(leaf)).toContain('Not summarized yet')
    expect(json(leaf)).toContain('message 0 ')
  })

  it('says a short chat in tree mode fits in full, once', async () => {
    const short = setup('tree', chat(3, 100))
    const view = (await short.map.render(short.chat, short.context)) as ExtensionView
    expect(view.type).toBe('empty')
    expect(json(view)).toContain('fits in full')
  })

  it('shows the rolling summary and what it covers', async () => {
    const messages = chat(100)
    const { map, tab, chat: c, context } = setup('rolling', messages, { upTo: 40, at: at(39), text: 'THE SUMMARY' })
    expect(json(await tab.render(c, context))).toContain('Summaries')
    await map.onAction!({ name: 'pick', value: 'summary' }, c, context)
    const view = (await map.render(c, context)) as Extract<ExtensionView, { type: 'split' }>
    expect(json(view.main)).toContain('THE SUMMARY')
    expect(json(view.main)).toContain('Summary of messages #0–39')
    expect(json(view.side)).toContain('"Full"')
  })

  it('forgets what was opened when told', async () => {
    const { map, chat: c, context, panels } = setup('tree', chat(200))
    await map.onAction!({ name: 'pick', value: keyOf(0, 4) }, c, context)
    expect(json(await map.render(c, context))).toContain('Messages #0–3')
    panels.forget(c.id)
    expect(json(await map.render(c, context))).not.toContain('Messages #0–3')
  })

  it('sums the parts by kind and draws them in the strip', () => {
    const messages = chat(100)
    const map = rollingMap(messages, { upTo: 40, at: at(39), text: 'S' })
    expect(totalsOf(map).reduce((sum, total) => sum + total.count, 0)).toBe(100)
    const html = stripHtml(map, { from: 0, to: 40 })
    expect(html).toContain('class="summary"')
    expect(html).toContain('class="full"')
    expect(html).toContain('prefers-color-scheme:dark')
  })
})
