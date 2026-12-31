import type { Extension } from '@kothar/extension-api'
import { defaultFull, FULL_SETTING, fullOf, setOwnFull } from './full-messages.ts'
import { messagesOf, openLatest, redraw } from './host.ts'
import { LEARNED_OPEN_KEY } from './learned-panel.ts'
import { LEARN_DESCRIPTION } from './learned-prompts.ts'
import { openLearnedService, type LearnedOptions } from './learned-service.ts'
import { MEMORY_NAME } from './name.ts'
import { createMemoryPanels, FULL_HINT, FULL_STEPS, FULL_WARNINGS_TYPICAL } from './panel.ts'
import { promptOf, PROMPTS, type PromptId } from './prompts.ts'
import { search, SEARCH_MAX_LIMIT } from './search.ts'
import { storageView } from './storage.ts'
import { modeOf, openSummariesService, SUMMARIES_AT_ONCE, type SummariesOptions } from './summaries-service.ts'
import { dateOf, FULL_MESSAGES, FULL_MESSAGES_MAX, FULL_MESSAGES_MIN, nextFull, zoom, ZOOM_PAGE_CHARS } from './tree.ts'

// Memory: the extension as Kothar sees it (its settings, tools, prompts, panels and hooks), each handed to one of two
// services: a chat's older messages as summaries (summaries-service.ts), and the rules it keeps (learned-service.ts).

// In the extension's own storage while How memory works is unfolded in the Memory tab (a dot file, as list-sort.ts's).
const HOW_OPEN_FILE = '.how-open'

// Options for tests and kothar-bench; Kothar loads the default export.
export type MemoryExtensionOptions = SummariesOptions & LearnedOptions

const integer = (value: unknown, name: string) => {
  if (value === undefined) return undefined
  if (!Number.isInteger(value)) throw new Error(`${name} must be a whole number`)
  return value as number
}
const PARENT = { type: 'boolean', description: "A subagent's parent chat, as it was at launch" }

// whenIdle: resolves once the summaries every touched chat needs are written (tests and kothar-bench).
export function createMemoryExtension(options: MemoryExtensionOptions = {}): Extension & { whenIdle(): Promise<void>; whenLearned(): Promise<void> } {
  const latest = openLatest()
  const { remember } = latest
  const summaries = openSummariesService(latest, options)
  const learned = openLearnedService(latest, options)

  // The Memory tab and map (panel.ts): what the next session sees of the open chat, read-only.
  const view = createMemoryPanels({
    mode: (context) => modeOf(context.values),
    full: (context, chat) => ({ ...fullOf(remember(context), context.values, chat), fallback: defaultFull(context.values) }),
    setFull(context, chat, value) {
      const host = remember(context)
      setOwnFull(host, chat.id, value)
      redraw(host, chat.id)
    },
    nextFull: (context, chat, messages, full) => nextFull(messages, remember(context).chatStorage(chat.id), { full }),
    messages: (context, chatId) => messagesOf(remember(context), chatId) ?? [],
    tree: (context, chatId) => summaries.treeOf(remember(context), chatId),
    learned: (chat, context) => learned.section.renderLearned(chat, context),
    learnedAction: (action, chat, context) => learned.section.onAction(action, chat, context),
    rolling: (context, chatId, messages) => summaries.rollingOf(remember(context), chatId, messages),
    // One choice for every chat: whoever wants the map wants it everywhere. The file is there while it's unfolded.
    howOpen(context) {
      try {
        return remember(context).storage.read(HOW_OPEN_FILE) !== undefined
      } catch {
        return false // Unreadable: folded, as it starts.
      }
    },
    setHowOpen(context, open) {
      const { storage } = remember(context)
      if (open) storage.write(HOW_OPEN_FILE, 'How memory works is unfolded in the Memory tab.\n')
      else storage.remove(HOW_OPEN_FILE)
    },
  })

  return {
    whenIdle: summaries.whenIdle,
    whenLearned: learned.whenIdle,
    id: 'memory',
    name: MEMORY_NAME,
    summary: 'Chats remember everything, summarized',
    docs: 'https://kothar.sh/docs/memory/',
    description:
      'Every chat remembers its whole conversation: older messages as short summaries an agent can zoom back into. ' +
      'Off, a fresh session sees only the latest messages that fit.',
    enabledByDefault: true,
    prompts: [...PROMPTS],
    // 1: Notice rules starts off for new installs; a garage from before keeps it on unless it was turned off.
    settingsVersion: 1,
    migrateSettings(saved, from, where) {
      if (from >= 1 || where.spaceId !== undefined || 'learnedNotice' in saved) return saved
      return { ...saved, learnedNotice: true }
    },
    // In view: whether Memory is on, and whether it keeps rules. Everything else is for the few who tune it.
    settings: [
      {
        key: 'mode',
        label: 'Older messages',
        description:
          'How a chat remembers what no longer fits in full. Summary tree (the default): a line per message and per ' +
          'block, finer toward the present, which agents can zoom into; more detail, many more summary calls. Rolling ' +
          'summary: one summary of everything older than the latest messages, rewritten as they leave; few summary ' +
          'calls.',
        advanced: true,
        type: 'select',
        options: [
          { value: 'tree', label: 'Summary tree' },
          { value: 'rolling', label: 'Rolling summary' },
        ],
        default: 'tree',
      },
      {
        key: 'summariesAtOnce',
        label: 'Summaries at once',
        description: 'How many summary calls run at the same time, each for a different chat or part of a long chat.',
        hint: 'More catches up sooner but uses your limits faster.',
        advanced: true,
        type: 'number',
        default: SUMMARIES_AT_ONCE,
        min: 1,
        max: 8,
        integer: true,
      },
      {
        key: FULL_SETTING,
        label: 'Messages in full',
        description:
          'How many recent messages each session gets word for word. Older ones go as short summaries it can zoom ' +
          'into. This is the default for each chat; change one chat in its Memory tab. Subagents take the number of ' +
          'the chat that started them. With the summary tree.',
        hint: FULL_HINT,
        advanced: true,
        type: 'number',
        default: FULL_MESSAGES,
        min: FULL_MESSAGES_MIN,
        max: FULL_MESSAGES_MAX,
        integer: true,
        slider: { steps: FULL_STEPS },
        warn: FULL_WARNINGS_TYPICAL,
      },
      {
        key: 'learned',
        label: 'Remember my rules and preferences',
        description:
          'Rules and facts the agent notes itself, sent to every session. Such as "always run the tests": they go ' +
          'right after AGENTS.md, so they last after old messages are summarized. This is the default for each chat; ' +
          'switch one chat in its Memory tab. Subagents take the setting of the chat that started them.',
        type: 'boolean',
        default: true,
      },
      {
        key: LEARNED_OPEN_KEY,
        label: 'Show Learned open',
        description: 'Learned starts unfolded in a chat’s Memory tab. Folding or unfolding it in a chat is remembered for that chat.',
        advanced: true,
        type: 'boolean',
        default: false,
      },
      {
        key: 'learnedNotice',
        label: 'Notice rules in new messages',
        description: 'After each turn, a small model reads your new messages for rules to keep. It runs one call on your own login and notes what it finds in Learned.',
        hint: 'Off by default: it spends usage after every turn. Off, the agent still notes rules itself.',
        advanced: true,
        type: 'boolean',
        default: false,
      },
      { key: 'noticeRules', label: 'Rules and preferences', under: 'learnedNotice', type: 'boolean', default: true },
      { key: 'noticeCorrections', label: 'Corrections', under: 'learnedNotice', type: 'boolean', default: true },
      { key: 'noticeFacts', label: 'Facts about you and the project', under: 'learnedNotice', type: 'boolean', default: true },
    ],
    tools: [
      {
        name: 'learn',
        description: LEARN_DESCRIPTION,
        inputSchema: {
          type: 'object',
          properties: {
            text: { type: 'string', description: 'The rule or fact, as one short sentence' },
            replaces: { type: 'string', description: 'An earlier line this one replaces: its number or its words' },
            topic: { type: 'string', description: 'The Learned heading it belongs under, or a new short one when none fits' },
          },
          required: ['text'],
        },
        offered: (caller) => !!latest.host && learned.isOn(latest.host, caller),
        run: learned.learn,
      },
      {
        name: 'forget_learned',
        description: 'Forget one of your Learned items once it is out of date or the user revoked it. line: its number in the list or its words.',
        inputSchema: { type: 'object', properties: { line: { type: 'string' } }, required: ['line'] },
        offered: (caller) => !!latest.host && learned.isOn(latest.host, caller),
        run: learned.forgetLearned,
      },
      {
        name: 'zoom',
        description:
          'Open a line of your memory. zoom(id, n) gives the two lines of n/2 under line id+n; any block works, n a ' +
          'power of 2 and id a multiple of n, so you can zoom out too. zoom(id, 1) gives message id whole, in pages ' +
          `of ${ZOOM_PAGE_CHARS.toLocaleString('en-US')} characters (offset and limit pick a part). tools: true with ` +
          "n=1 adds the tool calls and output of reply id's turn, left out otherwise.",
        inputSchema: {
          type: 'object',
          properties: {
            id: { type: 'integer' },
            n: { type: 'integer' },
            offset: { type: 'integer' },
            limit: { type: 'integer' },
            tools: { type: 'boolean', description: "With n=1: also the tool calls and output of the reply's turn" },
            parent: PARENT,
          },
          required: ['id'],
        },
        offered: () => true,
        run(input, { caller, host }) {
          const { messages, summaries: tree } = summaries.readable(caller, host, input.parent)
          const id = integer(input.id, 'id')!
          if (input.tools !== undefined && typeof input.tools !== 'boolean') throw new Error('tools must be true or false')
          return zoom(messages, tree, id, integer(input.n, 'n'), integer(input.offset, 'offset'), integer(input.limit, 'limit'), input.tools === true)
        },
      },
      {
        name: 'date',
        description: 'The date and time of message id in your memory.',
        inputSchema: { type: 'object', properties: { id: { type: 'integer' }, parent: PARENT }, required: ['id'] },
        offered: () => true,
        run(input, { caller, host }) {
          return dateOf(summaries.readable(caller, host, input.parent).messages, integer(input.id, 'id')!)
        },
      },
      {
        name: 'search',
        description:
          'Find exact words in your whole memory: every saved message (tool output too) and summary line. All words ' +
          'must match, case-insensitive; "quotes" match a phrase. Gives the best matches, each with its id to zoom.',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Words to find; a phrase in "quotes" matches as written' },
            limit: { type: 'integer', description: `How many matches to give, up to ${SEARCH_MAX_LIMIT} (default 10)` },
            from: { type: 'integer', description: 'The first message id to look in' },
            to: { type: 'integer', description: 'The last message id to look in' },
            parent: PARENT,
          },
          required: ['query'],
        },
        offered: () => true,
        run(input, { caller, host }) {
          if (typeof input.query !== 'string') throw new Error('query must be text')
          const { messages, summaries: tree } = summaries.readable(caller, host, input.parent)
          // The rolling summary has no lines to search; its summaries.jsonl (if any) is left over from the tree.
          const lines = modeOf(latest.values) === 'tree' ? tree : undefined
          const options = { limit: integer(input.limit, 'limit'), from: integer(input.from, 'from'), to: integer(input.to, 'to') }
          return search(messages, lines, input.query, options)
        },
      },
    ],
    // Learned, right after the user's instructions (About you), counted in the Memory tab.
    contextInstructions({ chat }, context) {
      const text = learned.block(remember(context), context.values, chat)
      return text ? [{ title: 'Learned', text, counted: 'own' as const }] : undefined
    },
    memory: {
      view: (request, context) => summaries.view(request, remember(context), context.values),
      instructions({ chat, tools }, context) {
        const host = remember(context)
        const rolling = modeOf(context.values) === 'rolling'
        const text = (id: PromptId) => promptOf(host, id)
        return [
          text(rolling ? 'rolling' : 'tree'),
          ...(tools ? [text(rolling ? 'rolling-zoom' : 'tree-zoom')] : []),
          // How to search: the summary tree's, which it searches too; with the rolling summary the tool's own words do.
          ...(tools && !rolling ? [text('search')] : []),
          ...(tools && chat.worker ? [text('parent-zoom')] : []),
          ...(tools && learned.isOn(host, chat) ? [text('learned-pin')] : []),
        ].join('\n\n')
      },
    },
    statusLine: (chat, context) => summaries.statusLine(remember(context), chat.id, modeOf(context.values)),
    panels: view.panels,
    upgrades: [learned.upgrade],
    noteViews: [learned.cardView],
    // Where the summaries are kept, and deleting the unused mode's: few people need it, so it waits under More.
    settingsView: {
      advanced: true,
      render(context) {
        return storageView(remember(context), summaries.modeInUse(context.values))
      },
      onAction(action, context) {
        const host = remember(context)
        if (action.name !== 'delete' || (action.value !== 'tree' && action.value !== 'rolling')) return
        summaries.deleteMode(host, action.value)
      },
    },
    onStart(context) {
      const host = remember(context)
      if (!summaries.open(host)) return
      learned.open(host)
      summaries.catchUp(host)
      learned.catchUp(host)
    },
    onSettingsChanged({ key, previous }, context) {
      const host = remember(context)
      // A new default number in full: the tabs that follow it say so at once (sessions take it at their next message).
      if (key === FULL_SETTING) redraw(host)
      if (key !== 'mode') return
      redraw(host)
      summaries.modeChanged(host, previous === 'tree' ? 'tree' : 'rolling')
    },
    onStop() {
      summaries.close()
      learned.close()
    },
    onSessionEnded({ chat }, context) {
      learned.postSaves(remember(context), chat.id)
      summaries.touch(chat.id)
    },
    onTurnCompleted({ chat }, context) {
      learned.postSaves(remember(context), chat.id)
      if (!chat.worker) learned.touch(chat.id)
    },
    onChatRemoved(chat) {
      summaries.forget(chat.id)
      learned.forget(chat.id)
      view.forget(chat.id)
    },
    onMessagesRemoved({ chat, firstMessage }, context) {
      const host = remember(context)
      view.forget(chat.id)
      learned.section.forget(chat.id)
      try {
        learned.forgetFrom(host, chat.id, firstMessage)
      } finally {
        // Whatever happens to Learned's files, no summary keeps what was deleted.
        summaries.forgetFrom(host, chat.id, firstMessage)
      }
    },
  }
}

export default createMemoryExtension()
