import type { ChatDetail, ExtensionAction, ExtensionContext, ExtensionListItem, ExtensionPanel, ExtensionTone, ExtensionView, MemoryMessage } from '@kothar/extension-api'
import { headOf } from './cut.ts'
import { bandsOf, groupsOf, KIND_ORDER, kindOf, listsMessages, MESSAGE_PAGE, parseRange, rangeKey, spanOf, type Group, type Range } from './explore.ts'
import {
  approxTokens,
  isNode,
  nodeOf,
  rollingMap,
  treeMap,
  type MapPart,
  type MemoryMap,
  type PartKind,
} from './map.ts'
import { MEMORY_NAME } from './name.ts'
import { plainLine, previewOf } from './plain.ts'
import { rollingParts, type Rolling } from './rolling.ts'
import { conversationIn, FULL_MESSAGES, FULL_MESSAGES_MAX, FULL_MESSAGES_MIN, isConversation, lineReader, STABLE_TAIL_CHARS, tailOf, type Summaries } from './tree.ts'
import type { NumberWarning } from '@kothar/extension-api'
import { plural } from './words.ts'

// The Memory panels: a short tab in the right sidebar (what the next session sees, in sizes) and a popup map (the
// chat's history to explore, explore.ts, or the rolling summary and the messages after it). Read-only. What the user
// opened and picked is kept per chat in memory only; nothing is written.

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
  // Messages in full (summary tree only): the chat's number and where it comes from (fallback: the default in
  // Settings), saving its own (undefined: back to the default), and which messages the next session gets in full.
  full?(context: ExtensionContext, chat: ChatDetail): { value: number; from: 'own' | 'lead' | 'default'; fallback: number }
  setFull?(context: ExtensionContext, chat: ChatDetail, value: number | undefined): void
  // capped: how many fit, when fewer than the number did.
  nextFull?(context: ExtensionContext, chat: ChatDetail, messages: MemoryMessage[], full: number): { ids: ReadonlySet<number>; capped?: number }
  // Whether How memory works is unfolded, in every chat, and keeping the user's own fold of it. Without them it starts folded.
  howOpen?(context: ExtensionContext): boolean
  setHowOpen?(context: ExtensionContext, open: boolean): void
}

// The tab's fold under Learned and Browse history: how many of the latest messages go in full, and the map of the log.
export const HOW_TITLE = 'How memory works'
export const HOW_ABOUT = 'What each message carries of this chat. Agents zoom into the rest when they need it.'
// The row under Learned saying how many of the latest messages go in full; it belongs to the chat's history.
export const RECENT_LABEL = 'Latest messages'
// The same row with the summary tree, where the number is set: named as in Settings.
export const FULL_LABEL = 'Messages in full'
// The slider's stops: one at a time while small, then in bigger steps up to FULL_MESSAGES_MAX. The slider places them
// evenly, so 2…10 take almost half its width: the useful numbers are small, and past about 20 long messages hit the
// chars cap before the number does.
export const FULL_STEPS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 15, 20, 25, 30, 40, 50, 60, 70, 80, 90, 100]
// The trade-off both ways, as the row's ⓘ (a few words, by the tooltip rule).
export const FULL_HINT = 'Fewer: a more forgetful agent. More: every message costs more.'
// Where the slider warns, measured on 22 real chats (DESIGN.md → Sliders; the PR has the numbers). At 2, one session in
// ten sees only the last 2 messages word for word (4 gives at least 4), and a third see 4 or fewer (18% at 3 and 4). At
// 15 the memory each message sends is a median 28% bigger than at 4 (10: 18%, 20: 37%, 30 and up: about 47–49%).
export const FULL_LOW = 2
export const FULL_HIGH = 15
export const FULL_LOW_TEXT = 'Too few: the agent may lose track of what was just said.'
// Settings has no chat to measure, so it says what a typical chat measured.
export const FULL_WARNINGS_TYPICAL: NumberWarning[] = [
  { upTo: FULL_LOW, text: FULL_LOW_TEXT },
  { from: FULL_HIGH, upTo: 19, text: `Every message sends about 30% more memory than with ${FULL_MESSAGES}, in a typical chat.` },
  { from: 20, upTo: 29, text: `Every message sends about 40% more memory than with ${FULL_MESSAGES}, in a typical chat.` },
  { from: 30, text: `Every message sends about 50% more memory than with ${FULL_MESSAGES}, in a typical chat.` },
]
// One chat's warnings, from its own messages: for each stop from FULL_HIGH, how much more memory each message would send
// than with FULL_MESSAGES. sent: the chars the next session gets now, with `value` in full. The latest messages are the
// part that changes; the rest (summaries, messages since the last rebuild) is taken as fixed.
export function fullWarnings(messages: readonly MemoryMessage[], sent: number, value: number): NumberWarning[] {
  const tail = (full: number) => {
    let chars = 0
    for (const text of tailOf(messages, { full, tailMaxChars: STABLE_TAIL_CHARS }).full.values()) chars += text.length
    return chars
  }
  const rest = Math.max(0, sent - tail(value))
  const base = rest + tail(FULL_MESSAGES)
  const warnings: NumberWarning[] = [{ upTo: FULL_LOW, text: FULL_LOW_TEXT }]
  for (const step of FULL_STEPS.filter((step) => step >= FULL_HIGH)) {
    const ratio = base > 0 ? (rest + tail(step)) / base : 1
    const more = Math.round((ratio - 1) * 10) * 10
    // From double, a multiple reads better than a percentage ("about 2×", not "110% more").
    const times = Math.round(ratio * 2) / 2
    const text =
      more >= 100
        ? `Every message here sends about ${times}× the memory it does with ${FULL_MESSAGES}.`
        : more >= 10
          ? `Every message here sends about ${more}% more memory than with ${FULL_MESSAGES}.`
          : 'Every message will cost more as this chat grows.'
    warnings.push({ from: step, upTo: step, text })
  }
  return warnings
}
// Under the slider when STABLE_TAIL_CHARS cut the number: what went instead.
export const cappedText = (sent: number) => `Only ${sent} fit in full now: the latest messages are long.`
// A group cut at the edge of the stretch shown, so it has no summary of its own (its summary covers messages outside).
export const CUT_GROUP_TEXT = 'Only part of a group is here, so it has no summary of its own. Open it to read its messages.'
// Under Messages in full when the chat follows Settings' number.
export const FROM_SETTINGS = 'From Settings'
// Under the Word for word row when it counts more than the number set: the rest are newer than memory's last rebuild.
export const fullSplitText = (kept: number, newer: number) => `${kept} from Messages in full, plus the ${newer === 1 ? 'newest' : `${newer} newest`}`
// The tab's button into the popup.
export const BROWSE_LABEL = 'Browse history'
export const NO_MESSAGES_TEXT = 'No messages yet, so there’s no history.'
export const BROWSE_HINT = 'Every message and summary, by when it was written'

const MODE_LABEL: Record<Mode, string> = { tree: 'Summary tree', rolling: 'Rolling summary' }

// A couple of words each, the count beside them; what they mean is on hover (and keyboard focus), in one sentence.
export const PART_LABEL: Record<PartKind, string> = {
  full: 'Word for word',
  summary: 'Summarized',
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
// Said on hover or focus of a part's row: what it means for the agent, in at most about 12 words.
export const PART_HINT: Record<PartKind, string> = {
  full: 'Newest messages, sent as written.',
  summary: 'Older messages, summarized in groups that grow with age.',
  pending: 'Waiting for a summary; sent cut short until then.',
  lines: 'The messages before those, one line each.',
  'left out': 'Agents only see that these exist, and can zoom in.',
}
// Said on screen when the left-out messages are opened.
const LEFT_OUT_TEXT = 'Newer than the summary and too far back for the lines: the agent sees only that they exist, and can zoom them by id.'
// Said on hover of the stats around the rows: a few words each, what the number means.
export const STATS_HINT = {
  mode: {
    tree: 'One-line summaries agents can zoom into',
    rolling: 'One summary, rewritten as messages leave',
  } satisfies Record<Mode, string>,
  messages: 'Conversation only: tool calls aren’t counted',
  total: 'Before instructions, Learned and tools',
}

// Times, short and in the reader's own clock: "Dec 7, 3:35 PM". The popup titles stretches and messages by them, with
// ids second (in hints), since nobody remembers a chat by "#0–15" (ME-01).
const dateOf = (at: string) => {
  const date = new Date(at)
  return Number.isNaN(date.getTime()) ? undefined : date
}
const DAY = { month: 'short', day: 'numeric' } as const
const CLOCK = { hour: 'numeric', minute: '2-digit' } as const
export const when = (at: string) => dateOf(at)?.toLocaleString('en-US', { ...DAY, ...CLOCK }) ?? at
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString()
// From one time to another, said once where they share it: "Dec 7, 3:35 PM", "Dec 7, 3:35 – 4:10 PM" (or with both
// halves of the day named when they differ), "Dec 7, 3:35 PM – Dec 9, 1:02 PM".
export function spanWhen(fromAt: string, toAt: string) {
  const a = dateOf(fromAt)
  const b = dateOf(toAt)
  if (!a || !b) return fromAt === toAt ? fromAt : `${fromAt} – ${toAt}`
  const start = a.toLocaleString('en-US', { ...DAY, ...CLOCK })
  if (!sameDay(a, b)) return `${start} – ${b.toLocaleString('en-US', { ...DAY, ...CLOCK })}`
  const end = b.toLocaleString('en-US', CLOCK)
  if (end === a.toLocaleString('en-US', CLOCK)) return start
  // "3:35 – 4:10 PM" when both are PM; "11:50 AM – 12:10 PM" when not.
  const half = (text: string) => text.slice(-2)
  const startClock = a.toLocaleString('en-US', CLOCK)
  const day = a.toLocaleString('en-US', DAY)
  return half(startClock) === half(end) ? `${day}, ${startClock.slice(0, -3)} – ${end}` : `${day}, ${startClock} – ${end}`
}
const sameDayAt = (a: string, b: string) => {
  const [x, y] = [dateOf(a), dateOf(b)]
  return !!x && !!y && sameDay(x, y)
}
// A bar cell's label, short enough for a narrow cell: its clock time when the whole stretch is one day, else its date.
const cellWhen = (at: string, oneDay: boolean) => dateOf(at)?.toLocaleString('en-US', oneDay ? CLOCK : DAY) ?? at
// Who wrote a message, in plain words, for the popup's rows.
export const KIND_LABEL: Record<MemoryMessage['kind'], string> = {
  user: 'You',
  talk: 'Agent',
  work: 'Subagent report',
  note: 'Agent, cut off',
  tool: 'Tool call',
  echo: 'Tool output',
}

// The same names inside a line of text. Lines agents get tag each message's words with its kind ("user: … talk: …");
// the popup shows them with these names instead. Display only: the text agents get keeps its tags. A tag counts at the
// start of the line or after a space, but not after "a"/"the" and the like, so "the user: Bill" in a message stays.
const INLINE_KIND: Record<MemoryMessage['kind'], string> = {
  user: 'You',
  talk: 'Agent',
  work: 'Subagent',
  note: 'Agent (cut off)',
  tool: 'Tool call',
  echo: 'Tool output',
}
const KIND_TAG = /(^|(?<!\b(?:a|an|the|this|that|each|every|per|one|my|your|our|their|its)) )(user|talk|work|note|tool|echo): /gi
export const labelKinds = (text: string) =>
  text.replace(KIND_TAG, (match, before: string, kind: string) =>
    kind === kind.toLowerCase() ? `${before}${INLINE_KIND[kind as MemoryMessage['kind']]}: ` : match,
  )

// A line of the tree as the popup shows it.
const shownLine = (text: string) => labelKinds(plainLine(text))

export const formatChars = (chars: number) =>
  chars < 1000 ? `${chars}` : chars < 1_000_000 ? `${(chars / 1000).toFixed(chars < 10_000 ? 1 : 0)}k` : `${(chars / 1_000_000).toFixed(1)}M`
// Show token counts (Settings → Appearance), off by default: the host gives an estimate for any text while it's on and
// undefined while it's off. While off, the panels show no ≈tokens and no character counts; a host without
// estimateTokens (a test's) counts as off.
const countsShown = (context: ExtensionContext) =>
  typeof context.host?.estimateTokens === 'function' && context.host.estimateTokens('') !== undefined
const tokensText = (chars: number) => `≈${formatChars(approxTokens(chars))} tokens`
// A part's size, only while counts show: "12.6M chars, sent as ≈8.1k tokens".
const sizeText = (chars: number, sent: number) =>
  sent ? `${formatChars(chars)} chars, sent as ${tokensText(sent)}` : `${formatChars(chars)} chars, not sent`

// The strip: the whole log left to right, as an estimate: one band per way of sending (explore.ts, bandsOf), as wide as
// its share of the messages, so it's drawn at once at any length; the popup shows the detail. Drawn in a frame of its
// own (html view, theme: true), so its colours are the palette's, written out for light and dark with light-dark(),
// which follows Kothar's scheme (the page's color-scheme; a frame's prefers-color-scheme is the computer's). mark: a
// range to underline, such as the picked part. Its text is the app's (--k-font from the page kit), like the popup's
// times, never a system or code font.
export function stripHtml(map: MemoryMap, mark?: { from: number; to: number }, ends: [string, string] = [`#0`, `#${map.messages - 1}`]) {
  const total = Math.max(1, map.messages)
  const pct = (count: number) => `${((count / total) * 100).toFixed(3)}%`
  const bars = bandsOf(map)
    .map((band) => `<i class="${band.kind.replace(' ', '-')}" style="flex:${band.count} 1 0"></i>`)
    .join('')
  const marker = mark ? `<b style="left:${pct(mark.from)};width:${pct(mark.to - mark.from)}"></b>` : ''
  return `<!doctype html><style>
:root{--full:light-dark(#2563d9,#8a9dc4);--summary:light-dark(#3f7a4a,#73b07f);--pending:light-dark(#9a6400,#d9a24a);--lines:light-dark(#5e626c,#85847e);--out:light-dark(#cfcdc4,#2c2f38);--muted:light-dark(#4a4f5c,#a9a8a2)}
html,body{margin:0;background:transparent;overflow:hidden}
body{padding:8px}
body{font:var(--k-text-xs,11px) var(--k-font,system-ui,sans-serif);font-variant-numeric:tabular-nums;color:var(--muted)}
.bar{display:flex;height:14px;gap:2px;position:relative}
.bar i{display:block;min-width:5px;height:100%;border-radius:2px}
.full{background:var(--full)}.summary{background:var(--summary)}.pending{background:var(--pending)}
.lines{background:var(--lines)}.left-out{background:repeating-linear-gradient(135deg,var(--out) 0 3px,transparent 3px 6px);outline:1px solid var(--out);outline-offset:-1px}
.track{position:relative;height:4px;margin-top:2px}.track b{position:absolute;top:0;height:3px;min-width:3px;background:var(--muted)}
.ends{display:flex;justify-content:space-between;margin-top:6px}
</style><div class="bar">${bars}</div><div class="track">${marker}</div><div class="ends"><span>${escapeHtml(ends[0])}</span><span>${escapeHtml(ends[1])}</span></div>`
}

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
// The strip's ends, by when the chat's first and last messages were written, not by their ids (ME-01).
const stripEnds = (messages: readonly MemoryMessage[]): [string, string] | undefined =>
  messages.length ? [when(messages[0]!.at), when(messages.at(-1)!.at)] : undefined
const strip = (map: MemoryMap, messages: readonly MemoryMessage[], mark?: { from: number; to: number }): ExtensionView => ({
  type: 'html',
  html: stripHtml(map, mark, stripEnds(messages)),
  label: `How the ${plural(map.messages, 'message')} of this chat reach the next session`,
  height: 58,
  theme: true,
})

// Totals per kind, for the short tab.
export function totalsOf(map: MemoryMap) {
  const totals = new Map<PartKind, { count: number; chars: number; sent: number }>()
  for (const part of map.parts) {
    const total = totals.get(part.kind) ?? { count: 0, chars: 0, sent: 0 }
    totals.set(part.kind, { count: total.count + part.count, chars: total.chars + part.chars, sent: total.sent + part.sent })
  }
  return KIND_ORDER.flatMap((kind) => (totals.has(kind) ? [{ kind, ...totals.get(kind)! }] : []))
}

// What the chat's history adds to the next session, only while counts show.
const totalLine = (map: MemoryMap, shown: boolean): ExtensionView[] =>
  shown ? [{ type: 'text', small: true, tone: 'muted', text: `Next session: ${tokensText(map.sent)} of memory`, hint: STATS_HINT.total }] : []

// The popup's empty state in tree mode: one quiet sentence on what will show up.
export const EMPTY_TREE_TEXT = 'The whole chat still fits in full; summaries show here once it outgrows that.'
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

// What the popup shows, per chat. Tree mode: path, the stretches zoomed into from the whole chat (the breadcrumb, each
// inside the one before); message, one message opened whole; came, the stretch just stepped out of, so the bar marks it
// and the keyboard lands on it; shown, how many messages a short stretch lists (MESSAGE_PAGE more each Show more).
// Rolling mode: picked, "summary", "left out" or a message "m<id>".
type Picked = string | undefined
// A level of the path may carry a name: the tab's row it was opened from ("One line each"), said in the breadcrumb.
type Level = Range & { label?: string }
type ChatState = { picked: Picked; path: Level[]; message?: number; came?: Range; shown: number }
const fresh = (): ChatState => ({ picked: undefined, path: [], shown: MESSAGE_PAGE })

export function createMemoryPanels(deps: PanelDeps) {
  const states = new Map<string, ChatState>()
  const stateOf = (chatId: string) => {
    let state = states.get(chatId)
    if (!state) states.set(chatId, (state = fresh()))
    return state
  }

  const mapOf = (context: ExtensionContext, chat: ChatDetail) => {
    const messages = deps.messages(context, chat.id)
    const mode = deps.mode(context)
    if (mode === 'tree') {
      const summaries = deps.tree(context, chat.id)
      const full = deps.full?.(context, chat)
      const next = full && deps.nextFull?.(context, chat, messages, full.value)
      return { mode, messages, summaries, full, capped: next?.capped, map: treeMap(messages, summaries, next?.ids) }
    }
    const rolling = deps.rolling(context, chat.id, messages)
    return { mode, messages, rolling, map: rollingMap(messages, rolling) }
  }

  // The pick that opens a part in the rolling summary's map: the summary, the left-out run, or its first message.
  const pickOfPart = (part: MapPart): string => {
    if (part.kind === 'summary') return 'summary'
    if (part.kind === 'left out') return 'left out'
    return `m${part.from}`
  }

  const tab: ExtensionPanel = {
    id: TAB_ID,
    title: MEMORY_NAME,
    icon: 'brain',
    render: (chat, context) => memoryTab(chat, context),
    onAction(action, chat, context) {
      if (action.name === 'pick') pick(chat, context, action)
      else if (action.name === 'how-fold') {
        const open = (action.value as { open?: unknown } | null)?.open
        if (typeof open === 'boolean') deps.setHowOpen?.(context, open)
      } else if (action.name === 'full-set' || action.name === 'full-default') fullAction(chat, context, action)
      else deps.learnedAction?.(action, chat, context)
    },
  }

  // The slider: a number (saved as the chat's own), or back to the default.
  const fullAction = (chat: ChatDetail, context: ExtensionContext, action: ExtensionAction) => {
    const full = deps.full?.(context, chat)
    if (!full || !deps.setFull) return
    if (action.name === 'full-default') return deps.setFull(context, chat, undefined)
    const value = action.value
    if (typeof value !== 'number' || !Number.isInteger(value) || value < FULL_MESSAGES_MIN || value > FULL_MESSAGES_MAX) return
    // Picking the default is the same as following it, so a later change in Settings reaches this chat too.
    deps.setFull(context, chat, value === full.fallback && full.from !== 'lead' ? undefined : value)
  }

  // The tab: what the agent learned and the way into the history, then, folded, how memory works: how many of the latest
  // messages go in full, and how the whole log reaches the next session, with the map.
  const memoryTab = (chat: ChatDetail, context: ExtensionContext): ExtensionView => {
    const learned = deps.learned?.(chat, context)
    const view = mapOf(context, chat)
    const recent = view.mode === 'tree' && view.full ? fullRow(view.full, view.capped, fullWarnings(view.messages, view.map.sent, view.full.value)) : recentLine(view.map)
    // Spacing, by DESIGN.md's rule of more space between groups than inside one: rows are 12 apart, the fold 20 below.
    return {
      type: 'stack',
      gap: 'loose',
      children: [
        {
          type: 'stack',
          gap: 'relaxed',
          children: [
            ...(learned ? [learned] : []),
            ...(view.messages.length ? [browseRow(view.mode)] : [{ type: 'text' as const, small: true, tone: 'muted' as const, text: NO_MESSAGES_TEXT }]),
          ],
        },
        {
          type: 'section',
          title: HOW_TITLE,
          key: 'how',
          open: deps.howOpen?.(context) ?? false,
          fold: 'how-fold',
          children: [
            {
              type: 'stack',
              gap: 'relaxed',
              children: [
                { type: 'text', small: true, tone: 'muted', text: HOW_ABOUT },
                ...(recent ? [recent] : []),
                ...(view.messages.length ? [logView(view, context)] : []),
              ],
            },
          ],
        },
      ],
    }
  }
  // The way into the popup: every message and summary, whole.
  const browseRow = (mode: Mode): ExtensionView => ({
    type: 'row',
    children: [{ type: 'button', label: BROWSE_LABEL, hint: BROWSE_HINT, popup: MAP_ID, action: { name: 'pick', ...(mode === 'tree' && { value: 'range:' }) } }],
  })

  // How many of the latest messages every message carries, in full, as a row of its own so it doesn't read as part of
  // Learned above it: "Messages in full ⓘ  ──●──── 6". Under the name, where the number comes from: the default
  // (Settings), the lead's (a subagent), or this chat's own with Use default. Under the row, amber, what too few or too
  // many means for this chat (following the thumb), and a short note when the chars cap cut it.
  const fullRow = (
    full: { value: number; from: 'own' | 'lead' | 'default'; fallback: number },
    capped: number | undefined,
    warn: NumberWarning[],
  ): ExtensionView => {
    const source: ExtensionView =
      full.from === 'own'
        ? {
            type: 'row',
            children: [
              { type: 'text', small: true, tone: 'muted', text: 'This chat only' },
              {
                type: 'button',
                label: 'Use default',
                variant: 'ghost',
                hint: `Back to ${full.fallback}, the default in Settings → Memory`,
                action: { name: 'full-default' },
              },
            ],
          }
        : { type: 'text', small: true, tone: 'muted', text: full.from === 'lead' ? 'From the chat that started it' : FROM_SETTINGS }
    const row: ExtensionView = {
      type: 'slider',
      label: FULL_LABEL,
      hint: FULL_HINT,
      value: full.value,
      min: FULL_MESSAGES_MIN,
      max: FULL_MESSAGES_MAX,
      steps: FULL_STEPS,
      action: 'full-set',
      under: [source],
      warn,
    }
    if (capped === undefined) return row
    return { type: 'stack', gap: 'tight', children: [row, { type: 'text', small: true, tone: 'muted', text: cappedText(capped) }] }
  }

  // The rolling summary's row: "Latest messages · 41 in full", with the older ones (summaries or one line each) in its
  // tooltip.
  const recentLine = (map: MemoryMap): ExtensionView | undefined => {
    if (!map.count) return undefined
    const totals = totalsOf(map)
    const full = totals.find((t) => t.kind === 'full')?.count ?? 0
    const shorter = totals.filter((t) => t.kind !== 'full' && t.kind !== 'left out').reduce((sum, t) => sum + t.count, 0)
    const count = map.whole ? `All ${map.count.toLocaleString('en-US')} in full` : `${full.toLocaleString('en-US')} in full`
    const hint = map.whole
      ? `Every message of this chat goes to the next session word for word: all ${plural(map.count, 'message')} fit.`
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

  const logView = (view: ReturnType<typeof mapOf>, context: ExtensionContext): ExtensionView => {
      const { mode, messages, map } = view
      const shown = countsShown(context)
      // Word for word counts the number set above plus the messages since memory was last rebuilt, which also go in
      // full: said under the row, so two numbers for "in full" don't read as a mistake (ME-04).
      const kept = mode === 'tree' && view.full ? (view.capped ?? view.full.value) : undefined
      const about = (kind: PartKind, count: number) => {
        const newer = kept !== undefined && kind === 'full' ? count - kept : 0
        return newer > 0 ? fullSplitText(kept!, newer) : undefined
      }
      const rows: ExtensionListItem[] = totalsOf(map).map(({ kind, count, chars, sent }) => {
        const description = [about(kind, count), shown ? sizeText(chars, sent) : undefined].filter(Boolean).join(' · ')
        return {
        key: kind,
        label: `${PART_LABEL[kind]} · ${count.toLocaleString('en-US')}`,
        ...(description && { description }),
        dot: PART_TONE[kind],
        hint: PART_HINT[kind],
        popup: MAP_ID,
        // The popup opens on the stretch this kind covers; the summaries cover most of the chat, so on the whole of it.
        action: {
          name: 'pick',
          value: mode !== 'tree' ? pickOfPart(map.parts.find((part) => part.kind === kind)!) : kind === 'summary' ? 'range:' : `range:${rangeKey(spanOf(map.parts, kind)!)}:${kind}`,
        },
      }
      })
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
                  { type: 'text', small: true, tone: 'muted', text: plural(map.count, 'message'), hint: STATS_HINT.messages },
                ],
              },
              strip(map, messages),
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

  // Picks a part. Rolling mode: the part or message shown. Tree mode ("range:from-to", from the tab's rows): the
  // popup opens zoomed into that stretch, or on the whole chat when it's all of it.
  const pick = (chat: ChatDetail, context: ExtensionContext, action: ExtensionAction) => {
    const state = stateOf(chat.id)
    const value = typeof action.value === 'string' ? action.value : undefined
    if (deps.mode(context) === 'tree') {
      const count = deps.messages(context, chat.id).length
      // "range:from-to", or "range:from-to:kind" from a part's row, so the breadcrumb names that part.
      const [stretch, kind] = value?.startsWith('range:') ? value.slice(6).split(':') : []
      const range = stretch ? parseRange(stretch, count) : undefined
      const label = kind && kind in PART_LABEL ? PART_LABEL[kind as PartKind] : undefined
      Object.assign(state, fresh(), { path: range && range.to - range.from < count ? [{ ...range, ...(label && { label }) }] : [] })
      return
    }
    state.picked = value
  }

  const messageView = (message: MemoryMessage, shown: boolean): ExtensionView[] => {
    const cut = message.text.length > MESSAGE_SHOWN_CHARS
    return [
      ...(shown ? [{ type: 'text' as const, small: true, tone: 'muted' as const, text: `${formatChars(message.text.length)} chars` }] : []),
      { type: 'markdown', text: cut ? headOf(message.text, MESSAGE_SHOWN_CHARS) : message.text },
      ...(cut
        ? [{ type: 'text' as const, small: true, tone: 'muted' as const, text: 'Cut short here. Agents can zoom into the whole message.' }]
        : []),
    ]
  }

  // A stretch's ids for a hint, where they're secondary: "Messages 16–31".
  const idsText = ({ from, to }: Range) => (to - from === 1 ? `Message ${from}` : `Messages ${from}–${to - 1}`)
  // A stretch by when it was written, from its first conversation message to its last: what a person remembers it by.
  const stretchWhen = (messages: readonly MemoryMessage[], { from, to }: Range) => {
    let first = from
    while (first < to - 1 && !isConversation(messages[first]!.kind)) first++
    let last = to - 1
    while (last > first && !isConversation(messages[last]!.kind)) last--
    return spanWhen(messages[first]!.at, messages[last]!.at)
  }

  // Tree mode's actions. zoom: into a stretch, from a bar cell, a stretch dragged across the bar, or a list row (a
  // stretch of one message opens it). open: one message whole. up: one level out (the breadcrumb's ←, Backspace or
  // ⌘↑; Esc closes the popup, as in every popup). crumb: back to a level of the breadcrumb, 0 the whole chat.
  const explore = (state: ChatState, action: ExtensionAction, count: number) => {
    const here = state.path.at(-1) ?? { from: 0, to: count }
    if (action.name === 'zoom') {
      const range = parseRange(action.value, count)
      if (!range || range.from < here.from || range.to > here.to) return
      if (range.to - range.from === 1) state.message = range.from
      else if (range.from !== here.from || range.to !== here.to) Object.assign(state, { path: [...state.path, range], message: undefined, came: undefined, shown: MESSAGE_PAGE })
    }
    if (action.name === 'open' && typeof action.value === 'number' && action.value >= here.from && action.value < here.to) state.message = action.value
    if (action.name === 'up') {
      if (state.message !== undefined) [state.came, state.message] = [{ from: state.message, to: state.message + 1 }, undefined]
      else if (state.path.length) [state.came, state.shown] = [state.path.pop(), MESSAGE_PAGE]
    }
    if (action.name === 'crumb' && typeof action.value === 'number' && action.value >= 0 && action.value <= state.path.length) {
      Object.assign(state, { came: state.path[action.value], path: state.path.slice(0, action.value), message: undefined, shown: MESSAGE_PAGE })
    }
  }

  // Where the popup is: Whole chat › Dec 7, 3:35 – 4:10 PM › Dec 7, 3:41 PM, each level by when it was written (or by
  // the tab's row it was opened from), its ids in its hint. Each level but the last goes back to it.
  const breadcrumb = (state: ChatState, messages: readonly MemoryMessage[]): ExtensionView => {
    const levels: { label: string; hint?: string }[] = [
      { label: 'Whole chat' },
      ...state.path.map((range) => ({ label: range.label ?? stretchWhen(messages, range), hint: idsText(range) })),
      ...(state.message !== undefined ? [{ label: when(messages[state.message]!.at), hint: idsText({ from: state.message, to: state.message + 1 }) }] : []),
    ]
    return {
      type: 'breadcrumb',
      label: 'Where you are in this chat',
      items: levels.map((level, i) => ({ ...level, ...(i < levels.length - 1 && { action: { name: 'crumb', value: i } }) })),
      ...(levels.length > 1 && { up: { name: 'up' } }),
    }
  }

  // One message whole, with steps to its neighbours in the stretch.
  const messageDetail = (map: MemoryMap, messages: MemoryMessage[], here: Range, id: number, counts: boolean): ExtensionView[] => {
    const message = messages[id]!
    const kind = kindOf(map.parts, { from: id, to: id + 1 })
    const cut = message.text.length > MESSAGE_SHOWN_CHARS
    // Its neighbours in the conversation; the tool calls between aren't shown.
    let older = id - 1
    while (older >= here.from && !isConversation(messages[older]!.kind)) older--
    let newer = id + 1
    while (newer < here.to && !isConversation(messages[newer]!.kind)) newer++
    return [
      {
        type: 'row',
        children: [
          ...(kind ? [{ type: 'badge' as const, text: PART_LABEL[kind], tone: PART_TONE[kind], hint: PART_HINT[kind] }] : []),
          { type: 'text', small: true, tone: 'muted', text: `${KIND_LABEL[message.kind]} · ${when(message.at)}${counts ? ` · ${formatChars(message.text.length)} chars` : ''}` },
        ],
      },
      { type: 'markdown', text: cut ? headOf(message.text, MESSAGE_SHOWN_CHARS) : message.text },
      ...(cut ? [{ type: 'text' as const, small: true, tone: 'muted' as const, text: 'Cut short here. Agents can zoom into the whole message.' }] : []),
      {
        type: 'row',
        children: [
          { type: 'button', label: 'Older', variant: 'ghost', disabled: older < here.from, action: { name: 'open', value: older } },
          { type: 'button', label: 'Newer', variant: 'ghost', disabled: newer >= here.to, action: { name: 'open', value: newer } },
          { type: 'text', small: true, tone: 'muted', text: `Agents open it with zoom(${id})` },
        ],
      },
    ]
  }

  // The popup in tree mode: where you are, a bar of the stretch's groups (or messages) coloured by how the next session
  // gets them, what the stretch's own summary says, then its groups' summaries (or its messages, a page at a time).
  // Only the groups on screen are read, so it costs the same at #0–14702 as at #0–63.
  const explorer = (map: MemoryMap, messages: MemoryMessage[], summaries: Summaries, state: ChatState, counts: boolean): ExtensionView => {
    const count = messages.length
    const talk = (range: Range) => conversationIn(messages, range.from, range.to)
    // Messages were deleted since: what was opened may not exist any more, so start from the whole chat.
    if (state.path.some((range) => range.to > count) || (state.message ?? 0) >= count) Object.assign(state, fresh())
    const here = state.path.at(-1) ?? { from: 0, to: count }
    // How many messages are in view: the whole chat's, or the stretch's out of them, so a stretch never reads as the
    // whole chat (ME-06).
    const inView = state.path.length ? `${talk(here).toLocaleString('en-US')} of ${plural(map.count, 'message')}` : plural(map.count, 'message')
    const header: ExtensionView = {
      type: 'row',
      justify: 'between',
      children: [
        breadcrumb(state, messages),
        { type: 'text', small: true, tone: 'muted', text: counts ? `${inView} · next session ${tokensText(map.sent)}` : inView, hint: STATS_HINT.messages },
      ],
    }
    if (state.message !== undefined) {
      return { type: 'stack', gap: 'relaxed', children: [header, ...messageDetail(map, messages, here, state.message, counts)] }
    }
    const read = lineReader(messages, summaries)
    // Only the conversation is listed and counted: a stretch of nothing but tool calls has no group.
    const short = listsMessages({ from: 0, to: talk(here) })
    const groups: Group[] = (
      short
        ? Array.from({ length: here.to - here.from }, (_, i) => ({ from: here.from + i, to: here.from + i + 1 }))
        : groupsOf(here, count)
    ).filter((group) => talk(group) > 0)
    const kinds = groups.map((group) => kindOf(map.parts, group))
    const came = state.came && groups.find((group) => group.from === state.came!.from && group.to === state.came!.to)
    const size = groups.find((group) => group.block)?.block?.n
    // The bar's cells start with a clock time when the stretch is one day, else a date: short enough for a narrow cell.
    const oneDay = groups.length > 0 && sameDayAt(messages[groups[0]!.from]!.at, messages[groups.at(-1)!.to - 1]!.at)
    const bar: ExtensionView = {
      type: 'icicle',
      label: `${stretchWhen(messages, here)}, by how the next session gets them`,
      from: here.from,
      to: here.to,
      action: 'zoom',
      range: 'zoom',
      rows: [
        {
          label: short ? 'Messages' : `Groups of ${(size ?? 1).toLocaleString('en-US')}`,
          cells: groups.map((group, i) => ({
            key: rangeKey(group),
            from: group.from,
            to: group.to,
            // When it starts, short enough not to be cut in a narrow cell; its ids on hover, the list below in full.
            label: cellWhen(messages[group.from]!.at, oneDay),
            hint: idsText(group),
            ...(kinds[i] && { tone: PART_TONE[kinds[i]!] }),
          })),
        },
      ],
      ...(came && { selected: rangeKey(came) }),
      legend: KIND_ORDER.filter((kind) => kinds.includes(kind)).map((kind) => ({ tone: PART_TONE[kind], label: PART_LABEL[kind], hint: PART_HINT[kind] })),
      ends: [when(messages[here.from]!.at), when(messages[here.to - 1]!.at)],
    }
    // The stretch's own summary, when it's one block of the tree: the line agents get when they zoom out this far.
    const node = state.path.length && isNode(count, here.from, here.to - here.from) ? nodeOf(messages, summaries, here.from, here.to - here.from, read) : undefined
    const own: ExtensionView[] = node
      ? [
          {
            type: 'stack',
            gap: 'tight',
            children: [
              { type: 'text', small: true, tone: 'muted', text: node.state === 'pending' ? 'Not summarized yet. Until it is, agents get this cut-short stand-in:' : `Summary of these ${plural(talk(here), 'message')}` },
              { type: 'text', text: shownLine(node.text) },
              { type: 'text', small: true, tone: 'muted', text: `Agents open it with zoom(${here.from}, ${here.to - here.from})` },
            ],
          },
        ]
      : []
    const listed = short ? Math.min(groups.length, state.shown) : groups.length
    // Groups by when they were written; a burst of messages can give two the same minute, and only then do their
    // numbers follow, so no two rows read alike.
    const spans = short ? [] : groups.map((group) => stretchWhen(messages, group))
    const titles = spans.map((span, i) => (spans.indexOf(span) !== spans.lastIndexOf(span) ? `${span} · ${idsText(groups[i]!).replace(/^Messages? /, '')}` : span))
    const items: ExtensionListItem[] = short
      ? groups.slice(0, listed).map((group, i) => {
          const message = messages[group.from]!
          return {
            key: `m${group.from}`,
            label: KIND_LABEL[message.kind],
            detail: when(message.at),
            hint: idsText(group),
            description: previewOf(message),
            ...(kinds[i] && { dot: PART_TONE[kinds[i]!] }),
            ...(came === group && { selected: true }),
            action: { name: 'open', value: group.from },
          }
        })
      : groups.map((group, i) => {
          const line = group.block ? nodeOf(messages, summaries, group.block.id, group.block.n, read) : undefined
          const description = line
            ? line.state === 'pending'
              ? `Not summarized yet. ${shownLine(line.text)}`
              : shownLine(line.text)
            : group.to === count
              ? 'The newest messages, not one group yet.'
              : CUT_GROUP_TEXT
          return {
            key: rangeKey(group),
            label: titles[i]!,
            hint: idsText(group),
            detail: counts && line ? `${plural(talk(group), 'message')} · ${tokensText(line.text.length)}` : plural(talk(group), 'message'),
            description,
            ...(kinds[i] && { dot: PART_TONE[kinds[i]!] }),
            ...(came === group && { selected: true }),
            action: { name: 'zoom', value: rangeKey(group) },
          }
        })
    const waiting = kinds.includes('pending') ? waitingLine(map) : undefined
    return {
      type: 'stack',
      gap: 'relaxed',
      children: [
        header,
        { type: 'stack', gap: 'normal', children: [bar, ...(waiting ? [waiting] : [])] },
        ...own,
        { type: 'list', label: short ? `Messages ${stretchWhen(messages, here)}` : `Groups in ${stretchWhen(messages, here)}`, items },
        ...(listed < groups.length
          ? [
              {
                type: 'row' as const,
                children: [
                  { type: 'button' as const, label: `Show ${Math.min(MESSAGE_PAGE, groups.length - listed)} more`, action: { name: 'more' } },
                  { type: 'text' as const, small: true, tone: 'muted' as const, text: `${listed} of ${groups.length} shown` },
                ],
              },
            ]
          : []),
      ],
    }
  }

  const overview = (map: MemoryMap, messages: MemoryMessage[], counts: boolean): ExtensionView => ({
    type: 'stack',
    gap: 'normal',
    children: [
      strip(map, messages),
      ...(map.whole ? [wholeLine] : []),
      {
        type: 'list',
        label: 'Parts of the log',
        items: map.parts.map((part) => ({
          key: `${part.kind}:${part.from}`,
          label: PART_LABEL[part.kind],
          detail: part.sent ? (counts ? tokensText(part.sent) : 'Sent') : 'Not sent',
          description: [stretchWhen(messages, part), plural(part.to - part.from, 'message'), ...(counts ? [sizeText(part.chars, part.sent)] : [])].join(' · '),
          dot: PART_TONE[part.kind],
          hint: `${PART_HINT[part.kind]} ${idsText(part)}.`,
          action: { name: 'pick', value: pickOfPart(part) },
        })),
      },
      ...totalLine(map, counts),
    ],
  })

  const rollingSide = (messages: MemoryMessage[], rolling: Rolling | undefined, picked: Picked): ExtensionView => {
    const { summary, from, omitted, start } = rollingParts(messages, rolling, true)
    const messageRow = (id: number, full: boolean): ExtensionListItem => ({
      key: `m${id}`,
      label: `${KIND_LABEL[messages[id]!.kind]}: ${previewOf(messages[id]!)}`,
      detail: when(messages[id]!.at),
      hint: idsText({ from: id, to: id + 1 }),
      selected: picked === `m${id}`,
      action: { name: 'pick', value: `m${id}` },
      ...(full && { badges: [{ text: 'Full', tone: 'accent' as const }] }),
    })
    const items: ExtensionListItem[] = [
      ...(summary
        ? [{ key: 'summary', label: 'Summary', detail: plural(summary.upTo, 'message'), hint: idsText({ from: 0, to: summary.upTo }), dot: 'success' as const, selected: picked === 'summary', action: { name: 'pick', value: 'summary' } }]
        : []),
      ...(omitted > from
        ? [{ key: 'left out', label: 'Left out', detail: plural(omitted - from, 'message'), hint: idsText({ from, to: omitted }), dot: 'faint' as const, selected: picked === 'left out', action: { name: 'pick', value: 'left out' } }]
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
    const { summary, from, omitted, start } = rollingParts(messages, rolling, true)
    if (picked === 'summary' && summary) {
      return {
        type: 'stack',
        gap: 'normal',
        children: [
          strip(map, messages, { from: 0, to: from }),
          { type: 'heading', text: `Summary of the first ${plural(summary.upTo, 'message')}` },
          {
            type: 'text',
            small: true,
            tone: 'muted',
            text: `${stretchWhen(messages, { from: 0, to: summary.upTo })}.${counts ? ` ${formatChars(summary.text.length)} chars (${tokensText(summary.text.length)}).` : ''}`,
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
          strip(map, messages, { from, to: omitted }),
          { type: 'heading', text: `${plural(omitted - from, 'message')} left out` },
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
          strip(map, messages, { from: id, to: id + 1 }),
          { type: 'heading', text: `${KIND_LABEL[messages[id]!.kind]}, ${when(messages[id]!.at)}` },
          { type: 'row', children: [{ type: 'badge', text: full ? 'In full' : 'One line', tone: full ? 'accent' : 'muted' }] },
          ...(full ? [] : [{ type: 'text' as const, small: true, tone: 'muted' as const, text: 'Sent as one line until the next fold takes it into the summary.' }]),
          { type: 'divider' },
          ...messageView(messages[id]!, counts),
        ],
      }
    }
    return overview(map, messages, counts)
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
        return { type: 'stack', gap: 'normal', children: [strip(view.map, view.messages), wholeLine, ...totalLine(view.map, counts)] }
      }
      if (view.summaries) {
        // An empty state: one line and one quiet line saying what shows up (DESIGN.md → Empty states).
        if (view.map.whole) return { type: 'empty', title: 'Nothing summarized yet', text: EMPTY_TREE_TEXT }
        return explorer(view.map, view.messages, view.summaries, state, counts)
      }
      const side = rollingSide(view.messages, view.rolling, state.picked)
      const main = rollingMain(view.map, view.messages, view.rolling, state.picked, counts)
      return { type: 'split', side, main, open: state.picked !== undefined, back: { name: 'back' } }
    },
    onAction(action, chat, context) {
      const state = stateOf(chat.id)
      if (action.name === 'back') state.picked = undefined
      if (action.name === 'pick') pick(chat, context, action)
      if (action.name === 'more') state.shown += MESSAGE_PAGE
      if (deps.mode(context) === 'tree') explore(state, action, deps.messages(context, chat.id).length)
    },
    onOpen(chat) {
      Object.assign(stateOf(chat.id), fresh())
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
