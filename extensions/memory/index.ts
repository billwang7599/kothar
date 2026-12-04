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
import { MEMORY_NAME } from './name.ts'
import { createPinnedSection } from './pinned-panel.ts'
import {
  EXTRACT_INSTRUCTIONS,
  extractInstructions,
  NOTICE_KIND_KEYS,
  PIN_RULE,
  findLine,
  pinnedBlocks,
  pinnedChars,
  PINNED_MAX_CHARS,
  looksSecret,
  normalized,
  openPinnedQueue,
  PIN_DESCRIPTION,
  PIN_TOOL_INSTRUCTIONS,
  agentLines,
  cleanLine,
  isUserPin,
  messageEntries,
  messagePin,
  migratePinned,
  pinnedText,
  readLines,
  remapUserPins,
  toggleUserPin,
  readState,
  writeLines,
  writeState,
  type PinnedLine,
} from './pinned.ts'
import { createMemoryPanels } from './panel.ts'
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

// The Pinned section's panel id (Context tab).
export const PINNED_PANEL_ID = 'pinned'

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
      hint: 'Agents see one summary of the older messages, then the latest ones in full.',
    }
  }
  return {
    text: `Summary tree · ${summarized ? `${summarized} of ${plural(total, 'message')} summarized` : 'nothing summarized yet'}`,
    hint: 'Agents see older messages as summary lines they can zoom back into.',
  }
}

// Options for tests and the bench; Kothar loads the default export.
export type MemoryExtensionOptions = {
  debounceMs?: number
  retryBaseMs?: number
  minChars?: number
  // The Pinned pass's wait after a turn, and its first retry.
  pinnedDebounceMs?: number
  pinnedRetryBaseMs?: number
}

// Chats whose lists from before Pinned (Learned's, the Pins extension's) were moved in, by host (one per Kothar).
const migrated = new WeakMap<ExtensionHost, Set<string>>()
// The message at a log entry as the user's pin, by its memory id (what the model zooms to). Undefined when it's gone.
const pinOfEntry = (host: ExtensionHost, chatId: string, entry: number): PinnedLine | undefined => {
  const message = host.message(chatId, entry)
  if (!message) return undefined
  const id = messageEntries(host.read(chatId)).indexOf(entry)
  return id < 0 ? undefined : messagePin(message.text, id)
}
/** The chat's storage, with its old Learned and Pins lists moved into Pinned the first time it's asked for. */
export const pinnedStorage = (host: ExtensionHost, chatId: string) => {
  const storage = host.chatStorage(chatId)
  let done = migrated.get(host)
  if (!done) migrated.set(host, (done = new Set()))
  if (!done.has(chatId)) {
    migratePinned(storage, (entry) => pinOfEntry(host, chatId, entry))
    done.add(chatId)
  }
  return storage
}

// The chat's own Pinned switch, else its lead's (a worker), else the default in Settings.
// What a chat's sessions get of Pinned: its lead's lines (for a worker) and its own; undefined while Pinned is off.
const pinnedParts = (host: ExtensionHost, values: ExtensionValues, chat: Pick<ChatSummary, 'id' | 'worker' | 'parentId'>) => {
  if (!pinnedOn(host, values, chat)) return undefined
  const parent = chat.worker && chat.parentId !== undefined ? host.chat(chat.parentId) : undefined
  return [
    ...(parent && pinnedOn(host, values, parent) ? [{ lines: linesOf(host, parent.id), parent: true }] : []),
    { lines: linesOf(host, chat.id) },
  ]
}

const pinnedOn = (host: ExtensionHost, values: ExtensionValues, chat: Pick<ChatSummary, 'id' | 'worker' | 'parentId'>): boolean => {
  let own: boolean | undefined
  try {
    own = readState(pinnedStorage(host, chat.id)).on
  } catch {
    return false
  }
  if (typeof own === 'boolean') return own
  if (chat.worker && chat.parentId !== undefined) {
    const parent = host.chat(chat.parentId)
    if (parent) return pinnedOn(host, values, parent)
  }
  return values.learned !== false
}
const linesOf = (host: ExtensionHost, chatId: string): PinnedLine[] => {
  try {
    return readLines(pinnedStorage(host, chatId))
  } catch {
    return []
  }
}

// whenIdle: resolves once the summaries every touched chat needs are written (tests and the bench).
export function createMemoryExtension(options: MemoryExtensionOptions = {}): Extension & { whenIdle(): Promise<void>; whenPinned(): Promise<void> } {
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
          redraw(host, chatId)
        },
      })
      const messages = messagesOf(host, chatId)
      if (messages) summaries.drop((summary) => isStale(messages, summary))
      trees.set(chatId, summaries)
    }
    return summaries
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
  // Messages were deleted (users delete secrets they pasted): the agent's lines from them, or from later messages whose
  // ids moved, go, and the pass reads again from the earliest of those, so rules still in the chat come back. The
  // user's pins follow their messages to their new ids; a pin of a deleted message goes.
  const forgetPinned = (host: ExtensionHost, chatId: string, firstMessage: number, removed: number[]) => {
    const storage = pinnedStorage(host, chatId)
    const lines = readLines(storage)
    const stale = lines.filter((line) => !isUserPin(line) && line.from.some((id) => id >= firstMessage))
    const kept = remapUserPins(
      lines.filter((line) => !stale.includes(line)),
      messageEntries(host.read(chatId)),
      removed,
    )
    if (pinnedText(kept) !== pinnedText(lines)) writeLines(storage, kept)
    const state = readState(storage)
    const from = firstMessage
    if (state.cursor !== undefined && state.cursor > from) writeState(storage, { ...state, cursor: from })
    if (stale.length || (state.cursor ?? 0) > from) touchPinned(chatId)
  }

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
    pinnedQueue = openPinned(host)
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
  const PARENT = { type: 'boolean', description: "A subagent's parent chat, as it was at launch" }

  // Pinned (pinned.ts): the background pass that notes rules from each turn's new messages, and folds a long list.
  let pinnedQueue: ReturnType<typeof openPinnedQueue> | undefined
  const openPinned = (host: ExtensionHost) =>
    openPinnedQueue({
      chat(chatId) {
        const chat = host.chat(chatId)
        const messages = messagesOf(host, chatId)
        if (!chat || !messages) return undefined
        const notices = !chat.worker && noticing(values) && pinnedOn(host, values, chat)
        return { messages, storage: pinnedStorage(host, chatId), notices }
      },
      // The notice pass gets the rule as the user left it and the kinds they ticked, read at each call.
      complete: (request) =>
        host.complete(
          request.system !== EXTRACT_INSTRUCTIONS
            ? request
            : { ...request, system: extractInstructions(promptOf(host, 'learned-notice', PIN_RULE), noticeKinds(values)) },
        ),
      changed: (chatId) => redraw(host, chatId),
      onFailure: (message) => host.error(message),
      ...(options.pinnedDebounceMs !== undefined && { debounceMs: options.pinnedDebounceMs }),
      ...(options.pinnedRetryBaseMs !== undefined && { retryBaseMs: options.pinnedRetryBaseMs }),
    })
  const touchPinned = (chatId: string) => pinnedQueue?.touch(chatId)
  // A pin, an edit: a list past the cap gets folded.
  const afterChange = (host: ExtensionHost, chatId: string) => {
    redraw(host, chatId)
    if (pinnedChars(agentLines(linesOf(host, chatId))) > PINNED_MAX_CHARS) touchPinned(chatId)
  }
  const pinnedSection = createPinnedSection({
    isOn: (context, chat) => pinnedOn(remember(context), context.values, chat),
    setOn(context, chat, on) {
      const storage = pinnedStorage(remember(context), chat.id)
      writeState(storage, { ...readState(storage), on })
      redraw(context.host)
    },
    parentLines(context, chat) {
      const host = remember(context)
      const parent = chat.parentId !== undefined ? host.chat(chat.parentId) : undefined
      return parent && pinnedOn(host, context.values, parent) ? linesOf(host, parent.id) : []
    },
    storage: (context, chat) => pinnedStorage(remember(context), chat.id),
    changed: (chatId) => host && afterChange(host, chatId),
  })

  // The Memory tab and map (panel.ts): what the next session sees of the open chat, read-only.
  const view = createMemoryPanels({
    mode: (context) => modeOf(context.values),
    messages: (context, chatId) => messagesOf(remember(context), chatId) ?? [],
    tree: (context, chatId) => treeOf(remember(context), chatId),
    learned: (chat, context) => pinnedSection.renderLearned(chat, context),
    learnedAction: (action, chat, context) => pinnedSection.onAction(action, chat, context),
    rolling(context, chatId, messages) {
      const host = remember(context)
      checkRolling(host, chatId, messages)
      return readRolling(host.chatStorage(chatId), messages)
    },
  })

  return {
    async whenIdle() {
      await compactors?.tree.whenIdle()
      await compactors?.rolling.whenIdle()
    },
    async whenPinned() {
      await pinnedQueue?.whenIdle()
    },
    id: 'memory',
    name: MEMORY_NAME,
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
          { value: 'tree', label: 'Summary tree (zoomable)' },
          { value: 'rolling', label: 'Rolling summary' },
        ],
        default: 'tree',
      },
      {
        key: 'summariesAtOnce',
        label: 'Summaries at once',
        description: 'How many summary calls run at the same time, each for a different chat or part of a long chat.',
        hint: 'More catches up a long backlog sooner, but uses your usage limit faster. Applies from the next call.',
        type: 'number',
        default: SUMMARIES_AT_ONCE,
        min: 1,
        max: 8,
        integer: true,
      },
      {
        key: 'learned',
        label: 'Pinned',
        description:
          'Messages you pin (Pinned), and rules and facts the agent notes itself (Learned), such as "always run the tests", sent to every session ' +
          'right after its AGENTS.md, so they last after old messages are summarized. This is the default for each ' +
          'chat; switch one chat in its Context tab. Subagents take the setting of the chat that started them.',
        type: 'boolean',
        default: true,
      },
      {
        key: 'learnedNotice',
        label: 'Notice rules in new messages',
        description: 'After each turn, one small model call on your own login reads your new messages and pins the rules it finds.',
        hint:
          'It’s off for new installs because it spends your usage after every turn, even when there’s nothing to pin. ' +
          'Off, the agent still pins rules with its pin tool, and you can pin any message yourself. It runs on the model ' +
          'that writes memory summaries, a small one such as Claude Haiku.',
        type: 'boolean',
        default: false,
      },
      { key: 'noticeRules', label: 'Rules and preferences', under: 'learnedNotice', type: 'boolean', default: true },
      { key: 'noticeCorrections', label: 'Corrections', under: 'learnedNotice', type: 'boolean', default: true },
      { key: 'noticeFacts', label: 'Facts about you and the project', under: 'learnedNotice', type: 'boolean', default: true },
    ],
    tools: [
      {
        name: 'pin',
        description: PIN_DESCRIPTION,
        inputSchema: {
          type: 'object',
          properties: {
            text: { type: 'string', description: 'The rule or fact, as one short sentence' },
            replaces: { type: 'string', description: 'An earlier line this one replaces: its number or its words' },
          },
          required: ['text'],
        },
        offered: (caller) => !!host && pinnedOn(host, values, caller),
        run(input, { caller, host }) {
          const storage = pinnedStorage(host, caller.id)
          if (typeof input.text === 'string' && looksSecret(input.text)) {
            throw new Error("That looks like a secret (a key, token or password), so it wasn't pinned. Never pin secrets.")
          }
          const messages = host.messages(caller.id)
          const source = messages.findLast((m) => m.kind === 'user')?.id
          const line = cleanLine(input.text, source === undefined ? [] : [source], messages.length)
          if (!line) throw new Error('Give the rule or fact to pin as text.')
          const dismissed = readState(storage).dismissed ?? []
          if (dismissed.some((d) => normalized(d) === normalized(line.text))) {
            return 'The user forgot this from Learned before, so it was not noted again.'
          }
          let lines = readLines(storage)
          let replaced = ''
          if (input.replaces !== undefined) {
            const index = findLine(lines, input.replaces)
            if (index >= 0) {
              replaced = lines[index]!.text
              lines = lines.filter((_, i) => i !== index)
            }
          }
          if (lines.some((l) => normalized(l.text) === normalized(line.text))) return `Already kept: ${line.text}`
          lines = [...lines, line]
          writeLines(storage, lines)
          afterChange(host, caller.id)
          return `Learned${replaced ? `, replacing "${replaced}"` : ''}: ${line.text}. Learned has ${agentLines(lines).length}.`
        },
      },
      {
        name: 'unpin',
        description:
          'Forget one of your Learned items once it is out of date or the user revoked it, or unpin a message the user ' +
          'asked you to unpin from Pinned. line: its number in the list or its words.',
        inputSchema: { type: 'object', properties: { line: { type: 'string' } }, required: ['line'] },
        offered: (caller) => !!host && pinnedOn(host, values, caller),
        run(input, { caller, host }) {
          const storage = pinnedStorage(host, caller.id)
          const lines = readLines(storage)
          const index = findLine(lines, input.line)
          if (index < 0) throw new Error(`No Learned item or pinned message matches "${String(input.line)}"`)
          writeLines(storage, lines.filter((_, i) => i !== index))
          afterChange(host, caller.id)
          return `${isUserPin(lines[index]!) ? 'Unpinned' : 'Forgot'}: ${lines[index]!.text}`
        },
      },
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
    // Pinned, then Learned, right after the chat's own AGENTS.md: Pinned counted in the Context tab, Learned in the
    // Memory tab.
    contextInstructions({ chat }, context) {
      const parts = pinnedParts(remember(context), context.values, chat)
      if (!parts) return undefined
      const { pinned, learned } = pinnedBlocks(parts)
      return [
        { title: 'Pinned', text: pinned },
        { title: 'Learned', text: learned, counted: 'own' as const },
      ]
    },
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
          ...(tools && pinnedOn(context.host, context.values, chat) ? [text('learned-pin')] : []),
        ].join('\n\n')
      },
    },
    statusLine(chat, context) {
      const host = remember(context)
      const messages = messagesOf(host, chat.id) ?? []
      const mode = modeOf(context.values)
      if (mode === 'rolling') return statusLineOf(mode, readRolling(host.chatStorage(chat.id), messages)?.upTo ?? 0, messages.length)
      const tree = treeOf(host, chat.id)
      return statusLineOf(mode, messages.filter((message, id) => tree.get(id, 1)?.at === message.at).length, messages.length)
    },
    // Pinned is a section of the Context tab (placement 'context'), right after the chat's AGENTS.md, whose sessions
    // get it there too. Learned is in the Memory tab (panel.ts), with one row in Pinned's section that opens it.
    panels: [
      ...view.panels,
      {
        id: PINNED_PANEL_ID,
        title: 'Pinned',
        placement: 'context',
        render: (chat, context) => pinnedSection.renderPinned(chat, context),
        onAction(action, chat, context) {
          pinnedSection.onAction(action, chat, context)
        },
      },
    ],
    // The user pins a message, theirs or the agent's, into the same list the agent pins to: every session gets it.
    messageActions: [
      {
        id: 'pin',
        label: 'Pin',
        activeLabel: 'Unpin',
        icon: 'pin',
        hint: 'Pin: every session of this chat gets it, in Context → Pinned',
        activeHint: 'Unpin from Context → Pinned',
        shown: (chat, context) => pinnedOn(remember(context), context.values, chat),
        marked(chat, context) {
          const host = remember(context)
          const at = messageEntries(host.read(chat.id))
          return linesOf(host, chat.id).flatMap((line) => (isUserPin(line) && at[line.from[0]!] !== undefined ? [at[line.from[0]!]!] : []))
        },
        run(message, chat, context) {
          const host = remember(context)
          const storage = pinnedStorage(host, chat.id)
          const id = messageEntries(host.read(chat.id)).indexOf(message.entry)
          if (id < 0) throw new Error("This message can't be pinned")
          const lines = readLines(storage)
          const next = toggleUserPin(lines, id, message.text)
          writeLines(storage, next)
          afterChange(host, chat.id)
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
      pinnedQueue?.close()
      pinnedQueue = undefined
      // Messages deleted while Memory is off don't reach it, so each chat is checked again once it's back on.
      trees.clear()
      rollingChecked.clear()
    },
    onSessionEnded({ chat }, context) {
      remember(context)
      touch(chat.id)
    },
    // Each turn's new messages are read for rules once the chat settles (the pass waits PIN_DEBOUNCE_MS).
    onTurnCompleted({ chat }, context) {
      remember(context)
      if (!chat.worker) touchPinned(chat.id)
    },
    onChatRemoved(chat) {
      compactors?.tree.forget(chat.id)
      compactors?.rolling.forget(chat.id)
      trees.delete(chat.id)
      rollingChecked.delete(chat.id)
      view.forget(chat.id)
      pinnedQueue?.forget(chat.id)
      pinnedSection.forget(chat.id)
    },
    onMessagesRemoved(removed, context) {
      const { chat, firstMessage } = removed
      view.forget(chat.id)
      pinnedSection.forget(chat.id)
      forgetPinned(remember(context), chat.id, firstMessage, removed.entries)
      forgetFrom(remember(context), chat.id, firstMessage)
    },
  }
}

export default createMemoryExtension()
