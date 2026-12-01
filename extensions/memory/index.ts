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
import { createLearnedSection } from './learned-panel.ts'
import {
  EXTRACT_INSTRUCTIONS,
  findLine,
  learnedBlock,
  learnedChars,
  LEARNED_MAX_CHARS,
  looksSecret,
  normalized,
  openLearnedQueue,
  PIN_DESCRIPTION,
  PIN_TOOL_INSTRUCTIONS,
  cleanLine,
  readLines,
  readState,
  writeLines,
  writeState,
  type LearnedLine,
} from './learned.ts'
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
  { id: 'parent-zoom', label: 'Reading the lead’s memory (workers)', text: PARENT_ZOOM_INSTRUCTIONS, where: 'instructions' },
  { id: 'learned-pin', label: 'When to pin to Learned', text: PIN_TOOL_INSTRUCTIONS, where: 'instructions' },
  {
    id: 'learned-notice',
    label: 'The instructions for noticing rules (Learned)',
    text: EXTRACT_INSTRUCTIONS,
    where: 'background',
    description: 'Sent to the model that reads each turn’s new messages for rules and facts to add to Learned.',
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

// Summary tree is the default; a saved 'rolling' keeps the rolling summary.
const modeOf = (values: ExtensionValues): MemoryMode => (values.mode === 'rolling' ? 'rolling' : 'tree')

// Draws the chat's General tab line again (all chats without one); a host without refresh (a test's) skips it.
const redraw = (host: ExtensionHost | undefined, chatId?: string) => {
  if (typeof host?.refresh === 'function') host.refresh(chatId)
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** The chat's line in its General tab: the mode, and how many messages its summaries cover. */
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
  // The Learned pass's wait after a turn, and its first retry.
  learnedDebounceMs?: number
  learnedRetryBaseMs?: number
}

// The chat's own Learned switch, else its lead's (a worker), else the default in Settings.
const learnedOn = (host: ExtensionHost, values: ExtensionValues, chat: Pick<ChatSummary, 'id' | 'worker' | 'parentId'>): boolean => {
  let own: boolean | undefined
  try {
    own = readState(host.chatStorage(chat.id)).on
  } catch {
    return false
  }
  if (typeof own === 'boolean') return own
  if (chat.worker && chat.parentId !== undefined) {
    const parent = host.chat(chat.parentId)
    if (parent) return learnedOn(host, values, parent)
  }
  return values.learned !== false
}
const linesOf = (host: ExtensionHost, chatId: string): LearnedLine[] => {
  try {
    return readLines(host.chatStorage(chatId))
  } catch {
    return []
  }
}

// whenIdle: resolves once the summaries every touched chat needs are written (tests and the bench).
export function createMemoryExtension(options: MemoryExtensionOptions = {}): Extension & { whenIdle(): Promise<void>; whenLearned(): Promise<void> } {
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
  // Messages were deleted (users delete secrets they pasted): Learned lines from them, or from later messages whose ids
  // moved, go, and the pass reads again from the earliest of those, so rules still in the chat come back.
  const forgetLearned = (host: ExtensionHost, chatId: string, firstMessage: number) => {
    const storage = host.chatStorage(chatId)
    const lines = readLines(storage)
    const stale = lines.filter((line) => line.from.some((id) => id >= firstMessage))
    if (stale.length) writeLines(storage, lines.filter((line) => !stale.includes(line)))
    const state = readState(storage)
    const from = firstMessage
    if (state.cursor !== undefined && state.cursor > from) writeState(storage, { ...state, cursor: from })
    if (stale.length || (state.cursor ?? 0) > from) touchLearned(chatId)
  }

  const failing = (reason: string) => host?.error(`summaries are failing: ${reason}. Retrying.`)
  const compactorFor = <M extends MemoryMode>(host: ExtensionHost, mode: M): NonNullable<typeof compactors>[M] => {
    const shared = {
      complete: (request: Parameters<ExtensionHost['complete']>[0]) => host.complete(request),
      system: () => (mode === 'tree' ? promptOf(host, 'summarizer-tree', COMPACTOR_INSTRUCTIONS) : promptOf(host, 'summarizer-rolling', FOLD_INSTRUCTIONS)),
      onFailure: failing,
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
    learnedQueue = openLearned(host)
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
    if (!caller.worker || caller.parentId === undefined) throw new Error("Only a worker can read its parent chat's memory")
    const messages = host.messages(caller.parentId).slice(0, detail?.parentMessages ?? 0)
    return { messages, summaries: treeOf(host, caller.parentId) }
  }
  const integer = (value: unknown, name: string) => {
    if (value === undefined) return undefined
    if (!Number.isInteger(value)) throw new Error(`${name} must be a whole number`)
    return value as number
  }
  const PARENT = { type: 'boolean', description: "A worker's parent chat, as it was at launch" }

  // Learned (learned.ts): the background pass that notes rules from each turn's new messages, and folds a long list.
  let learnedQueue: ReturnType<typeof openLearnedQueue> | undefined
  const openLearned = (host: ExtensionHost) =>
    openLearnedQueue({
      chat(chatId) {
        const chat = host.chat(chatId)
        const messages = messagesOf(host, chatId)
        if (!chat || !messages) return undefined
        const notices = !chat.worker && values.learnedNotice !== false && learnedOn(host, values, chat)
        return { messages, storage: host.chatStorage(chatId), notices }
      },
      complete: (request) => host.complete({ ...request, ...(request.system !== EXTRACT_INSTRUCTIONS ? {} : { system: promptOf(host, 'learned-notice', EXTRACT_INSTRUCTIONS) }) }),
      changed: (chatId) => redraw(host, chatId),
      onFailure: (reason) => host.error(`Learned couldn't check new messages: ${reason}`),
      ...(options.learnedDebounceMs !== undefined && { debounceMs: options.learnedDebounceMs }),
      ...(options.learnedRetryBaseMs !== undefined && { retryBaseMs: options.learnedRetryBaseMs }),
    })
  const touchLearned = (chatId: string) => learnedQueue?.touch(chatId)
  // A pin, an edit: a list past the cap gets folded.
  const afterChange = (host: ExtensionHost, chatId: string) => {
    redraw(host, chatId)
    if (learnedChars(linesOf(host, chatId)) > LEARNED_MAX_CHARS) touchLearned(chatId)
  }
  const learnedSection = createLearnedSection({
    isOn: (context, chat) => learnedOn(remember(context), context.values, chat),
    setOn(context, chat, on) {
      const storage = remember(context).chatStorage(chat.id)
      writeState(storage, { ...readState(storage), on })
      redraw(context.host)
    },
    parentLines(context, chat) {
      const host = remember(context)
      const parent = chat.parentId !== undefined ? host.chat(chat.parentId) : undefined
      return parent && learnedOn(host, context.values, parent) ? linesOf(host, parent.id) : []
    },
    changed: (chatId) => host && afterChange(host, chatId),
  })

  // The Memory tab and map (panel.ts): what the next session sees of the open chat, read-only.
  const view = createMemoryPanels({
    extra: learnedSection,
    mode: (context) => modeOf(context.values),
    messages: (context, chatId) => messagesOf(remember(context), chatId) ?? [],
    tree: (context, chatId) => treeOf(remember(context), chatId),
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
    async whenLearned() {
      await learnedQueue?.whenIdle()
    },
    id: 'memory',
    name: MEMORY_NAME,
    description:
      'Every chat remembers its whole conversation: older messages as short summaries an agent can zoom back into. ' +
      'Off, a fresh session sees only the latest messages that fit.',
    enabledByDefault: true,
    prompts: [...PROMPTS],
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
        key: 'learned',
        label: 'Learned',
        description:
          'Rules and facts noted from a chat, such as "always run the tests", sent to every session right after its ' +
          'AGENTS.md, so they last after old messages are summarized. This is the default for each chat; switch one ' +
          'chat in its Memory tab. Workers take their lead’s.',
        type: 'boolean',
        default: true,
      },
      {
        key: 'learnedNotice',
        label: 'Notice rules in new messages',
        description:
          'After each turn, the summary model reads your new messages and adds standing rules, preferences and lasting ' +
          'facts to Learned. Off, only the agent’s pin tool adds lines.',
        type: 'boolean',
        default: true,
      },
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
        offered: (caller) => !!host && learnedOn(host, values, caller),
        run(input, { caller, host }) {
          const storage = host.chatStorage(caller.id)
          if (typeof input.text === 'string' && looksSecret(input.text)) {
            throw new Error("That looks like a secret (a key, token or password), so it wasn't pinned. Never pin secrets.")
          }
          const messages = host.messages(caller.id)
          const source = messages.findLast((m) => m.kind === 'user')?.id
          const line = cleanLine(input.text, source === undefined ? [] : [source], messages.length)
          if (!line) throw new Error('Give the rule or fact to pin as text.')
          const dismissed = readState(storage).dismissed ?? []
          if (dismissed.some((d) => normalized(d) === normalized(line.text))) {
            return 'The user deleted this line from Learned before, so it was not pinned again.'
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
          if (lines.some((l) => normalized(l.text) === normalized(line.text))) return `Already in Learned: ${line.text}`
          lines = [...lines, line]
          writeLines(storage, lines)
          afterChange(host, caller.id)
          return `Pinned${replaced ? `, replacing "${replaced}"` : ''}: ${line.text}. Learned has ${lines.length} ${lines.length === 1 ? 'line' : 'lines'}.`
        },
      },
      {
        name: 'unpin',
        description: 'Remove a line from your Learned list, such as a rule the user revoked. line: its number or its words.',
        inputSchema: { type: 'object', properties: { line: { type: 'string' } }, required: ['line'] },
        offered: (caller) => !!host && learnedOn(host, values, caller),
        run(input, { caller, host }) {
          const storage = host.chatStorage(caller.id)
          const lines = readLines(storage)
          const index = findLine(lines, input.line)
          if (index < 0) throw new Error(`No line in Learned matches "${String(input.line)}"`)
          writeLines(storage, lines.filter((_, i) => i !== index))
          afterChange(host, caller.id)
          return `Unpinned: ${lines[index]!.text}`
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
    memory: {
      learned({ chat }, context) {
        const host = remember(context)
        if (!learnedOn(host, context.values, chat)) return undefined
        const parent = chat.worker && chat.parentId !== undefined ? host.chat(chat.parentId) : undefined
        return learnedBlock([
          ...(parent && learnedOn(host, context.values, parent) ? [{ lines: linesOf(host, parent.id), parent: true }] : []),
          { lines: linesOf(host, chat.id) },
        ])
      },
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
          ...(tools && learnedOn(context.host, context.values, chat) ? [text('learned-pin')] : []),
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
    panels: view.panels,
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
      learnedQueue?.close()
      learnedQueue = undefined
      // Messages deleted while Memory is off don't reach it, so each chat is checked again once it's back on.
      trees.clear()
      rollingChecked.clear()
    },
    onSessionEnded({ chat }, context) {
      remember(context)
      touch(chat.id)
    },
    // Each turn's new messages are read for rules once the chat settles (the pass waits LEARN_DEBOUNCE_MS).
    onTurnCompleted({ chat }, context) {
      remember(context)
      if (!chat.worker) touchLearned(chat.id)
    },
    onChatRemoved(chat) {
      compactors?.tree.forget(chat.id)
      compactors?.rolling.forget(chat.id)
      trees.delete(chat.id)
      rollingChecked.delete(chat.id)
      view.forget(chat.id)
      learnedQueue?.forget(chat.id)
      learnedSection.forget(chat.id)
    },
    onMessagesRemoved({ chat, firstMessage }, context) {
      view.forget(chat.id)
      learnedSection.forget(chat.id)
      forgetLearned(remember(context), chat.id, firstMessage)
      forgetFrom(remember(context), chat.id, firstMessage)
    },
  }
}

export default createMemoryExtension()
