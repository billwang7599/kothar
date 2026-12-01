import type { ChatDetail, ExtensionAction, ExtensionContext, ExtensionListItem, ExtensionPanel, ExtensionTone, ExtensionView, MemoryMessage } from '@kothar/extension-api'
import {
  approxTokens,
  isNode,
  keyOf,
  nodeOf,
  parseKey,
  pendingCount,
  rollingMap,
  treeMap,
  treeOutline,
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
// summary tree as an outline, or the rolling summary and the messages after it). Read-only. What the user opened and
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
}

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
  full: 'The latest messages, sent word for word.',
  summary: 'Sent as summaries the model wrote. Agents can zoom back into the messages.',
  pending: 'Their summaries aren’t written yet, so the agent gets a clipped stand-in until they are.',
  lines: 'Each message as one short line.',
  'left out': 'Newer than the summary and too far back for the lines: the agent sees only that they exist, and can zoom them by id.',
}
const ORDER: PartKind[] = ['summary', 'pending', 'lines', 'left out', 'full']

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`
export const formatChars = (chars: number) =>
  chars < 1000 ? `${chars}` : chars < 1_000_000 ? `${(chars / 1000).toFixed(chars < 10_000 ? 1 : 0)}k` : `${(chars / 1_000_000).toFixed(1)}M`
export const rangeText = (from: number, to: number) => (to - from === 1 ? `#${from}` : `#${from}–${to - 1}`)
const sizeText = (chars: number, sent: number) =>
  sent ? `${formatChars(chars)} chars → ${formatChars(sent)} sent (~${formatChars(approxTokens(sent))} tokens)` : `${formatChars(chars)} chars, not sent`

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
body{font:11px ui-monospace,"IBM Plex Mono",monospace;color:var(--muted)}
.bar{display:flex;height:14px;gap:1px;position:relative}
.bar i{display:block;min-width:2px;height:100%}
.full{background:var(--full)}.summary{background:var(--summary)}.pending{background:var(--pending)}
.lines{background:var(--lines)}.left-out{background:repeating-linear-gradient(135deg,var(--out) 0 3px,transparent 3px 6px);outline:1px solid var(--out);outline-offset:-1px}
.track{position:relative;height:4px;margin-top:2px}.track b{position:absolute;top:0;height:3px;min-width:3px;background:var(--muted)}
.ends{display:flex;justify-content:space-between;margin-top:2px}
</style><div class="bar">${bars}</div><div class="track">${marker}</div><div class="ends"><span>#0</span><span>#${map.messages - 1}</span></div>`
}

const strip = (map: MemoryMap, mark?: { from: number; to: number }): ExtensionView => ({
  type: 'html',
  html: stripHtml(map, mark),
  label: `How the ${plural(map.messages, 'message')} of this chat reach the next session`,
  height: 36,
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

const totalLine = (map: MemoryMap): ExtensionView => ({
  type: 'text',
  small: true,
  tone: 'muted',
  text: `Next session: ~${formatChars(approxTokens(map.sent))} tokens of memory (${formatChars(map.sent)} of ${formatChars(map.chars)} chars)`,
})

const wholeLine: ExtensionView = { type: 'text', text: 'This chat fits in full: nothing is summarized.', tone: 'muted' }

// The picks: a tree node's key ("id+n"), or in rolling mode "summary", "left out" or a message "m<id>".
type Picked = string | undefined
type ChatState = { open: Set<string>; picked: Picked }

export function createMemoryPanels(deps: PanelDeps) {
  const states = new Map<string, ChatState>()
  const stateOf = (chatId: string) => {
    let state = states.get(chatId)
    if (!state) states.set(chatId, (state = { open: new Set(), picked: undefined }))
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
    if (mode === 'tree') return keyOf(part.from, part.kind === 'full' ? 1 : largestNodeAt(part))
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
    icon: 'layers',
    render(chat, context) {
      const { mode, messages, summaries, map } = mapOf(context, chat)
      if (!messages.length) return { type: 'empty', text: 'No messages yet.' }
      const rows: ExtensionListItem[] = totalsOf(map).map(({ kind, count, chars, sent }) => ({
        key: kind,
        label: PART_LABEL[kind],
        detail: plural(count, 'message'),
        description: sizeText(chars, sent),
        dot: PART_TONE[kind],
        hint: PART_HINT[kind],
        popup: MAP_ID,
        action: { name: 'pick', value: pickOfPart(mode, map.parts.find((part) => part.kind === kind)!) },
      }))
      const waiting = summaries && !map.whole ? pendingCount(messages, summaries).pending : 0
      return {
        type: 'stack',
        gap: 'normal',
        children: [
          {
            type: 'row',
            justify: 'between',
            children: [
              { type: 'badge', text: MODE_LABEL[mode] },
              { type: 'text', small: true, tone: 'muted', text: plural(messages.length, 'message') },
            ],
          },
          strip(map),
          ...(map.whole ? [wholeLine] : []),
          { type: 'list', label: 'How the messages are sent', items: rows },
          totalLine(map),
          ...(waiting
            ? [{ type: 'text' as const, small: true, tone: 'warning' as const, text: `${plural(waiting, 'summary', 'summaries')} still to write` }]
            : []),
          { type: 'button', label: 'Open map', action: { name: 'pick', value: null }, popup: MAP_ID },
        ],
      }
    },
    onAction(action, chat) {
      if (action.name === 'pick') pick(chat.id, action)
    },
  }

  const pick = (chatId: string, action: ExtensionAction) => {
    const state = stateOf(chatId)
    const value = typeof action.value === 'string' ? action.value : undefined
    state.picked = value
  }

  const treeSide = (messages: MemoryMessage[], summaries: Summaries, state: ChatState): ExtensionView => {
    const rows = treeOutline(messages, summaries, state.open)
    return {
      type: 'stack',
      gap: 'tight',
      children: [
        {
          type: 'heading',
          text: 'Summary tree',
          hint: 'The top rows are the lines the next session sees. Click a row to open its two halves, down to single messages.',
        },
        {
          type: 'list',
          label: 'Summary tree',
          items: rows.map((row) => ({
            key: row.key,
            label: `${'   '.repeat(row.depth)}${row.n > 1 ? (row.open ? '▾' : '▸') : '·'} ${rangeText(row.id, row.id + row.n)} ${row.text}`,
            mono: false,
            selected: state.picked === row.key,
            action: { name: 'node', value: row.key },
            ...(row.state === 'pending' && { badges: [{ text: 'Pending', tone: 'warning' as const }] }),
            ...(row.state === 'full' && { badges: [{ text: 'Full', tone: 'accent' as const }] }),
          })),
        },
      ],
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

  const messageView = (message: MemoryMessage): ExtensionView[] => {
    const cut = message.text.length > MESSAGE_SHOWN_CHARS
    return [
      { type: 'text', small: true, tone: 'muted', text: `${message.kind} · ${message.at} · ${formatChars(message.text.length)} chars` },
      { type: 'markdown', text: cut ? message.text.slice(0, MESSAGE_SHOWN_CHARS) : message.text },
      ...(cut
        ? [{ type: 'text' as const, small: true, tone: 'muted' as const, text: `Cut at ${MESSAGE_SHOWN_CHARS.toLocaleString('en-US')} of ${message.text.length.toLocaleString('en-US')} chars.` }]
        : []),
    ]
  }

  const treeMain = (map: MemoryMap, messages: MemoryMessage[], summaries: Summaries, picked: Picked): ExtensionView => {
    const node = picked ? parseKey(picked) : undefined
    if (!node || !isNode(messages.length, node.id, node.n)) return overview(map, 'tree')
    const { id, n } = node
    const rows = treeOutline(messages, summaries, new Set())
    const full = rows.some((row) => row.state === 'full' && row.id === id) && n === 1
    const { state, text } = full ? { state: 'full' as const, text: '' } : nodeOf(messages, summaries, id, n)
    const shown = rows.some((row) => row.id === id && row.n === n)
    const about = STATE_TEXT[state]
    return {
      type: 'stack',
      gap: 'normal',
      children: [
        strip(map, { from: id, to: id + n }),
        { type: 'heading', text: n === 1 ? `Message #${id}` : `Messages #${id}–${id + n - 1}` },
        {
          type: 'row',
          children: [
            { type: 'badge', text: about.badge, tone: about.tone },
            { type: 'badge', text: `n = ${n}` },
            ...(shown ? [{ type: 'badge' as const, text: 'In the view', hint: 'A line the next session sees as it is.' }] : []),
            { type: 'text', mono: true, tone: 'muted', small: true, text: `zoom(${id}, ${n})` },
          ],
        },
        { type: 'text', small: true, tone: 'muted', text: about.line },
        ...(state === 'full' ? [] : [{ type: 'text' as const, text }]),
        ...(n === 1 ? [{ type: 'divider' as const }, ...messageView(messages[id]!)] : []),
      ],
    }
  }

  const overview = (map: MemoryMap, mode: Mode): ExtensionView => ({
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
          detail: part.sent ? `${formatChars(part.sent)} sent` : 'Not sent',
          description: `${plural(part.to - part.from, 'message')} · ${sizeText(part.chars, part.sent)}`,
          dot: PART_TONE[part.kind],
          hint: PART_HINT[part.kind],
          action: { name: 'pick', value: pickOfPart(mode, part) },
        })),
      },
      totalLine(map),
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
        { type: 'heading', text: 'Rolling summary', hint: 'In the order the next session reads them: the summary, then one line per message, then the latest in full.' },
        { type: 'list', label: 'Rolling summary', items },
      ],
    }
  }

  const rollingMain = (map: MemoryMap, messages: MemoryMessage[], rolling: Rolling | undefined, picked: Picked): ExtensionView => {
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
            text: `Covers ${plural(summary.upTo, 'message')}, up to ${summary.at}. ${formatChars(summary.text.length)} chars (~${formatChars(approxTokens(summary.text.length))} tokens).`,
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
          { type: 'text', text: PART_HINT['left out'] },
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
          ...messageView(messages[id]!),
        ],
      }
    }
    return overview(map, 'rolling')
  }

  const map: ExtensionPanel = {
    id: MAP_ID,
    title: `${MEMORY_NAME} map`,
    icon: 'layers',
    placement: 'popup',
    render(chat, context) {
      const view = mapOf(context, chat)
      const state = stateOf(chat.id)
      if (!view.messages.length) return { type: 'empty', title: 'No messages yet', text: 'This chat has nothing to remember yet.' }
      if (view.map.whole && view.mode === 'rolling') {
        return { type: 'stack', gap: 'normal', children: [strip(view.map), wholeLine, totalLine(view.map)] }
      }
      const side = view.summaries ? treeSide(view.messages, view.summaries, state) : rollingSide(view.messages, view.rolling, state.picked)
      const main = view.summaries
        ? treeMain(view.map, view.messages, view.summaries, state.picked)
        : rollingMain(view.map, view.messages, view.rolling, state.picked)
      return { type: 'split', side, main, open: state.picked !== undefined, back: { name: 'back' } }
    },
    onAction(action, chat) {
      const state = stateOf(chat.id)
      if (action.name === 'back') state.picked = undefined
      if (action.name === 'pick') pick(chat.id, action)
      if (action.name === 'node' && typeof action.value === 'string') {
        // A click picks the node and opens it, or closes it if it was open.
        const key = action.value
        if (state.open.has(key)) {
          state.open.delete(key)
          for (const open of [...state.open]) if (inside(open, key)) state.open.delete(open)
        } else state.open.add(key)
        state.picked = key
      }
    },
    onOpen(chat) {
      stateOf(chat.id).picked = undefined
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

// Whether node `key` lies inside node `of` (and isn't it).
const inside = (key: string, of: string) => {
  const a = parseKey(key)
  const b = parseKey(of)
  return !!a && !!b && a.n < b.n && a.id >= b.id && a.id + a.n <= b.id + b.n
}
