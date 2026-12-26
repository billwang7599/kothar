// Learned as the extension runs it: each chat's list with its files, the background checks, Tidy, the section in the
// Memory tab, the card under a reply that saved something, and the learn and forget_learned tools.
import type { ChatSummary, ExtensionHost, ExtensionNoteView, ExtensionValues } from '@kothar/extension-api'
import { messagesOf, redraw, type Latest } from './host.ts'
import {
  agentLines,
  changeState,
  cleanLine,
  cleanTopic,
  dismiss,
  findLine,
  globalText,
  learnedBlock,
  LEARNED_STATE_FILE,
  matchTopic,
  normalized,
  queueMerge,
  readLines,
  readState,
  saidIn,
  stateNow,
  writeLines,
  type LearnedLine,
} from './learned.ts'
import { migrateLearned, migrateSpaceInstructions } from './learned-migrate.ts'
import { createLearnedSection } from './learned-panel.ts'
import { extractInstructions, NOTICE_KIND_KEYS } from './learned-prompts.ts'
import { openLearnedQueue } from './learned-queue.ts'
import { discardTidy, dropFromBackup, dropTidyFrom, keepTidy, readTidy, runTidy, TIDY_BACKUP_FILE, writeTidy } from './learned-tidy.ts'
import { TAB_ID } from './panel.ts'
import { promptOf } from './prompts.ts'
import { coveredSaves, lineOf, mergedSaves, reviseCovered, reviseSaves, SAVED_VIEW, savedCard, savesOf, savesText, storeSaves, undo, type Save } from './saved-card.ts'
import { setAside } from './saved-json.ts'
import { looksSecret } from './secrets.ts'
import { learnedUpgrade, UPGRADE_BACKUP_FILE } from './upgrade.ts'

// The kinds of thing Notice rules looks for, as ticked in Settings.
const noticeKinds = (values: ExtensionValues) => NOTICE_KIND_KEYS.filter((kind) => values[kind] !== false)
// Whether the background pass notices rules at all: its switch on (off for new installs) and at least one kind ticked.
const noticing = (values: ExtensionValues) => values.learnedNotice === true && noticeKinds(values).length > 0

// A line said back as a sentence: a full stop only when it doesn't already end in one (. ! ? …).
const endSentence = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`)

// Said in the chat whose learned-items.json was damaged: what the user may notice.
export const STATE_DAMAGED =
  'One of Memory’s files for this chat was damaged, so rules you removed may come back, and Learned is on or off as in Settings. The damaged file is kept in the chat’s folder.'

// Chats whose Learned from before learned-items.md was moved in, by host (one per Kothar).
const migrated = new WeakMap<ExtensionHost, Set<string>>()
/**
 * The chat's storage, with its old Learned moved into learned-items.md, and its old AGENTS.md into Learned, the first
 * time it's asked for.
 */
const learnedStorage = (host: ExtensionHost, chatId: string) => {
  const storage = host.chatStorage(chatId)
  let done = migrated.get(host)
  if (!done) migrated.set(host, (done = new Set()))
  if (!done.has(chatId)) {
    // Found before anything is moved in, which would write over it.
    let damaged = false
    try {
      damaged = setAside(storage, LEARNED_STATE_FILE)
    } catch {
      // It can't be read just now: it's left alone, and nothing writes over it.
    }
    // A subagent's chat isn't one the user reads.
    if (damaged && !host.chat(chatId)?.worker) host.note(chatId, STATE_DAMAGED)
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

// Options for tests and kothar-bench.
export type LearnedOptions = {
  // The Learned pass's wait after a turn, and its first retry.
  learnedDebounceMs?: number
  learnedRetryBaseMs?: number
  // How long a rule the agent learned waits for its check against its topic.
  learnedMergeDebounceMs?: number
}

type ToolCall = { caller: ChatSummary; host: ExtensionHost }

export function openLearnedService(latest: Latest, options: LearnedOptions = {}) {
  // The background pass that notes rules from each turn's new messages, and the check each learned rule gets against
  // its topic (learned-queue.ts).
  let queue: ReturnType<typeof openLearnedQueue> | undefined
  const openQueue = (host: ExtensionHost) =>
    openLearnedQueue({
      chat(chatId) {
        const chat = host.chat(chatId)
        const messages = messagesOf(host, chatId)
        if (!chat || !messages) return undefined
        const notices = !chat.worker && noticing(latest.values) && learnedOn(host, latest.values, chat)
        return { messages, storage: learnedStorage(host, chatId), notices }
      },
      complete: (request) => host.complete(request),
      // The rule as the user left it and the kinds they ticked, read at each call.
      noticeInstructions: () => extractInstructions(promptOf(host, 'learned-notice'), noticeKinds(latest.values)),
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
  // The user's global instructions (Settings → About you) as Learned's checks get them; '' for none, or a host without them.
  const globalOf = (host: ExtensionHost) => globalText(typeof host.globalInstructions === 'function' ? host.globalInstructions() : '')
  // A learn, an edit, an undo: the Memory tab draws it. Nothing is shortened to fit; past the soft limit the tab offers
  // Tidy.
  const afterChange = (host: ExtensionHost, chatId: string) => redraw(host, chatId)
  // Tidy, per chat while its calls run: how far it got. The preview itself is in the chat's TIDY_FILE.
  // stale: a rule it reads came from a message deleted since, so its result isn't shown.
  type TidyRun = { done: number; total: number; stale?: boolean }
  const tidying = new Map<string, TidyRun>()
  const tidy = async (host: ExtensionHost, chatId: string) => {
    if (tidying.has(chatId)) return
    const storage = learnedStorage(host, chatId)
    const before = agentLines(readLines(storage))
    const run: TidyRun = { done: 0, total: 1 }
    tidying.set(chatId, run)
    redraw(host, chatId)
    try {
      const result = await runTidy(before, {
        complete: (request) => host.complete(request),
        chatId,
        global: globalOf(host),
        progress(done, total) {
          Object.assign(run, { done, total })
          redraw(host, chatId)
        },
      })
      if (host.chat(chatId) && !run.stale) writeTidy(storage, before, result.lines, result.failed, host.now().toISOString(), result.removed)
    } finally {
      tidying.delete(chatId)
      if (host.chat(chatId)) redraw(host, chatId)
    }
  }
  const section = createLearnedSection({
    isOn: (context, chat) => learnedOn(latest.remember(context), context.values, chat),
    setOn(context, chat, on) {
      const storage = learnedStorage(latest.remember(context), chat.id)
      changeState(storage, (state) => ({ ...state, on }))
      redraw(context.host)
    },
    parentLines(context, chat) {
      const host = latest.remember(context)
      const parent = chat.parentId !== undefined ? host.chat(chat.parentId) : undefined
      return parent && learnedOn(host, context.values, parent) ? linesOf(host, parent.id) : []
    },
    storage: (context, chat) => learnedStorage(latest.remember(context), chat.id),
    changed: (chatId) => latest.host && afterChange(latest.host, chatId),
    tidying: (chatId) => tidying.get(chatId),
    tidy(context, chat) {
      void tidy(latest.remember(context), chat.id)
    },
    keepTidy: (context, chat) => keepTidy(learnedStorage(latest.remember(context), chat.id)) !== undefined,
    discardTidy: (context, chat) => discardTidy(learnedStorage(latest.remember(context), chat.id)),
    preview: (context, chat) => readTidy(learnedStorage(latest.remember(context), chat.id)),
    global: (context) => globalOf(latest.remember(context)),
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

  // The learn tool.
  const learn = (input: Record<string, unknown>, { caller, host }: ToolCall) => {
    const storage = learnedStorage(host, caller.id)
    if (typeof input.text === 'string' && looksSecret(input.text)) {
      throw new Error("That looks like a secret (a key, token or password), so it wasn't noted. Never note secrets.")
    }
    const messages = host.messages(caller.id)
    const source = messages.findLast((m) => m.kind === 'user')?.id
    const line = cleanLine(input.text, source === undefined ? [] : [source], messages.length)
    if (!line) throw new Error('Give the rule or fact to note as text.')
    const dismissed = stateNow(storage).dismissed ?? []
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
    queue?.merge(caller.id)
    afterChange(host, caller.id)
    return `Learned${replaced ? `, replacing "${replaced.text}"` : ''}: ${endSentence(kept.text)} Learned has ${agentLines(lines).length}.`
  }
  // The forget_learned tool.
  const forgetLearned = (input: Record<string, unknown>, { caller, host }: ToolCall) => {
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
  }

  const touch = (chatId: string) => queue?.touch(chatId)
  // Messages were deleted (users delete secrets they pasted): the agent's lines from them, or from later messages whose
  // ids moved, go, and the pass reads again from the earliest of those, so rules still in the chat come back. A pass
  // reading them now starts over, so it can't save a rule from one.
  const forgetFrom = (host: ExtensionHost, chatId: string, firstMessage: number) => {
    queue?.messagesRemoved(chatId, firstMessage)
    const storage = learnedStorage(host, chatId)
    const lines = readLines(storage)
    const kept = lines.filter((line) => !line.from.some((id) => id >= firstMessage))
    if (kept.length !== lines.length) {
      writeLines(storage, kept)
      const run = tidying.get(chatId)
      if (run) run.stale = true
    }
    dropTidyFrom(storage, firstMessage)
    for (const file of [TIDY_BACKUP_FILE, UPGRADE_BACKUP_FILE]) dropFromBackup(storage, file, firstMessage)
    const readPast = (stateNow(storage).cursor ?? 0) > firstMessage
    if (readPast) changeState(storage, (state) => ({ ...state, cursor: firstMessage }))
    if (kept.length !== lines.length || readPast) touch(chatId)
  }

  // The card under a reply that saved to Learned: a row opens Learned at its item, Undo takes the save back.
  const cardView: ExtensionNoteView = {
    id: SAVED_VIEW,
    render(key, chat, context) {
      const host = latest.remember(context)
      return savedCard(savesOf(host.chatStorage(chat.id), key), linesOf(host, chat.id))
    },
    onAction(action, key, chat, context) {
      const host = latest.remember(context)
      const save = savesOf(host.chatStorage(chat.id), key)[typeof action.value === 'number' ? action.value : -1]
      if (!save) return
      const storage = learnedStorage(host, chat.id)
      const lines = readLines(storage)
      if (action.name === 'open') {
        // Learned unfolds (it starts folded) with the saved line picked, as if the user clicked it there.
        changeState(storage, (state) => ({ ...state, open: true }))
        section.reveal(chat.id, lineOf(save, lines))
        host.showPanel(chat.id, TAB_ID)
        redraw(host, chat.id)
      } else if (action.name === 'undo') {
        const next = undo(save, lines)
        if (!next) return
        // What the user took back isn't noted again by the background pass.
        if (next.undone) dismiss(storage, next.undone)
        writeLines(storage, next.lines)
        afterChange(host, chat.id)
      }
    },
  }
  // The one-off upgrade (upgrade.ts), run when the user clicks Update.
  const upgrade = learnedUpgrade({
    storage: (context, spaceId) => learnedStorage(latest.remember(context), spaceId),
    complete: (context, request) => context.host.complete(request),
    global: (context) => globalOf(latest.remember(context)),
    changed: (context, spaceId) => afterChange(context.host, spaceId),
  })

  return {
    /** Starts the background checks. */
    open(host: ExtensionHost) {
      queue = openQueue(host)
    },
    /** Rules learned just before Kothar closed still get their check. Reads the state file alone: nothing moves yet. */
    catchUp(host: ExtensionHost) {
      for (const chat of host.chats()) {
        try {
          if (readState(host.chatStorage(chat.id)).merging?.length) queue?.merge(chat.id)
        } catch {
          // A chat whose files can't be read has nothing waiting.
        }
      }
    },
    close() {
      queue?.close()
      queue = undefined
    },
    async whenIdle() {
      await queue?.whenIdle()
    },
    /** A turn of a space ended: its new messages are read for rules once the chat settles (NOTICE_DEBOUNCE_MS). */
    touch,
    /** The turn ended: the card with what it saved. */
    postSaves,
    isOn: (host: ExtensionHost, chat: Pick<ChatSummary, 'id' | 'worker' | 'parentId'>) => learnedOn(host, latest.values, chat),
    /** Learned as a session's instructions carry it; undefined while it's off or empty. */
    block(host: ExtensionHost, values: ExtensionValues, chat: ChatSummary) {
      const parts = learnedParts(host, values, chat)
      return (parts && learnedBlock(parts)) || undefined
    },
    learn,
    forgetLearned,
    section,
    cardView,
    upgrade,
    forgetFrom,
    /** A chat was removed. */
    forget(chatId: string) {
      saves.delete(chatId)
      queue?.forget(chatId)
      section.forget(chatId)
      tidying.delete(chatId)
    },
  }
}
