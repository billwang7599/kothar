import type { ChatSummary, MemoryMessage, Extension, ExtensionContext, ExtensionHost, ExtensionValues } from '@kothar/extension-api'
import {
  FOLD_INSTRUCTIONS,
  openRollingCompactor,
  readRolling,
  removeStaleRolling,
  ROLLING_FILE,
  ROLLING_INSTRUCTIONS,
  ROLLING_ZOOM_INSTRUCTIONS,
  rollingView,
  type Rolling,
} from './rolling.ts'
import { deleteSummaries, storageView } from './storage.ts'
import {
  COMPACTOR_INSTRUCTIONS,
  dateOf,
  isStale,
  MEMORY_INSTRUCTIONS,
  memoryView,
  openCompactor,
  openSummaries,
  summaryFileOf,
  zoom,
  ZOOM_INSTRUCTIONS,
  type Summaries,
} from './tree.ts'

export type MemoryMode = 'tree' | 'rolling'

export const PARENT_ZOOM_INSTRUCTIONS = "zoom and date read your parent chat's memory, as it was when it started you, with parent: true."

// One of this extension's prompts as the user left it in Settings (host.prompt), else its default, as with a host
// that has no prompts (a test's).
const promptOf = (host: { prompt?: (id: string) => string } | undefined, id: string, fallback: string) =>
  typeof host?.prompt === 'function' ? host.prompt(id) : fallback

// Its prompts (Settings → Extensions → Memory Tree → Prompts).
export const PROMPTS = [
  { id: 'rolling', label: 'How to read the memory (Rolling summary)', text: ROLLING_INSTRUCTIONS, where: 'instructions' },
  { id: 'rolling-zoom', label: 'How to zoom (Rolling summary)', text: ROLLING_ZOOM_INSTRUCTIONS, where: 'instructions' },
  { id: 'tree', label: 'How to read the memory (Summary tree)', text: MEMORY_INSTRUCTIONS, where: 'instructions' },
  { id: 'tree-zoom', label: 'How to zoom (Summary tree)', text: ZOOM_INSTRUCTIONS, where: 'instructions' },
  { id: 'parent-zoom', label: 'Reading the memory of the chat that started it (subagents)', text: PARENT_ZOOM_INSTRUCTIONS, where: 'instructions' },
  { id: 'learned-pin', label: 'When to note (Learned)', text: PIN_TOOL_INSTRUCTIONS, where: 'instructions' },
  {
    id: 'learned-notice',
    label: 'What counts as a rule',
    text: PIN_RULE,
    where: 'background',
    setting: 'learnedNotice',
    description:
      'Sent after each turn, with the kinds ticked above, to the model that writes memory summaries (a small one, such ' +
      'as Claude Haiku). Your edit is used from the next turn.',
  },
  {
    id: 'summarizer-rolling',
    label: 'The summarizer’s instructions (Rolling summary)',
    text: FOLD_INSTRUCTIONS,
    where: 'background',
    description: 'Sent to the model that folds new messages into the summary, outside the chat’s turn.',
  },
  {
    id: 'summarizer-tree',
    label: 'The summarizer’s instructions (Summary tree)',
    text: COMPACTOR_INSTRUCTIONS,
    where: 'background',
    description: 'Sent to the model that writes the summary lines, outside the chat’s turn.',
  },
] as const satisfies Extension['prompts']
const defaultOf = (id: (typeof PROMPTS)[number]['id']) => PROMPTS.find((prompt) => prompt.id === id)!.text

// The kinds of thing Notice rules looks for, as ticked in Settings.
const noticeKinds = (values: ExtensionValues) => NOTICE_KIND_KEYS.filter((kind) => values[kind] !== false)
// Whether the background pass notices rules at all: its switch on (off for new installs) and at least one kind ticked.
const noticing = (values: ExtensionValues) => values.learnedNotice === true && noticeKinds(values).length > 0

// Summary tree is the default; a saved 'rolling' keeps the rolling summary.
const modeOf = (values: ExtensionValues): MemoryMode => (values.mode === 'rolling' ? 'rolling' : 'tree')
// How many summary calls run at once: the setting, a whole number from 1, else SUMMARIES_AT_ONCE.
export const SUMMARIES_AT_ONCE = 3
const summariesAtOnce = (values: ExtensionValues) => {
  const value = values.summariesAtOnce
  return typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.floor(value) : SUMMARIES_AT_ONCE
}

// Draws the chat's status line (Context's ⋯ More menu) again (all chats without one); a host without refresh (a test's) skips it.
const redraw = (host: ExtensionHost | undefined, chatId?: string) => {
  if (typeof host?.refresh === 'function') host.refresh(chatId)
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** The chat's status line in Context's ⋯ More menu: the mode, and how many messages its summaries cover. */
export function statusLineOf(mode: MemoryMode, summarized: number, total: number) {
  if (mode === 'rolling') {
    return {
      text: `Rolling summary · ${summarized ? `${plural(summarized, 'older message')} summarized` : 'nothing summarized yet'}`,
      hint: 'One summary, then the latest in full',
    }
  }
  return {
    text: `Summary tree · ${summarized ? `${summarized} of ${plural(total, 'message')} summarized` : 'nothing summarized yet'}`,
    hint: 'Summary lines agents can zoom into',
  }
}

// Options for tests and the bench; Kothar loads the default export.
export type MemoryExtensionOptions = { debounceMs?: number; retryBaseMs?: number; minChars?: number }

// whenIdle: resolves once the summaries every touched chat needs are written (tests and the bench).
export function createMemoryExtension(options: MemoryExtensionOptions = {}): Extension & { whenIdle(): Promise<void> } {
  // Summaries read once per chat and kept, as the core kept them; a removed chat's go with it.
  const trees = new Map<string, Summaries>()
  let host: ExtensionHost | undefined
  let values: ExtensionValues = {}
  let compactors: { tree: ReturnType<typeof openCompactor>; rolling: ReturnType<typeof openRollingCompactor> } | undefined
  // Whether the extension runs now (between onStart and onStop): its mode's files are in use.
  let running = false

  const remember = (context: ExtensionContext) => {
    host = context.host
    values = context.values
    return context.host
  }
  const messagesOf = (host: ExtensionHost, chatId: string): MemoryMessage[] | undefined => {
    try {
      return host.messages(chatId)
    } catch {
      return undefined
    }
  }
  // Opened once per chat. Summaries that no longer match its messages are dropped from the file as it opens: messages
  // deleted while Memory was off leave summaries that may quote them.
  const treeOf = (host: ExtensionHost, chatId: string) => {
    let summaries = trees.get(chatId)
    if (!summaries) {
      const file = summaryFileOf(host.chatStorage(chatId))
      summaries = openSummaries({
        ...file,
        append(text) {
          file.append(text)
          counted.delete(chatId)
          redraw(host, chatId)
        },
        // drop: summaries went, so the status line counts again.
        write(text) {
          file.write?.(text)
          counted.delete(chatId)
        },
      })
      const messages = messagesOf(host, chatId)
      if (messages) summaries.drop((summary) => isStale(messages, summary))
      trees.set(chatId, summaries)
    }
    return summaries
  }
  // Per chat, the tree status line's count as last worked out: how many messages it had looked at (the last one's time,
  // to tell a log that changed under it), how many of them a one-message summary still matches, and the summaries it
  // counted against. A new message is checked alone, not the whole chat again; new or dropped summaries, or removed
  // messages, start the count over.
  const counted = new Map<string, { tree: Summaries; total: number; lastAt?: string; summarized: number }>()
  const summarizedOf = (chatId: string, messages: readonly MemoryMessage[], tree: Summaries) => {
    let count = counted.get(chatId)
    const same = count && count.tree === tree && count.total <= messages.length && (count.total === 0 || messages[count.total - 1]?.at === count.lastAt)
    if (!count || !same) count = { tree, total: 0, summarized: 0 }
    for (let id = count.total; id < messages.length; id++) if (tree.get(id, 1)?.at === messages[id]!.at) count.summarized++
    count.total = messages.length
    count.lastAt = messages.at(-1)?.at
    counted.set(chatId, count)
    return count.summarized
  }
  // The same for a chat's rolling summary, checked once per chat.
  const rollingChecked = new Set<string>()
  const checkRolling = (host: ExtensionHost, chatId: string, messages: MemoryMessage[]) => {
    if (rollingChecked.has(chatId)) return
    rollingChecked.add(chatId)
    removeStaleRolling(host.chatStorage(chatId), messages)
  }
  // Messages were deleted from a chat: every summary that covers one of them, or a message after them (their ids moved),
  // goes, in both modes' files, and the queues start again so no summary written from the old messages lands after.
  const forgetFrom = (host: ExtensionHost, chatId: string, firstMessage: number) => {
    reopen(host, 'tree')
    reopen(host, 'rolling')
    counted.delete(chatId)
    treeOf(host, chatId).drop(({ id, n }) => id + n > firstMessage)
    const storage = host.chatStorage(chatId)
    try {
      const rolling = JSON.parse(storage.read(ROLLING_FILE) ?? 'null') as Rolling | null
      if (rolling && !(Number.isInteger(rolling.upTo) && rolling.upTo <= firstMessage)) storage.remove(ROLLING_FILE)
    } catch {
      storage.remove(ROLLING_FILE)
    }
    if (compactors) catchUp(host)
    redraw(host, chatId)
  }
  const touch = (chatId: string) => compactors?.[modeOf(values)].touch(chatId)

  const failing = (reason: string) => host?.error(`summaries are failing: ${reason}. Retrying.`)
  const compactorFor = <M extends MemoryMode>(host: ExtensionHost, mode: M): NonNullable<typeof compactors>[M] => {
    const shared = {
      complete: (request: Parameters<ExtensionHost['complete']>[0]) => host.complete(request),
      system: () => (mode === 'tree' ? promptOf(host, 'summarizer-tree', COMPACTOR_INSTRUCTIONS) : promptOf(host, 'summarizer-rolling', FOLD_INSTRUCTIONS)),
      onFailure: failing,
      limit: () => summariesAtOnce(values),
      now: () => host.now().getTime(),
      ...(options.debounceMs !== undefined && { debounceMs: options.debounceMs }),
      ...(options.retryBaseMs !== undefined && { retryBaseMs: options.retryBaseMs }),
      ...(options.minChars !== undefined && { minChars: options.minChars }),
    }
    if (mode === 'tree') {
      return openCompactor({
        ...shared,
        chat(chatId) {
          const messages = messagesOf(host, chatId)
          return messages && { messages, summaries: treeOf(host, chatId) }
        },
      }) as NonNullable<typeof compactors>[M]
    }
    return openRollingCompactor({
      ...shared,
      chat(chatId) {
        // A removed chat (a finished worker) has no messages: nothing to do, and its storage would throw.
        const messages = messagesOf(host, chatId)
        if (!messages) return undefined
        checkRolling(host, chatId, messages)
        const storage = host.chatStorage(chatId)
        const write = (name: string, text: string) => {
          storage.write(name, text)
          redraw(host, chatId)
        }
        return { messages, storage: { read: (name: string) => storage.read(name), write } }
      },
    }) as NonNullable<typeof compactors>[M]
  }
  // A fresh compactor for the mode, so nothing it had queued is written.
  const reopen = (host: ExtensionHost, mode: MemoryMode) => {
    if (!compactors) return
    compactors[mode].close()
    if (mode === 'tree') compactors.tree = compactorFor(host, 'tree')
    else compactors.rolling = compactorFor(host, 'rolling')
  }
  // The backlog: every chat, the most recently active last, so it's summarized first.
  const catchUp = (host: ExtensionHost) => {
    const lastAt = (chatId: string) => host.read(chatId, { last: 1 })[0]?.at ?? ''
    const byActivity = host.chats().map((chat) => ({ id: chat.id, at: lastAt(chat.id) }))
    byActivity.sort((a, b) => a.at.localeCompare(b.at))
    for (const { id } of byActivity) touch(id)
  }
  const start = (context: ExtensionContext) => {
    const host = remember(context)
    running = true
    if (compactors) return
    compactors = { tree: compactorFor(host, 'tree'), rolling: compactorFor(host, 'rolling') }
    catchUp(host)
  }
  // Deletes one mode's files from every chat folder, unless the mode is in use, and forgets what was read of them.
  const deleteMode = (host: ExtensionHost, mode: MemoryMode) => {
    if (running && modeOf(values) === mode) throw new Error("Memory uses these summaries now, so they can't be deleted")
    reopen(host, mode)
    if (mode === 'tree') trees.clear()
    return deleteSummaries(host, mode)
  }

  // The messages zoom and date read: the caller's own, or a worker's parent's as they were at its launch.
  const readable = (caller: ChatSummary, host: ExtensionHost, parent?: unknown) => {
    if (parent !== true) return { messages: host.messages(caller.id), summaries: treeOf(host, caller.id) }
    const detail = host.chat(caller.id)
    if (!caller.worker || caller.parentId === undefined) throw new Error("Only a subagent can read its parent chat's memory")
    const messages = host.messages(caller.parentId).slice(0, detail?.parentMessages ?? 0)
    return { messages, summaries: treeOf(host, caller.parentId) }
  }
  const integer = (value: unknown, name: string) => {
    if (value === undefined) return undefined
    if (!Number.isInteger(value)) throw new Error(`${name} must be a whole number`)
    return value as number
  }
  const PARENT = { type: 'boolean', description: "A worker's parent chat, as it was at launch" }

  return {
    async whenIdle() {
      await compactors?.tree.whenIdle()
      await compactors?.rolling.whenIdle()
    },
    id: 'memory',
    name: MEMORY_NAME,
    summary: 'Chats remember everything, summarised',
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
    settings: [
      {
        key: 'mode',
        label: 'Older messages',
        description:
          'How a chat remembers what no longer fits in full. Summary tree (the default): a line per message and per ' +
          'block, finer toward the present, which agents can zoom into; more detail, many more summary calls. Rolling ' +
          'summary: one summary of everything older than the latest messages, rewritten as they leave; few summary ' +
          'calls.',
        type: 'select',
        options: [
          { value: 'rolling', label: 'Rolling summary' },
          { value: 'tree', label: 'Summary tree (zoomable)' },
          { value: 'rolling', label: 'Rolling summary' },
        ],
        default: 'tree',
      },
      {
        key: 'summariesAtOnce',
        label: 'Summaries at once',
        description: 'How many summary calls run at the same time, each for a different chat or part of a long chat.',
        hint: 'More catches up sooner but uses your limits faster.',
        type: 'number',
        default: SUMMARIES_AT_ONCE,
        min: 1,
        max: 8,
        integer: true,
      },
      {
        key: 'learned',
        label: 'Learned',
        description:
          'Rules and facts the agent notes itself, such as "always run the tests", sent to every session right after its ' +
          'AGENTS.md, so they last after old messages are summarized. This is the default for each chat; switch one ' +
          'chat in its Memory tab. Subagents take the setting of the chat that started them.',
        type: 'boolean',
        default: true,
      },
      {
        key: LEARNED_OPEN_KEY,
        label: 'Show Learned open',
        description: 'Learned starts unfolded in a chat’s Memory tab. Folding or unfolding it in a chat is remembered for that chat.',
        type: 'boolean',
        default: false,
      },
      {
        key: 'learnedNotice',
        label: 'Notice rules in new messages',
        description: 'After each turn, one small model call on your own login reads your new messages and notes the rules it finds in Learned.',
        hint: 'Off by default: it spends usage after every turn. Off, the agent still notes rules itself.',
        type: 'boolean',
        default: false,
      },
      { key: 'noticeRules', label: 'Rules and preferences', under: 'learnedNotice', type: 'boolean', default: true },
      { key: 'noticeCorrections', label: 'Corrections', under: 'learnedNotice', type: 'boolean', default: true },
      { key: 'noticeFacts', label: 'Facts about you and the project', under: 'learnedNotice', type: 'boolean', default: true },
    ],
    tools: [
      {
        name: 'zoom',
        description:
          'Open a line of your memory. zoom(id, n) gives the two lines of n/2 under line id+n; zoom(id, 1) gives ' +
          'message id whole, in pages (offset and limit pick a part).',
        inputSchema: {
          type: 'object',
          properties: {
            id: { type: 'integer' },
            n: { type: 'integer' },
            offset: { type: 'integer' },
            limit: { type: 'integer' },
            parent: PARENT,
          },
          required: ['id'],
        },
        offered: () => true,
        run(input, { caller, host }) {
          const { messages, summaries } = readable(caller, host, input.parent)
          const id = integer(input.id, 'id')!
          return zoom(messages, summaries, id, integer(input.n, 'n'), integer(input.offset, 'offset'), integer(input.limit, 'limit'))
        },
      },
      {
        name: 'date',
        description: 'The date and time of message id in your memory.',
        inputSchema: { type: 'object', properties: { id: { type: 'integer' }, parent: PARENT }, required: ['id'] },
        offered: () => true,
        run(input, { caller, host }) {
          return dateOf(readable(caller, host, input.parent).messages, integer(input.id, 'id')!)
        },
      },
    ],
    memory: {
      view({ chat, messages, tools }, context) {
        const host = remember(context)
        if (modeOf(context.values) === 'rolling') {
          checkRolling(host, chat.id, messages)
          return rollingView(messages, readRolling(host.chatStorage(chat.id), messages), tools)
        }
        return memoryView(messages, treeOf(host, chat.id), { zoom: tools })
      },
      instructions({ chat, tools }, context) {
        remember(context)
        const rolling = modeOf(context.values) === 'rolling'
        const text = (id: (typeof PROMPTS)[number]['id']) => promptOf(context.host, id, defaultOf(id))
        return [
          text(rolling ? 'rolling' : 'tree'),
          ...(tools ? [text(rolling ? 'rolling-zoom' : 'tree-zoom')] : []),
          ...(tools && chat.worker ? [text('parent-zoom')] : []),
        ].join('\n\n')
      },
    },
    statusLine(chat, context) {
      const host = remember(context)
      const messages = messagesOf(host, chat.id) ?? []
      const mode = modeOf(context.values)
      if (mode === 'rolling') return statusLineOf(mode, readRolling(host.chatStorage(chat.id), messages)?.upTo ?? 0, messages.length)
      return statusLineOf(mode, summarizedOf(chat.id, messages, treeOf(host, chat.id)), messages.length)
    },
    panels: view.panels,
    // The card under a reply that saved to Learned: a row opens Learned at its item, Undo takes the save back.
    noteViews: [
      {
        id: SAVED_VIEW,
        render(key, chat, context) {
          const host = remember(context)
          return savedCard(savesOf(host.chatStorage(chat.id), key), linesOf(host, chat.id))
        },
        onAction(action, key, chat, context) {
          const host = remember(context)
          const save = savesOf(host.chatStorage(chat.id), key)[typeof action.value === 'number' ? action.value : -1]
          if (!save) return
          const storage = learnedStorage(host, chat.id)
          const lines = readLines(storage)
          if (action.name === 'open') {
            // Learned unfolds (it starts folded) with the saved line picked, as if the user clicked it there.
            writeState(storage, { ...readState(storage), open: true })
            learnedSection.reveal(chat.id, lineOf(save, lines))
            host.showPanel(chat.id, TAB_ID)
            redraw(host, chat.id)
          } else if (action.name === 'undo') {
            const next = undo(save, lines)
            if (!next) return
            writeLines(storage, next.lines)
            // What the user took back isn't noted again by the background pass.
            if (next.undone) dismiss(storage, next.undone)
            afterChange(host, chat.id)
          }
        },
      },
    ],
    settingsView: {
      render(context) {
        remember(context)
        return storageView(context.host, running ? modeOf(context.values) : undefined)
      },
      onAction(action, context) {
        const host = remember(context)
        if (action.name !== 'delete' || (action.value !== 'tree' && action.value !== 'rolling')) return
        deleteMode(host, action.value)
      },
    },
    onStart: start,
    // A new mode, or Memory on again (onStart), catches up every chat's backlog at once, not at each one's next turn.
    // The old mode's queue is dropped: its summaries aren't used now.
    onSettingsChanged({ key, previous }, context) {
      const host = remember(context)
      if (key !== 'mode') return
      redraw(host)
      if (!compactors) return
      reopen(host, previous === 'tree' ? 'tree' : 'rolling')
      catchUp(host)
    },
    onStop() {
      running = false
      compactors?.tree.close()
      compactors?.rolling.close()
      compactors = undefined
      // Messages deleted while Memory is off don't reach it, so each chat is checked again once it's back on.
      trees.clear()
      rollingChecked.clear()
    },
    onSessionEnded({ chat }, context) {
      postSaves(remember(context), chat.id)
      touch(chat.id)
    },
    onChatRemoved(chat) {
      saves.delete(chat.id)
      compactors?.tree.forget(chat.id)
      compactors?.rolling.forget(chat.id)
      trees.delete(chat.id)
      counted.delete(chat.id)
      rollingChecked.delete(chat.id)
    },
    onMessagesRemoved({ chat, firstMessage }, context) {
      forgetFrom(remember(context), chat.id, firstMessage)
    },
  }
}

export default createMemoryExtension()
