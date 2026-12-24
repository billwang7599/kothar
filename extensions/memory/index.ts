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
import { createLearnedSection, LEARNED_OPEN_KEY } from './learned-panel.ts'
import { coveredSaves, lineOf, mergedSaves, reviseCovered, reviseSaves, SAVED_VIEW, savedCard, savesOf, savesText, storeSaves, undo, type Save } from './saved-card.ts'
import {
  EXTRACT_INSTRUCTIONS,
  extractInstructions,
  NOTICE_KIND_KEYS,
  PIN_RULE,
  findLine,
  cleanTopic,
  discardTidy,
  keepTidy,
  matchTopic,
  queueMerge,
  readTidy,
  runTidy,
  writeTidy,
  looksSecret,
  normalized,
  openLearnedQueue,
  PIN_DESCRIPTION,
  PIN_TOOL_INSTRUCTIONS,
  agentLines,
  cleanLine,
  dismiss,
  learnedBlock,
  globalText,
  saidIn,
  migrateLearned,
  migrateSpaceInstructions,
  readLines,
  readState,
  writeLines,
  writeState,
  type LearnedLine,
} from './learned.ts'
import { createMemoryPanels, FULL_HINT, FULL_STEPS, FULL_WARNINGS_TYPICAL, TAB_ID } from './panel.ts'
import { learnedUpgrade } from './upgrade.ts'
import { search, SEARCH_INSTRUCTIONS, SEARCH_MAX_LIMIT } from './search.ts'
import { deleteSummaries, storageView } from './storage.ts'
import { plural } from './words.ts'
import {
  COMPACTOR_INSTRUCTIONS,
  conversationIn,
  dateOf,
  isConversation,
  isStale,
  MEMORY_INSTRUCTIONS,
  FROZEN_FILE,
  type Frozen,
  fullCount,
  FULL_MESSAGES,
  FULL_MESSAGES_MAX,
  FULL_MESSAGES_MIN,
  nextFull,
  splitView,
  openCompactor,
  openSummaries,
  summaryFileOf,
  zoom,
  ZOOM_INSTRUCTIONS,
  ZOOM_PAGE_CHARS,
  type Summaries,
} from './tree.ts'

export type MemoryMode = 'tree' | 'rolling'

export const PARENT_ZOOM_INSTRUCTIONS = "zoom and date read your parent chat's memory, as it was when it started you, with parent: true."

// One of this extension's prompts as the user left it in Settings (host.prompt), else its default, as with a host
// that has no prompts (a test's).
const promptOf = (host: { prompt?: (id: string) => string } | undefined, id: string, fallback: string) =>
  typeof host?.prompt === 'function' ? host.prompt(id) : fallback

// Its prompts (Settings → Memory → Prompts).
export const PROMPTS = [
  { id: 'rolling', label: 'How to read the memory (Rolling summary)', text: ROLLING_INSTRUCTIONS, where: 'instructions' },
  { id: 'rolling-zoom', label: 'How to zoom (Rolling summary)', text: ROLLING_ZOOM_INSTRUCTIONS, where: 'instructions' },
  { id: 'tree', label: 'How to read the memory (Summary tree)', text: MEMORY_INSTRUCTIONS, where: 'instructions' },
  { id: 'tree-zoom', label: 'How to zoom (Summary tree)', text: ZOOM_INSTRUCTIONS, where: 'instructions' },
  { id: 'search', label: 'How to search', text: SEARCH_INSTRUCTIONS, where: 'instructions' },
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

// The core's words when no engine that's on can make the one-shot calls summaries need (core.ts completeFor).
const NO_SUMMARY_ENGINE = /no engine that(?: is|'s) on can write summaries/i
// Keep "no engine that's on" in it: the core reads it as an error only the user can fix, shows it outside Debug mode
// and links the toast to the Summaries model (debug-notice.ts).
export const NO_SUMMARY_ENGINE_TEXT =
  "summaries can't be written, since no engine that's on can do it. Pick a model for summaries in Settings → Engines → Models."

// A line said back as a sentence: a full stop only when it doesn't already end in one (. ! ? …).
const endSentence = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`)

/**
 * What the user reads when summaries stop, after the core's "Memory: ", with no second colon and nothing that
 * contradicts it: what to do when only they can fix it, else that they'll retry, and why.
 */
export function pausedText(reason: string) {
  if (NO_SUMMARY_ENGINE.test(reason)) return NO_SUMMARY_ENGINE_TEXT
  const why = reason.trim().replace(/[.:\s]+$/, '').replace(/^\w/, (c) => c.toUpperCase())
  return `summaries paused and will retry. ${why ? `${why}.` : ''}`.trim()
}

/** The chat's status line in Context's ⋯ More menu: the mode, and how many messages its summaries cover. */
export function statusLineOf(mode: MemoryMode, summarized: number, total: number) {
  if (mode === 'rolling') {
    return {
      text: `Rolling summary · ${summarized ? `${plural(summarized, 'older message')} summarized` : 'nothing summarized yet'}`,
      hint: 'One summary, then the latest in full',
    }
  }
  return {
    text: `Summary tree · ${summarized ? `${summarized.toLocaleString('en-US')} of ${plural(total, 'message')} summarized` : 'nothing summarized yet'}`,
    hint: 'Summary lines agents can zoom into',
  }
}

// Options for tests and kothar-bench; Kothar loads the default export.
export type MemoryExtensionOptions = {
  debounceMs?: number
  retryBaseMs?: number
  minChars?: number
  // The Learned pass's wait after a turn, and its first retry.
  learnedDebounceMs?: number
  learnedRetryBaseMs?: number
  // How long a rule the agent learned waits for its check against its topic.
  learnedMergeDebounceMs?: number
}

// Chats whose Learned from before learned-items.md was moved in, by host (one per Kothar).
const migrated = new WeakMap<ExtensionHost, Set<string>>()
/**
 * The chat's storage, with its old Learned moved into learned-items.md, and its old AGENTS.md into Learned, the first
 * time it's asked for.
 */
export const learnedStorage = (host: ExtensionHost, chatId: string) => {
  const storage = host.chatStorage(chatId)
  let done = migrated.get(host)
  if (!done) migrated.set(host, (done = new Set()))
  if (!done.has(chatId)) {
    migrateLearned(storage)
    // A space's own instructions from before spaces lost them (its AGENTS.md) become its Learned, once.
    migrateSpaceInstructions(storage)
    done.add(chatId)
  }
  return storage
}

// What a chat's sessions get of Learned: its lead's lines (for a worker) and its own; undefined while Learned is off.
const learnedParts = (host: ExtensionHost, values: ExtensionValues, chat: Pick<ChatSummary, 'id' | 'worker' | 'parentId'>) => {
  if (!learnedOn(host, values, chat)) return undefined
  const parent = chat.worker && chat.parentId !== undefined ? host.chat(chat.parentId) : undefined
  return [
    ...(parent && learnedOn(host, values, parent) ? [{ lines: linesOf(host, parent.id), parent: true }] : []),
    { lines: linesOf(host, chat.id) },
  ]
}

// The chat's own Learned switch, else its lead's (a worker), else the default in Settings.
const learnedOn = (host: ExtensionHost, values: ExtensionValues, chat: Pick<ChatSummary, 'id' | 'worker' | 'parentId'>): boolean => {
  let own: boolean | undefined
  try {
    own = readState(learnedStorage(host, chat.id)).on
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
    return readLines(learnedStorage(host, chatId))
  } catch {
    return []
  }
}

// Messages in full: how many of the latest messages every session gets word for word. A chat's own number (its
// Memory tab) is kept in FULL_FILE in its folder; without one, a worker takes its lead's, and any other chat the
// default in Settings.
export const FULL_FILE = 'full.json'
export const FULL_SETTING = 'fullMessages'
const ownFull = (host: ExtensionHost, chatId: string) => {
  try {
    return fullCount((JSON.parse(host.chatStorage(chatId).read(FULL_FILE) ?? 'null') as { full?: unknown } | null)?.full)
  } catch {
    return undefined
  }
}
export const defaultFull = (values: ExtensionValues) => fullCount(values[FULL_SETTING]) ?? FULL_MESSAGES
// The chat's number and where it comes from: its own, its lead's (a worker that has none), or the default.
export const fullOf = (
  host: ExtensionHost,
  values: ExtensionValues,
  chat: Pick<ChatSummary, 'id' | 'worker' | 'parentId'>,
): { value: number; from: 'own' | 'lead' | 'default' } => {
  const own = ownFull(host, chat.id)
  if (own !== undefined) return { value: own, from: 'own' }
  const parent = chat.worker && chat.parentId !== undefined ? host.chat(chat.parentId) : undefined
  if (parent) return { value: fullOf(host, values, parent).value, from: 'lead' }
  return { value: defaultFull(values), from: 'default' }
}
// Saves the chat's own number, or (undefined) drops it so the chat follows the default again.
const setOwnFull = (host: ExtensionHost, chatId: string, value: number | undefined) => {
  const storage = host.chatStorage(chatId)
  const full = fullCount(value)
  if (full === undefined) storage.remove(FULL_FILE)
  else storage.write(FULL_FILE, JSON.stringify({ full }) + '\n')
}

// whenIdle: resolves once the summaries every touched chat needs are written (tests and kothar-bench).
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
    for (let id = count.total; id < messages.length; id++) if (isConversation(messages[id]!.kind) && tree.get(id, 1)?.at === messages[id]!.at) count.summarized++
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
    // The split view's stable part holds the deleted messages' text (or lines on them) once it reaches them.
    try {
      const frozen = JSON.parse(storage.read(FROZEN_FILE) ?? 'null') as Frozen | null
      if (frozen && !(Number.isInteger(frozen.upTo) && frozen.upTo <= firstMessage)) storage.remove(FROZEN_FILE)
    } catch {
      storage.remove(FROZEN_FILE)
    }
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
  // ids moved, go, and the pass reads again from the earliest of those, so rules still in the chat come back.
  const forgetLearned = (host: ExtensionHost, chatId: string, firstMessage: number) => {
    const storage = learnedStorage(host, chatId)
    const lines = readLines(storage)
    const kept = lines.filter((line) => !line.from.some((id) => id >= firstMessage))
    if (kept.length !== lines.length) writeLines(storage, kept)
    const state = readState(storage)
    if (state.cursor !== undefined && state.cursor > firstMessage) writeState(storage, { ...state, cursor: firstMessage })
    if (kept.length !== lines.length || (state.cursor ?? 0) > firstMessage) touchLearned(chatId)
  }

  // Only real trouble reaches here (a usage limit, a sign-in, a reply that won't parse, one message that keeps running
  // out of time): a call the computer slept through, or a batch too big for its time, is retried quietly. The queue
  // retries every one of these, so it's shown only in Debug mode, unless the user must act (a sign-in, a usage limit).
  const failing = (reason: string) => host?.error(pausedText(reason), { retrying: true })
  const compactorFor = <M extends MemoryMode>(host: ExtensionHost, mode: M): NonNullable<typeof compactors>[M] => {
    const shared = {
      complete: (request: Parameters<ExtensionHost['complete']>[0]) => host.complete(request),
      system: () => (mode === 'tree' ? promptOf(host, 'summarizer-tree', COMPACTOR_INSTRUCTIONS) : promptOf(host, 'summarizer-rolling', FOLD_INSTRUCTIONS)),
      onFailure: failing,
      // Offline, summaries pause with no warning and carry on once Kothar is back online.
      ...(typeof host.whenOnline === 'function' && { whenOnline: () => host.whenOnline() }),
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
    learnedQueue = openLearned(host)
    catchUp(host)
    // Rules learned just before Kothar closed still get their check.
    for (const chat of host.chats()) {
      try {
        if (readState(host.chatStorage(chat.id)).merging?.length) learnedQueue.merge(chat.id)
      } catch {
        // A chat whose files can't be read has nothing waiting.
      }
    }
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

  // Learned (learned.ts): the background pass that notes rules from each turn's new messages, and the check each learned rule gets against its topic.
  let learnedQueue: ReturnType<typeof openLearnedQueue> | undefined
  const openLearned = (host: ExtensionHost) =>
    openLearnedQueue({
      chat(chatId) {
        const chat = host.chat(chatId)
        const messages = messagesOf(host, chatId)
        if (!chat || !messages) return undefined
        const notices = !chat.worker && noticing(values) && learnedOn(host, values, chat)
        return { messages, storage: learnedStorage(host, chatId), notices }
      },
      // The notice pass gets the rule as the user left it and the kinds they ticked, read at each call.
      complete: (request) =>
        host.complete(
          request.system !== EXTRACT_INSTRUCTIONS
            ? request
            : { ...request, system: extractInstructions(promptOf(host, 'learned-notice', PIN_RULE), noticeKinds(values)) },
        ),
      changed: (chatId) => redraw(host, chatId),
      // Retries and the pass skipping a batch show only in Debug mode: both sort themselves out.
      onFailure: (message, retrying) => host.error(message, retrying ? { retrying: true } : undefined),
      ...(typeof host.whenOnline === 'function' && { whenOnline: () => host.whenOnline() }),
      // The card under the reply says the rule took the old one's place, so its Undo puts the old one back.
      merged(chatId, line, old) {
        const pending = saves.get(chatId)
        const next = pending && mergedSaves(pending, line, old)
        if (next) saves.set(chatId, next)
        else if (host.chat(chatId)) reviseSaves(host.chatStorage(chatId), line, old)
      },
      // Learned keeps nothing the user's own instructions say: the learn check reads them as they are now.
      global: () => globalOf(host),
      // The check found the user's instructions already say it: the card says so, and its Undo keeps it anyway.
      covered(chatId, line) {
        const pending = saves.get(chatId)
        const next = pending && coveredSaves(pending, line)
        if (next) saves.set(chatId, next)
        else if (host.chat(chatId)) reviseCovered(host.chatStorage(chatId), line)
      },
      ...(options.learnedDebounceMs !== undefined && { debounceMs: options.learnedDebounceMs }),
      ...(options.learnedMergeDebounceMs !== undefined && { mergeDebounceMs: options.learnedMergeDebounceMs }),
      ...(options.learnedRetryBaseMs !== undefined && { retryBaseMs: options.learnedRetryBaseMs }),
    })
  const touchLearned = (chatId: string) => learnedQueue?.touch(chatId)
  // The user's global instructions (Settings → About you) as Learned's checks get them; '' for none, or a host without them.
  const globalOf = (host: ExtensionHost) => globalText(typeof host.globalInstructions === 'function' ? host.globalInstructions() : '')
  // A learn, an edit, an undo: the Memory tab draws it. Nothing is shortened to fit; past the soft limit the tab offers
  // Tidy.
  const afterChange = (host: ExtensionHost, chatId: string) => redraw(host, chatId)
  // Tidy, per chat while its calls run: how far it got. The preview itself is in the chat's TIDY_FILE.
  const tidying = new Map<string, { done: number; total: number }>()
  const tidy = async (host: ExtensionHost, chatId: string) => {
    if (tidying.has(chatId)) return
    const storage = learnedStorage(host, chatId)
    const before = agentLines(readLines(storage))
    tidying.set(chatId, { done: 0, total: 1 })
    redraw(host, chatId)
    try {
      const result = await runTidy(before, {
        complete: (request) => host.complete(request),
        chatId,
        global: globalOf(host),
        progress(done, total) {
          tidying.set(chatId, { done, total })
          redraw(host, chatId)
        },
      })
      if (host.chat(chatId)) writeTidy(storage, before, result.lines, result.failed, host.now().toISOString(), result.removed)
    } finally {
      tidying.delete(chatId)
      if (host.chat(chatId)) redraw(host, chatId)
    }
  }
  const learnedSection = createLearnedSection({
    isOn: (context, chat) => learnedOn(remember(context), context.values, chat),
    setOn(context, chat, on) {
      const storage = learnedStorage(remember(context), chat.id)
      writeState(storage, { ...readState(storage), on })
      redraw(context.host)
    },
    parentLines(context, chat) {
      const host = remember(context)
      const parent = chat.parentId !== undefined ? host.chat(chat.parentId) : undefined
      return parent && learnedOn(host, context.values, parent) ? linesOf(host, parent.id) : []
    },
    storage: (context, chat) => learnedStorage(remember(context), chat.id),
    changed: (chatId) => host && afterChange(host, chatId),
    tidying: (chatId) => tidying.get(chatId),
    tidy(context, chat) {
      void tidy(remember(context), chat.id)
    },
    keepTidy: (context, chat) => keepTidy(learnedStorage(remember(context), chat.id)) !== undefined,
    discardTidy: (context, chat) => discardTidy(learnedStorage(remember(context), chat.id)),
    preview: (context, chat) => readTidy(learnedStorage(remember(context), chat.id)),
    global: (context) => globalOf(remember(context)),
  })

  // What the agent saved to Learned in the turn running now, per chat: once the turn ends, its rules join the changes
  // line under the reply, one row drawn live by the saved view (saved-card.ts) with each save's Undo. A host without
  // the changes line gets the card as a note instead.
  const saves = new Map<string, Save[]>()
  const saved = (chatId: string, save: Save) => saves.set(chatId, [...(saves.get(chatId) ?? []), save])
  const postSaves = (host: ExtensionHost, chatId: string) => {
    const list = saves.get(chatId)
    saves.delete(chatId)
    if (!list?.length || !host.chat(chatId)) return
    const key = storeSaves(host.chatStorage(chatId), host.now().toISOString(), list)
    const view = { id: SAVED_VIEW, key }
    if (!host.changed) return host.note(chatId, savesText(list), { view })
    host.changed(chatId, { kind: 'rule', label: savesText(list).replaceAll('\n', ' · '), count: list.length, view })
  }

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
    tree: (context, chatId) => treeOf(remember(context), chatId),
    learned: (chat, context) => learnedSection.renderLearned(chat, context),
    learnedAction: (action, chat, context) => learnedSection.onAction(action, chat, context),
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
        // Few people change it, so it waits under Advanced.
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
        label: 'Learned',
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
        type: 'boolean',
        default: false,
      },
      {
        key: 'learnedNotice',
        label: 'Notice rules in new messages',
        description: 'After each turn, a small model reads your new messages for rules to keep. It runs one call on your own login and notes what it finds in Learned.',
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
        name: 'learn',
        description: PIN_DESCRIPTION,
        inputSchema: {
          type: 'object',
          properties: {
            text: { type: 'string', description: 'The rule or fact, as one short sentence' },
            replaces: { type: 'string', description: 'An earlier line this one replaces: its number or its words' },
            topic: { type: 'string', description: 'The Learned heading it belongs under, or a new short one when none fits' },
          },
          required: ['text'],
        },
        offered: (caller) => !!host && learnedOn(host, values, caller),
        run(input, { caller, host }) {
          const storage = learnedStorage(host, caller.id)
          if (typeof input.text === 'string' && looksSecret(input.text)) {
            throw new Error("That looks like a secret (a key, token or password), so it wasn't noted. Never note secrets.")
          }
          const messages = host.messages(caller.id)
          const source = messages.findLast((m) => m.kind === 'user')?.id
          const line = cleanLine(input.text, source === undefined ? [] : [source], messages.length)
          if (!line) throw new Error('Give the rule or fact to note as text.')
          const dismissed = readState(storage).dismissed ?? []
          if (dismissed.some((d) => normalized(d) === normalized(line.text))) {
            return 'The user forgot this from Learned before, so it was not noted again.'
          }
          let lines = readLines(storage)
          let replaced: LearnedLine | undefined
          if (input.replaces !== undefined) {
            const index = findLine(lines, input.replaces)
            if (index >= 0) {
              replaced = lines[index]!
              lines = lines.filter((_, i) => i !== index)
            }
          }
          if (lines.some((l) => normalized(l.text) === normalized(line.text))) return `Already kept: ${line.text}`
          // The user's own instructions say it word for word: nothing to keep (a looser match is the check's, below).
          // The line it replaces still goes.
          if (saidIn(globalOf(host), line.text)) {
            saved(caller.id, { kind: 'covered', line })
            if (replaced) {
              writeLines(storage, lines)
              saved(caller.id, { kind: 'forget', old: replaced })
              afterChange(host, caller.id)
            }
            return `Not noted: the user's instructions already say it${replaced ? `; forgot "${replaced.text}"` : ''}. ${line.text}`
          }
          // Its topic as the list spells it; with none (or a new one), the check below picks or confirms it.
          const topic = matchTopic(lines, cleanTopic(input.topic))
          const kept: LearnedLine = { ...line, ...(topic && { topic }), ...(!topic && replaced?.topic && { topic: replaced.topic }) }
          lines = [...lines, kept]
          writeLines(storage, lines)
          saved(caller.id, replaced ? { kind: 'replace', line: kept, old: replaced } : { kind: 'add', line: kept })
          // Checked against its topic's rules in the background: one that repeats or changes it gives way to it.
          queueMerge(storage, kept.text)
          learnedQueue?.merge(caller.id)
          afterChange(host, caller.id)
          return `Learned${replaced ? `, replacing "${replaced.text}"` : ''}: ${endSentence(kept.text)} Learned has ${agentLines(lines).length}.`
        },
      },
      {
        name: 'forget_learned',
        description: 'Forget one of your Learned items once it is out of date or the user revoked it. line: its number in the list or its words.',
        inputSchema: { type: 'object', properties: { line: { type: 'string' } }, required: ['line'] },
        offered: (caller) => !!host && learnedOn(host, values, caller),
        run(input, { caller, host }) {
          const storage = learnedStorage(host, caller.id)
          const lines = readLines(storage)
          const index = findLine(lines, input.line)
          if (index < 0) throw new Error(`No Learned item matches "${String(input.line)}"`)
          writeLines(
            storage,
            lines.filter((_, i) => i !== index),
          )
          saved(caller.id, { kind: 'forget', old: lines[index]! })
          afterChange(host, caller.id)
          return `Forgot: ${lines[index]!.text}`
        },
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
          const { messages, summaries } = readable(caller, host, input.parent)
          const id = integer(input.id, 'id')!
          if (input.tools !== undefined && typeof input.tools !== 'boolean') throw new Error('tools must be true or false')
          return zoom(messages, summaries, id, integer(input.n, 'n'), integer(input.offset, 'offset'), integer(input.limit, 'limit'), input.tools === true)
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
          const { messages, summaries } = readable(caller, host, input.parent)
          // The rolling summary has no lines to search; its summaries.jsonl (if any) is left over from the tree.
          const lines = modeOf(values) === 'tree' ? summaries : undefined
          const options = { limit: integer(input.limit, 'limit'), from: integer(input.from, 'from'), to: integer(input.to, 'to') }
          return search(messages, lines, input.query, options)
        },
      },
    ],
    // Learned, right after the user's instructions (About you), counted in the Memory tab.
    contextInstructions({ chat }, context) {
      const parts = learnedParts(remember(context), context.values, chat)
      const text = parts && learnedBlock(parts)
      return text ? [{ title: 'Learned', text, counted: 'own' as const }] : undefined
    },
    memory: {
      view({ chat, messages, tools }, context) {
        const host = remember(context)
        if (modeOf(context.values) === 'rolling') {
          checkRolling(host, chat.id, messages)
          return rollingView(messages, readRolling(host.chatStorage(chat.id), messages), tools)
        }
        return splitView(messages, treeOf(host, chat.id), host.chatStorage(chat.id), { full: fullOf(host, context.values, chat).value })
      },
      instructions({ chat, tools }, context) {
        remember(context)
        const rolling = modeOf(context.values) === 'rolling'
        const text = (id: (typeof PROMPTS)[number]['id']) => promptOf(context.host, id, defaultOf(id))
        return [
          text(rolling ? 'rolling' : 'tree'),
          ...(tools ? [text(rolling ? 'rolling-zoom' : 'tree-zoom')] : []),
          // How to search: the summary tree's, which it searches too; with the rolling summary the tool's own words do.
          ...(tools && !rolling ? [text('search')] : []),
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
      // The conversation only, as the tree holds it: tool calls are never summarized.
      return statusLineOf(mode, summarizedOf(chat.id, messages, treeOf(host, chat.id)), conversationIn(messages, 0, messages.length))
    },
    panels: view.panels,
    // One-off upgrades, run when the user clicks Update (upgrade.ts).
    upgrades: [
      learnedUpgrade({
        storage: (context, spaceId) => learnedStorage(remember(context), spaceId),
        complete: (context, request) => context.host.complete(request),
        global: (context) => globalOf(remember(context)),
        changed: (context, spaceId) => afterChange(context.host, spaceId),
      }),
    ],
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
    // Where the summaries are kept, and deleting the unused mode's: few people need it, so it waits under Advanced.
    settingsView: {
      advanced: true,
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
      // A new default number in full: the tabs that follow it say so at once (sessions take it at their next message).
      if (key === FULL_SETTING) redraw(host)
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
      postSaves(remember(context), chat.id)
      touch(chat.id)
    },
    // Each turn's new messages are read for rules once the chat settles (the pass waits PIN_DEBOUNCE_MS).
    onTurnCompleted({ chat }, context) {
      postSaves(remember(context), chat.id)
      if (!chat.worker) touchLearned(chat.id)
    },
    onChatRemoved(chat) {
      saves.delete(chat.id)
      compactors?.tree.forget(chat.id)
      compactors?.rolling.forget(chat.id)
      trees.delete(chat.id)
      counted.delete(chat.id)
      rollingChecked.delete(chat.id)
      view.forget(chat.id)
      learnedQueue?.forget(chat.id)
      learnedSection.forget(chat.id)
      tidying.delete(chat.id)
    },
    onMessagesRemoved(removed, context) {
      const { chat, firstMessage } = removed
      view.forget(chat.id)
      learnedSection.forget(chat.id)
      forgetLearned(remember(context), chat.id, firstMessage)
      forgetFrom(remember(context), chat.id, firstMessage)
    },
  }
}

export default createMemoryExtension()
