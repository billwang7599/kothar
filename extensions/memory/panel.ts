import type { ChatDetail, ExtensionAction, ExtensionContext, ExtensionListItem, ExtensionPanel, ExtensionTone, ExtensionView, MemoryMessage } from '@kothar/extension-api'
import {
  frameFor,
  fullKey,
  isFrame,
  latestFrame,
  outerFrame,
  parseFullKey,
  partsOf,
  STATE_HINT,
  STATE_LABEL,
  STATE_TONE,
  treeChart,
  type Block,
  type CellState,
  type Chart,
} from './chart.ts'
import {
  approxTokens,
  isNode,
  keyOf,
  parseKey,
  rollingMap,
  treeMap,
  ZOOMABLE,
  type MapPart,
  type MemoryMap,
  type NodeState,
  type PartKind,
} from './map.ts'
import { MEMORY_NAME } from './name.ts'
import { rollingParts, type Rolling } from './rolling.ts'
import { oneLine, type Summaries } from './tree.ts'

// The Memory panels: a short tab in the right sidebar (what the next session sees, in sizes) and a popup map (the
// summary tree as an icicle chart, chart.ts, or the rolling summary and the messages after it). Read-only. What the user opened and
// picked is kept per chat in memory only; nothing is written.

export const TAB_ID = 'memory'
export const MAP_ID = 'memory-map'
// The longest message text the map shows whole; past it, the rest is cut (the log on disk keeps it all).
export const MESSAGE_SHOWN_CHARS = 20_000

type Mode = 'tree' | 'rolling'
export type PanelDeps = {
  mode(context: ExtensionContext): Mode
  messages(context: ExtensionContext, chatId: string): MemoryMessage[]
  tree(context: ExtensionContext, chatId: string): Summaries
  rolling(context: ExtensionContext, chatId: string, messages: MemoryMessage[]): Rolling | undefined
  // Learned (learned-panel.ts): what the agent noted itself, drawn at the top of the tab, and its learned-* actions.
  learned?(chat: ChatDetail, context: ExtensionContext): ExtensionView
  learnedAction?(action: ExtensionAction, chat: ChatDetail, context: ExtensionContext): boolean
}

// The tab's two groups: what every session gets, and the log the agent can zoom into.
export const GROUP_EVERY = { text: 'In every message', about: 'Learned and the latest messages, in full.' }
// The row under Learned saying how many of the latest messages go in full; it belongs to the chat's history.
export const RECENT_LABEL = 'Latest messages'
export const GROUP_HISTORY = { text: 'In the full history', about: 'The whole log. Agents zoom into it when they need more.' }

const MODE_LABEL: Record<Mode, string> = { tree: 'Summary tree', rolling: 'Rolling summary' }

export const PART_LABEL: Record<PartKind, string> = {
  full: 'In full',
  summary: 'Summaries',
  pending: 'Not summarized yet',
  lines: 'One line each',
  'left out': 'Left out',
}
const PART_TONE: Record<PartKind, ExtensionTone> = {
  full: 'accent',
  summary: 'success',
  pending: 'warning',
  lines: 'muted',
  'left out': 'faint',
}
// Said on hover of a part's row: what it means for the agent.
const PART_HINT: Record<PartKind, string> = {
  full: 'Sent word for word',
  summary: 'Summaries agents can zoom back into',
  pending: 'A clipped stand-in until summaries are written',
  lines: 'Each message as one short line',
  'left out': 'Agents see only that they exist',
}
// Said on screen when the left-out messages are opened.
const LEFT_OUT_TEXT = 'Newer than the summary and too far back for the lines: the agent sees only that they exist, and can zoom them by id.'
const ORDER: PartKind[] = ['summary', 'pending', 'lines', 'left out', 'full']
// Said on hover of the stats around the rows: a few words each, what the number means.
export const STATS_HINT = {
  mode: {
    tree: 'One-line summaries agents can zoom into',
    rolling: 'One summary, rewritten as messages leave',
  } satisfies Record<Mode, string>,
  messages: 'Numbered from #0, oldest on the left',
  total: 'Before instructions, Learned and tools',
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`
export const formatChars = (chars: number) =>
  chars < 1000 ? `${chars}` : chars < 1_000_000 ? `${(chars / 1000).toFixed(chars < 10_000 ? 1 : 0)}k` : `${(chars / 1_000_000).toFixed(1)}M`
export const rangeText = (from: number, to: number) => (to - from === 1 ? `#${from}` : `#${from}–${to - 1}`)
// Show token counts (Settings → Appearance), off by default: the host gives an estimate for any text while it's on and
// undefined while it's off. While off, the panels show no ≈tokens and no character counts; a host without
// estimateTokens (a test's) counts as off.
const countsShown = (context: ExtensionContext) =>
  typeof context.host?.estimateTokens === 'function' && context.host.estimateTokens('') !== undefined
const tokensText = (chars: number) => `≈${formatChars(approxTokens(chars))} tokens`
// A part's size, only while counts show: "12.6M chars, sent as ≈8.1k tokens".
const sizeText = (chars: number, sent: number) =>
  sent ? `${formatChars(chars)} chars, sent as ${tokensText(sent)}` : `${formatChars(chars)} chars, not sent`

// The strip: the whole log left to right, by message, coloured by how each run is sent. Drawn in a frame of its own
// (html view, theme: true), so its colours are the palette's, written out for light and dark. mark: a range to
// underline, such as the picked node.
export function stripHtml(map: MemoryMap, mark?: { from: number; to: number }) {
  const total = Math.max(1, map.messages)
  const pct = (count: number) => `${((count / total) * 100).toFixed(3)}%`
  const bars = map.parts
    .map((part) => `<i class="${part.kind.replace(' ', '-')}" style="width:${pct(part.to - part.from)}"></i>`)
    .join('')
  const marker = mark ? `<b style="left:${pct(mark.from)};width:${pct(mark.to - mark.from)}"></b>` : ''
  return `<!doctype html><style>
:root{--full:#2563d9;--summary:#3f7a4a;--pending:#9a6400;--lines:#5e626c;--out:#cfcdc4;--muted:#4a4f5c}
@media (prefers-color-scheme:dark){:root{--full:#8a9dc4;--summary:#73b07f;--pending:#d9a24a;--lines:#85847e;--out:#2c2f38;--muted:#a9a8a2}}
html,body{margin:0;background:transparent;overflow:hidden}
body{padding:8px}
body{font:11px ui-monospace,"IBM Plex Mono",monospace;color:var(--muted)}
.bar{display:flex;height:14px;gap:1px;position:relative}
.bar i{display:block;min-width:2px;height:100%}
.full{background:var(--full)}.summary{background:var(--summary)}.pending{background:var(--pending)}
.lines{background:var(--lines)}.left-out{background:repeating-linear-gradient(135deg,var(--out) 0 3px,transparent 3px 6px);outline:1px solid var(--out);outline-offset:-1px}
.track{position:relative;height:4px;margin-top:2px}.track b{position:absolute;top:0;height:3px;min-width:3px;background:var(--muted)}
.ends{display:flex;justify-content:space-between;margin-top:6px}
</style><div class="bar">${bars}</div><div class="track">${marker}</div><div class="ends"><span>#0</span><span>#${map.messages - 1}</span></div>`
}

const strip = (map: MemoryMap, mark?: { from: number; to: number }): ExtensionView => ({
  type: 'html',
  html: stripHtml(map, mark),
  label: `How the ${plural(map.messages, 'message')} of this chat reach the next session`,
  height: 58,
  theme: true,
})

// Totals per kind, for the short tab.
export function totalsOf(map: MemoryMap) {
  const totals = new Map<PartKind, { count: number; chars: number; sent: number }>()
  for (const part of map.parts) {
    const total = totals.get(part.kind) ?? { count: 0, chars: 0, sent: 0 }
    totals.set(part.kind, { count: total.count + part.to - part.from, chars: total.chars + part.chars, sent: total.sent + part.sent })
  }
  return ORDER.flatMap((kind) => (totals.has(kind) ? [{ kind, ...totals.get(kind)! }] : []))
}

// What the chat's history adds to the next session, only while counts show.
const totalLine = (map: MemoryMap, shown: boolean): ExtensionView[] =>
  shown ? [{ type: 'text', small: true, tone: 'muted', text: `Next session: ${tokensText(map.sent)} of memory`, hint: STATS_HINT.total }] : []

const wholeLine: ExtensionView = { type: 'text', text: 'This chat fits in full: nothing is summarized.', tone: 'muted' }
// Under the strip when the summary tree has no summaries yet, so an all-amber strip isn't read as something broken.
export const NO_SUMMARIES_TEXT = 'No summaries yet. They’re written in the background after each turn.'
const noSummariesLine: ExtensionView = { type: 'text', small: true, text: NO_SUMMARIES_TEXT, tone: 'muted' }
// When the next session would get clipped stand-ins for some older lines. No count: the tree's whole to-do list (every
// message, pair, four… about twice the messages) means nothing to the user, and the Not summarized yet row already
// says how many messages wait.
export const WAITING_TEXT = 'Some older messages aren’t summarized yet. That happens in the background after each turn.'
const waitingLine = (map: MemoryMap): ExtensionView | undefined =>
  map.parts.some((part) => part.kind === 'pending') ? { type: 'text', small: true, tone: 'muted', text: WAITING_TEXT } : undefined

// The picks: a tree node's key ("id+n") or a run sent in full ("full:a-b"), or in rolling mode "summary", "left out"
// or a message "m<id>". frame: the block the tree chart is drawn from (none: the whole chat). reading: the node whose
// messages are listed, shown at a time (PAGE more each Show more).
type Picked = string | undefined
type ChatState = { picked: Picked; frame?: Block; reading?: string; shown: number }
const PAGE = 20

export function createMemoryPanels(deps: PanelDeps) {
  const states = new Map<string, ChatState>()
  const stateOf = (chatId: string) => {
    let state = states.get(chatId)
    if (!state) states.set(chatId, (state = { picked: undefined, shown: PAGE }))
    return state
  }

  const mapOf = (context: ExtensionContext, chat: ChatDetail) => {
    const messages = deps.messages(context, chat.id)
    const mode = deps.mode(context)
    if (mode === 'tree') {
      const summaries = deps.tree(context, chat.id)
      return { mode, messages, summaries, map: treeMap(messages, summaries) }
    }
    const rolling = deps.rolling(context, chat.id, messages)
    return { mode, messages, rolling, map: rollingMap(messages, rolling) }
  }

  // The pick that opens a part in the map: its first node or message.
  const pickOfPart = (mode: Mode, part: MapPart): string => {
    if (mode === 'tree') return part.kind === 'full' ? fullKey(part.from, part.to) : keyOf(part.from, largestNodeAt(part))
    if (part.kind === 'summary') return 'summary'
    if (part.kind === 'left out') return 'left out'
    return `m${part.from}`
  }
  // The block the tree's view starts the part with: the largest aligned one from part.from inside the part.
  const largestNodeAt = ({ from, to }: MapPart) => {
    let n = 1
    while (from % (n * 2) === 0 && from + n * 2 <= to) n *= 2
    return n
  }

  const tab: ExtensionPanel = {
    id: TAB_ID,
    title: MEMORY_NAME,
    icon: 'brain',
    render: (chat, context) => memoryTab(chat, context),
    onAction(action, chat, context) {
      if (action.name === 'pick') pick(chat, context, action)
      else deps.learnedAction?.(action, chat, context)
    },
  }

  // The tab, in two groups. In every message: Learned and how many of the latest messages go in full.
  // In the full history: how the whole log reaches the next session, with the map.
  const memoryTab = (chat: ChatDetail, context: ExtensionContext): ExtensionView => {
    const learned = deps.learned?.(chat, context)
    const { map } = mapOf(context, chat)
    const recent = recentLine(map)
    // Spacing, by DESIGN.md's rule of more space between groups than inside one: a heading sits 4 above its line, the
    // rows of a group are 12 apart, and the divider has 20 on either side.
    return {
      type: 'stack',
      gap: 'loose',
      children: [
        group(GROUP_EVERY, [...(learned ? [learned] : []), ...(recent ? [recent] : [])]),
        { type: 'divider' },
        group(GROUP_HISTORY, [logView(chat, context)]),
      ],
    }
  }
  const group = (title: { text: string; about: string }, rows: ExtensionView[]): ExtensionView => ({
    type: 'stack',
    gap: 'relaxed',
    children: [
      {
        type: 'stack',
        gap: 'tight',
        children: [
          { type: 'heading', text: title.text },
          { type: 'text', text: title.about, small: true, tone: 'muted' },
        ],
      },
      ...rows,
    ],
  })

  // How much of the log every message carries, as a row of its own so it doesn't read as part of Learned above it:
  // "Latest messages · 41 in full", with the older ones (summaries or one line each) in its tooltip.
  const recentLine = (map: MemoryMap): ExtensionView | undefined => {
    if (!map.messages) return undefined
    const totals = totalsOf(map)
    const full = totals.find((t) => t.kind === 'full')?.count ?? 0
    const shorter = totals.filter((t) => t.kind !== 'full' && t.kind !== 'left out').reduce((sum, t) => sum + t.count, 0)
    const count = map.whole ? `All ${map.messages.toLocaleString('en-US')} in full` : `${full.toLocaleString('en-US')} in full`
    const hint = map.whole
      ? `Every message of this chat goes to the next session word for word: all ${plural(map.messages, 'message')} fit.`
      : `${full === 1 ? 'The latest message' : `The latest ${plural(full, 'message')}`} of this chat ${full === 1 ? 'goes' : 'go'} to the ` +
        'next session word for word' +
        (shorter ? `; ${shorter === 1 ? 'the older one goes' : `the ${plural(shorter, 'older one')} go`} as summaries or one line each.` : '.')
    return {
      type: 'row',
      justify: 'between',
      children: [
        { type: 'text', text: RECENT_LABEL, hint },
        { type: 'text', small: true, tone: 'muted', text: count, hint },
      ],
    }
  }

  const logView = (chat: ChatDetail, context: ExtensionContext): ExtensionView => {
      const { mode, messages, map } = mapOf(context, chat)
      const shown = countsShown(context)
      if (!messages.length) return { type: 'empty', title: 'No messages yet', text: 'This chat has nothing to remember yet.' }
      const rows: ExtensionListItem[] = totalsOf(map).map(({ kind, count, chars, sent }) => ({
        key: kind,
        label: PART_LABEL[kind],
        detail: plural(count, 'message'),
        ...(shown && { description: sizeText(chars, sent) }),
        dot: PART_TONE[kind],
        hint: PART_HINT[kind],
        popup: MAP_ID,
        action: { name: 'pick', value: pickOfPart(mode, map.parts.find((part) => part.kind === kind)!) },
      }))
      const noSummaries = mode === 'tree' && !map.parts.some((part) => part.kind === 'summary')
      // Only one of the two lines: with no summaries at all, NO_SUMMARIES_TEXT already says they're coming.
      const waiting = mode === 'tree' && !map.whole && !noSummaries ? waitingLine(map) : undefined
      // The chip and its strip as one group, then the list, then the totals, 12 apart.
      return {
        type: 'stack',
        gap: 'relaxed',
        children: [
          {
            type: 'stack',
            gap: 'normal',
            children: [
              {
                type: 'row',
                justify: 'between',
                children: [
                  { type: 'badge', text: MODE_LABEL[mode], hint: STATS_HINT.mode[mode] },
                  { type: 'text', small: true, tone: 'muted', text: plural(messages.length, 'message'), hint: STATS_HINT.messages },
                ],
              },
              strip(map),
              ...(map.whole ? [wholeLine] : noSummaries ? [noSummariesLine] : []),
            ],
          },
          { type: 'list', label: 'How the messages are sent', items: rows },
          {
            type: 'stack',
            gap: 'tight',
            children: [
              ...totalLine(map, shown),
              ...(waiting ? [waiting] : []),
            ],
          },
        ],
      }
  }

  // Picks a node (or a part, in rolling mode). In tree mode the chart moves to show it, if it doesn't, and a list of
  // messages opened for another node closes.
  const pick = (chat: ChatDetail, context: ExtensionContext, action: ExtensionAction) => {
    const state = stateOf(chat.id)
    const value = typeof action.value === 'string' ? action.value : undefined
    state.picked = value
    if (value !== state.reading) [state.reading, state.shown] = [undefined, PAGE]
    // Open map (no pick) starts from the whole chat.
    if (!value) state.frame = undefined
    if (value && deps.mode(context) === 'tree') {
      const messages = deps.messages(context, chat.id)
      state.frame = frameFor(messages, deps.tree(context, chat.id), isFrame(messages.length, state.frame) ? state.frame : undefined, value)
    }
  }

  const STATE_TEXT: Record<NodeState, { badge: string; tone: ExtensionTone; line: string }> = {
    full: { badge: 'In full', tone: 'accent', line: 'The next session gets this message word for word.' },
    summary: { badge: 'Summarized', tone: 'success', line: 'Written by the summary model.' },
    pending: {
      badge: 'Not summarized yet',
      tone: 'warning',
      line: 'Its summary isn’t written yet. Until it is, sessions get this clipped stand-in.',
    },
    'own words': { badge: 'Own words', tone: 'muted', line: 'Short enough to need no summary: the message’s own words.' },
  }

  const messageView = (message: MemoryMessage, shown: boolean): ExtensionView[] => {
    const cut = message.text.length > MESSAGE_SHOWN_CHARS
    return [
      { type: 'text', small: true, tone: 'muted', text: `${message.kind} · ${message.at}${shown ? ` · ${formatChars(message.text.length)} chars` : ''}` },
      { type: 'markdown', text: cut ? message.text.slice(0, MESSAGE_SHOWN_CHARS) : message.text },
      ...(cut
        ? [{ type: 'text' as const, small: true, tone: 'muted' as const, text: 'Cut short here. Agents can zoom into the whole message.' }]
        : []),
    ]
  }

  // The originals of messages from..to, a page at a time: each one's start, picked to read it whole.
  const originals = (messages: MemoryMessage[], from: number, to: number, shown: number, counts: boolean): ExtensionView[] => {
    const end = Math.min(to, from + shown)
    const items: ExtensionListItem[] = []
    for (let id = from; id < end; id++) {
      const message = messages[id]!
      items.push({
        key: `m${id}`,
        label: `#${id} ${message.kind}`,
        ...(counts && { detail: `${formatChars(message.text.length)} chars` }),
        description: oneLine(message.text).slice(0, 300),
        action: { name: 'pick', value: keyOf(id, 1) },
      })
    }
    return [
      { type: 'list', label: `Messages ${rangeText(from, to)}`, items },
      ...(end < to
        ? [
            {
              type: 'row' as const,
              children: [
                { type: 'button' as const, label: `Show ${Math.min(PAGE, to - end)} more`, action: { name: 'more' } },
                { type: 'text' as const, small: true, tone: 'muted' as const, text: `${end - from} of ${to - from} shown` },
              ],
            },
          ]
        : []),
    ]
  }

  // Under the chart: what the picked cell holds.
  const treeDetail = (messages: MemoryMessage[], chart: Chart, state: ChatState, counts: boolean): ExtensionView[] => {
    const picked = state.picked
    const run = picked ? parseFullKey(picked) : undefined
    if (run && run.to <= messages.length) {
      return [
        { type: 'heading', text: `In full ${rangeText(run.from, run.to)}` },
        { type: 'row', children: [{ type: 'badge', text: STATE_LABEL.full, tone: 'accent' }, { type: 'badge', text: plural(run.to - run.from, 'message') }] },
        { type: 'text', small: true, tone: 'muted', text: 'The latest messages: the next session gets them word for word, after the summaries.' },
        ...originals(messages, run.from, run.to, state.shown, counts),
      ]
    }
    const node = picked ? parseKey(picked) : undefined
    if (!node || !isNode(messages.length, node.id, node.n)) {
      return [{ type: 'text', small: true, tone: 'muted', text: 'Pick a block to read its summary and open its messages. Each row halves the one above it; the bottom row is what the next session gets.' }]
    }
    const { id, n } = node
    const { state: cell, text } = chart.stateOf(id, n)
    const chars = messages.slice(id, id + n).reduce((sum, message) => sum + message.text.length, 0)
    const halves = n > 1 ? [keyOf(id, n / 2), keyOf(id + n / 2, n / 2)] : []
    const reading = state.reading === picked
    const written = cell !== 'pending' && cell !== 'unwritten' && cell !== 'full'
    return [
      { type: 'heading', text: n === 1 ? `Message #${id}` : `Messages #${id}–${id + n - 1}` },
      {
        type: 'row',
        children: [
          { type: 'badge', text: STATE_LABEL[cell], tone: STATE_TONE[cell] ?? 'normal', hint: STATE_HINT[cell] },
          { type: 'badge', text: plural(n, 'message') },
          ...(counts
            ? [{ type: 'text' as const, small: true, tone: 'muted' as const, text: `${formatChars(chars)} chars${written ? `, summarized in ${tokensText(text.length)}` : ''}` }]
            : []),
        ],
      },
      ...(cell === 'full' ? [] : [{ type: 'text' as const, text }]),
      ...(cell === 'pending' || cell === 'unwritten'
        ? [{ type: 'text' as const, small: true, tone: 'muted' as const, text: STATE_TEXT.pending.line }]
        : []),
      ...(halves.length
        ? [
            {
              type: 'row' as const,
              children: [
                { type: 'text' as const, small: true, tone: 'muted' as const, text: 'Its halves:' },
                ...halves.map((key) => {
                  const half = parseKey(key)!
                  return { type: 'button' as const, label: rangeText(half.id, half.id + half.n), variant: 'ghost' as const, action: { name: 'pick', value: key } }
                }),
              ],
            },
          ]
        : []),
      {
        type: 'row',
        children: [
          ...(n > 1
            ? [{ type: 'button' as const, label: reading ? 'Hide messages' : 'Zoom into messages', action: { name: 'read', value: reading ? null : picked! } }]
            : []),
          ...(n >= 4 && (state.frame?.id !== id || state.frame?.n !== n)
            ? [{ type: 'button' as const, label: 'Chart this block', variant: 'ghost' as const, action: { name: 'frame', value: picked! }, hint: 'Chart from here down' }]
            : []),
          { type: 'text', tone: 'muted', small: true, text: `Agents open it with zoom(${id}, ${n})` },
        ],
      },
      ...(n === 1 ? [{ type: 'divider' as const }, ...messageView(messages[id]!, counts)] : []),
      ...(reading && n > 1 ? [{ type: 'divider' as const }, ...originals(messages, id, id + n, state.shown, counts)] : []),
    ]
  }

  const treePopup = (map: MemoryMap, messages: MemoryMessage[], summaries: Summaries, state: ChatState, counts: boolean): ExtensionView => {
    const count = messages.length
    if (!isFrame(count, state.frame)) state.frame = undefined
    const chart = treeChart(messages, summaries, state.frame)
    const latest = latestFrame(count)
    const onLatest = !!latest && state.frame?.id === latest.id && state.frame?.n === latest.n
    const legendStates = new Set(chart.rows.flatMap((row) => row.cells.map((cell) => (cell as { state?: CellState }).state)))
    const legend = (['sent', 'pending', 'own words', 'full', 'kept', 'unwritten'] as const)
      .filter((key) => legendStates.has(key))
      .map((key) => ({ ...(STATE_TONE[key] && { tone: STATE_TONE[key] }), label: STATE_LABEL[key], hint: STATE_HINT[key] }))
    return {
      type: 'stack',
      gap: 'normal',
      children: [
        {
          type: 'row',
          justify: 'between',
          children: [
            {
              type: 'heading',
              text: state.frame ? `Summary tree · ${rangeText(chart.from, chart.to)}` : 'Summary tree',
            },
            { type: 'text', small: true, tone: 'muted', text: counts ? `${plural(count, 'message')} · next session ${tokensText(map.sent)}` : plural(count, 'message') },
          ],
        },
        { type: 'text', small: true, tone: 'muted', text: 'Each two summaries merge into the one above. The next session gets the bottom row.' },
        {
          type: 'row',
          children: [
            { type: 'button', label: 'Whole chat', variant: state.frame ? 'normal' : 'primary', action: { name: 'frame', value: null } },
            ...(latest ? [{ type: 'button' as const, label: 'Latest messages', variant: onLatest ? ('primary' as const) : ('normal' as const), action: { name: 'frame', value: 'latest' } }] : []),
            ...(state.frame ? [{ type: 'button' as const, label: 'Zoom out', variant: 'ghost' as const, action: { name: 'frame', value: 'out' } }] : []),
          ],
        },
        {
          type: 'icicle',
          label: `Summary tree of messages ${rangeText(chart.from, chart.to)}`,
          from: chart.from,
          to: chart.to,
          action: 'pick',
          rows: chart.rows.map((row) => ({ label: row.label, cells: row.cells.map(({ state: _, ...cell }) => cell) })),
          ...(state.picked && { selected: state.picked, marked: partsOf(chart, state.picked) }),
          legend,
          ends: [`#${chart.from}`, `#${chart.to - 1}`],
        },
        waitingLine(map),
        { type: 'divider' },
        ...treeDetail(messages, chart, state, counts),
      ].filter((view): view is ExtensionView => !!view),
    }
  }

  const overview = (map: MemoryMap, mode: Mode, counts: boolean): ExtensionView => ({
    type: 'stack',
    gap: 'normal',
    children: [
      strip(map),
      ...(map.whole ? [wholeLine] : []),
      {
        type: 'list',
        label: 'Parts of the log',
        items: map.parts.map((part) => ({
          key: `${part.kind}:${part.from}`,
          label: `${PART_LABEL[part.kind]} ${rangeText(part.from, part.to)}`,
          detail: part.sent ? (counts ? tokensText(part.sent) : 'Sent') : 'Not sent',
          description: counts ? `${plural(part.to - part.from, 'message')} · ${sizeText(part.chars, part.sent)}` : plural(part.to - part.from, 'message'),
          dot: PART_TONE[part.kind],
          hint: PART_HINT[part.kind],
          action: { name: 'pick', value: pickOfPart(mode, part) },
        })),
      },
      ...totalLine(map, counts),
    ],
  })

  const rollingSide = (messages: MemoryMessage[], rolling: Rolling | undefined, picked: Picked): ExtensionView => {
    const { summary, from, omitted, start } = rollingParts(messages, rolling, ZOOMABLE)
    const messageRow = (id: number, full: boolean): ExtensionListItem => ({
      key: `m${id}`,
      label: `#${id} ${oneLine(`${messages[id]!.kind}: ${messages[id]!.text}`)}`,
      selected: picked === `m${id}`,
      action: { name: 'pick', value: `m${id}` },
      ...(full && { badges: [{ text: 'Full', tone: 'accent' as const }] }),
    })
    const items: ExtensionListItem[] = [
      ...(summary
        ? [{ key: 'summary', label: `Summary ${rangeText(0, summary.upTo)}`, dot: 'success' as const, selected: picked === 'summary', action: { name: 'pick', value: 'summary' } }]
        : []),
      ...(omitted > from
        ? [{ key: 'left out', label: `Left out ${rangeText(from, omitted)}`, dot: 'faint' as const, selected: picked === 'left out', action: { name: 'pick', value: 'left out' } }]
        : []),
    ]
    for (let id = omitted; id < start; id++) items.push(messageRow(id, false))
    for (let id = start; id < messages.length; id++) items.push(messageRow(id, true))
    return {
      type: 'stack',
      gap: 'tight',
      children: [
        { type: 'heading', text: 'Rolling summary' },
        { type: 'text', text: 'In the order the next session reads them.', small: true, tone: 'muted' },
        { type: 'list', label: 'Rolling summary', items },
      ],
    }
  }

  const rollingMain = (map: MemoryMap, messages: MemoryMessage[], rolling: Rolling | undefined, picked: Picked, counts: boolean): ExtensionView => {
    const { summary, from, omitted, start } = rollingParts(messages, rolling, ZOOMABLE)
    if (picked === 'summary' && summary) {
      return {
        type: 'stack',
        gap: 'normal',
        children: [
          strip(map, { from: 0, to: from }),
          { type: 'heading', text: `Summary of messages ${rangeText(0, summary.upTo)}` },
          {
            type: 'text',
            small: true,
            tone: 'muted',
            text: `Covers ${plural(summary.upTo, 'message')}, up to ${summary.at}.${counts ? ` ${formatChars(summary.text.length)} chars (${tokensText(summary.text.length)}).` : ''}`,
          },
          { type: 'text', text: summary.text },
        ],
      }
    }
    if (picked === 'left out' && omitted > from) {
      return {
        type: 'stack',
        gap: 'normal',
        children: [
          strip(map, { from, to: omitted }),
          { type: 'heading', text: `Messages ${rangeText(from, omitted)}` },
          { type: 'text', text: LEFT_OUT_TEXT },
          { type: 'text', small: true, tone: 'muted', text: 'The next fold of the summary takes them in.' },
        ],
      }
    }
    const id = picked?.startsWith('m') ? Number(picked.slice(1)) : NaN
    if (Number.isInteger(id) && id >= omitted && id < messages.length) {
      const full = id >= start
      return {
        type: 'stack',
        gap: 'normal',
        children: [
          strip(map, { from: id, to: id + 1 }),
          { type: 'heading', text: `Message #${id}` },
          { type: 'row', children: [{ type: 'badge', text: full ? 'In full' : 'One line', tone: full ? 'accent' : 'muted' }] },
          ...(full ? [] : [{ type: 'text' as const, small: true, tone: 'muted' as const, text: 'Sent as one line until the next fold takes it into the summary.' }]),
          { type: 'divider' },
          ...messageView(messages[id]!, counts),
        ],
      }
    }
    return overview(map, 'rolling', counts)
  }

  const map: ExtensionPanel = {
    id: MAP_ID,
    title: MEMORY_NAME,
    icon: 'brain',
    placement: 'popup',
    render(chat, context) {
      const view = mapOf(context, chat)
      const state = stateOf(chat.id)
      const counts = countsShown(context)
      if (!view.messages.length) return { type: 'empty', title: 'No messages yet', text: 'This chat has nothing to remember yet.' }
      if (view.map.whole && view.mode === 'rolling') {
        return { type: 'stack', gap: 'normal', children: [strip(view.map), wholeLine, ...totalLine(view.map, counts)] }
      }
      if (view.summaries) {
        if (view.map.whole) {
          return {
            type: 'empty',
            title: 'Nothing summarized yet',
            text: 'This chat fits in full: the next session gets every message word for word. The summary tree starts once the chat outgrows that.',
          }
        }
        return treePopup(view.map, view.messages, view.summaries, state, counts)
      }
      const side = rollingSide(view.messages, view.rolling, state.picked)
      const main = rollingMain(view.map, view.messages, view.rolling, state.picked, counts)
      return { type: 'split', side, main, open: state.picked !== undefined, back: { name: 'back' } }
    },
    onAction(action, chat, context) {
      const state = stateOf(chat.id)
      if (action.name === 'back') state.picked = undefined
      if (action.name === 'pick') pick(chat, context, action)
      if (action.name === 'read') [state.reading, state.shown] = [typeof action.value === 'string' ? action.value : undefined, PAGE]
      if (action.name === 'more') state.shown += PAGE
      if (action.name === 'frame') {
        const count = deps.messages(context, chat.id).length
        const value = action.value
        if (value === null || value === undefined) state.frame = undefined
        else if (value === 'latest') state.frame = latestFrame(count)
        else if (value === 'out') state.frame = state.frame && outerFrame(count, state.frame)
        else if (typeof value === 'string') {
          const block = parseKey(value)
          if (isFrame(count, block)) state.frame = block
        }
      }
    },
    onOpen(chat) {
      Object.assign(stateOf(chat.id), { picked: undefined, frame: undefined, reading: undefined, shown: PAGE })
    },
  }

  return {
    panels: [tab, map],
    // The chat is gone, or its messages were renumbered: what was opened or picked may point elsewhere now.
    forget(chatId: string) {
      states.delete(chatId)
    },
  }
}
