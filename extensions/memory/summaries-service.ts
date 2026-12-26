import type { ChatSummary, ExtensionHost, ExtensionValues, MemoryMessage } from '@kothar/extension-api'
import { openCompactor } from './compactor.ts'
import { fullOf } from './full-messages.ts'
import { messagesOf, redraw, type Latest } from './host.ts'
import { promptOf, type PromptId } from './prompts.ts'
import { openRollingCompactor, readRolling, removeStaleRolling, ROLLING_FILE, rollingView, type Rolling } from './rolling.ts'
import { deleteSummaries } from './storage.ts'
import { conversationIn, type Frozen, FROZEN_FILE, isConversation, isStale, openSummaries, splitView, summaryFileOf, type Summaries } from './tree.ts'
import { plural } from './words.ts'

export type MemoryMode = 'tree' | 'rolling'

// Summary tree is the default; a saved 'rolling' keeps the rolling summary.
export const modeOf = (values: ExtensionValues): MemoryMode => (values.mode === 'rolling' ? 'rolling' : 'tree')
// How many summary calls run at once: the setting, a whole number from 1, else SUMMARIES_AT_ONCE.
export const SUMMARIES_AT_ONCE = 3
const summariesAtOnce = (values: ExtensionValues) => {
  const value = values.summariesAtOnce
  return typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.floor(value) : SUMMARIES_AT_ONCE
}

// The core's words when no engine that's on can make the one-shot calls summaries need (one-shot-calls.ts).
const NO_SUMMARY_ENGINE = /no engine that(?: is|'s) on can write summaries/i
// Keep "no engine that's on" in it: the core reads it as an error only the user can fix, shows it outside Debug mode
// and links the toast to the Summaries model (debug-notice.ts).
export const NO_SUMMARY_ENGINE_TEXT =
  "summaries can't be written, since no engine that's on can do it. Pick a model for summaries in Settings → Engines → Models."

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

// Options for tests and kothar-bench.
export type SummariesOptions = { debounceMs?: number; retryBaseMs?: number; minChars?: number }

/**
 * A chat's older messages as summaries, in both modes (the summary tree and the rolling summary): written in the
 * background, read by the session's view, the zoom tools and the Memory tab, and dropped with the messages they cover.
 */
export function openSummariesService(latest: Latest, options: SummariesOptions = {}) {
  // Summaries read once per chat and kept, as the core kept them; a removed chat's go with it.
  const trees = new Map<string, Summaries>()
  let compactors: { tree: ReturnType<typeof openCompactor>; rolling: ReturnType<typeof openRollingCompactor> } | undefined
  // Whether the extension runs now (between open and close): its mode's files are in use.
  let running = false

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
    try {
      removeStaleRolling(host.chatStorage(chatId), messages)
      rollingChecked.add(chatId)
    } catch {
      // It can't be read just now: checked at the next use.
    }
  }
  const rollingOf = (host: ExtensionHost, chatId: string, messages: MemoryMessage[]) => {
    checkRolling(host, chatId, messages)
    return readRolling(host.chatStorage(chatId), messages)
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
  const touch = (chatId: string) => compactors?.[modeOf(latest.values)].touch(chatId)

  // Only real trouble reaches here (a usage limit, a sign-in, a reply that won't parse, one message that keeps running
  // out of time): a call the computer slept through, or a batch too big for its time, is retried quietly. The queue
  // retries every one of these, so it's shown only in Debug mode, unless the user must act (a sign-in, a usage limit).
  const failing = (reason: string) => latest.host?.error(pausedText(reason), { retrying: true })
  // What both modes' compactors are given.
  const sharedBy = (host: ExtensionHost, prompt: PromptId) => ({
    complete: (request: Parameters<ExtensionHost['complete']>[0]) => host.complete(request),
    system: () => promptOf(host, prompt),
    onFailure: failing,
    // Offline, summaries pause with no warning and carry on once Kothar is back online.
    ...(typeof host.whenOnline === 'function' && { whenOnline: () => host.whenOnline() }),
    limit: () => summariesAtOnce(latest.values),
    now: () => host.now().getTime(),
    ...(options.debounceMs !== undefined && { debounceMs: options.debounceMs }),
    ...(options.retryBaseMs !== undefined && { retryBaseMs: options.retryBaseMs }),
    ...(options.minChars !== undefined && { minChars: options.minChars }),
  })
  const openTree = (host: ExtensionHost) =>
    openCompactor({
      ...sharedBy(host, 'summarizer-tree'),
      chat(chatId) {
        const messages = messagesOf(host, chatId)
        return messages && { messages, summaries: treeOf(host, chatId) }
      },
    })
  const openRolling = (host: ExtensionHost) =>
    openRollingCompactor({
      ...sharedBy(host, 'summarizer-rolling'),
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
    })
  // A fresh compactor for the mode, so nothing it had queued is written.
  const reopen = (host: ExtensionHost, mode: MemoryMode) => {
    if (!compactors) return
    compactors[mode].close()
    if (mode === 'tree') compactors.tree = openTree(host)
    else compactors.rolling = openRolling(host)
  }
  // The backlog: every chat, the most recently active last, so it's summarized first.
  const catchUp = (host: ExtensionHost) => {
    const lastAt = (chatId: string) => host.read(chatId, { last: 1 })[0]?.at ?? ''
    const byActivity = host.chats().map((chat) => ({ id: chat.id, at: lastAt(chat.id) }))
    byActivity.sort((a, b) => a.at.localeCompare(b.at))
    for (const { id } of byActivity) touch(id)
  }
  // Deletes one mode's files from every chat folder, unless the mode is in use, and forgets what was read of them.
  const deleteMode = (host: ExtensionHost, mode: MemoryMode) => {
    if (running && modeOf(latest.values) === mode) throw new Error("Memory uses these summaries now, so they can't be deleted")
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

  return {
    /** Starts the background work; false when it was running already. */
    open(host: ExtensionHost): boolean {
      running = true
      if (compactors) return false
      compactors = { tree: openTree(host), rolling: openRolling(host) }
      return true
    },
    catchUp,
    close() {
      running = false
      compactors?.tree.close()
      compactors?.rolling.close()
      compactors = undefined
      // Messages deleted while Memory is off don't reach it, so each chat is checked again once it's back on.
      trees.clear()
      rollingChecked.clear()
    },
    async whenIdle() {
      await compactors?.tree.whenIdle()
      await compactors?.rolling.whenIdle()
    },
    /** A chat has new messages. */
    touch,
    treeOf,
    rollingOf,
    /** What a session gets of its chat: the mode's view. */
    view({ chat, messages, tools }: { chat: ChatSummary; messages: MemoryMessage[]; tools: boolean }, host: ExtensionHost, values: ExtensionValues) {
      if (modeOf(values) === 'rolling') return rollingView(messages, rollingOf(host, chat.id, messages), tools)
      return splitView(messages, treeOf(host, chat.id), host.chatStorage(chat.id), { full: fullOf(host, values, chat).value })
    },
    statusLine(host: ExtensionHost, chatId: string, mode: MemoryMode) {
      const messages = messagesOf(host, chatId) ?? []
      if (mode === 'rolling') return statusLineOf(mode, readRolling(host.chatStorage(chatId), messages)?.upTo ?? 0, messages.length)
      // The conversation only, as the tree holds it: tool calls are never summarized.
      return statusLineOf(mode, summarizedOf(chatId, messages, treeOf(host, chatId)), conversationIn(messages, 0, messages.length))
    },
    readable,
    /** The mode in use, none while Memory is off. */
    modeInUse: (values: ExtensionValues) => (running ? modeOf(values) : undefined),
    deleteMode,
    /** Another mode was picked: every chat's backlog is caught up at once, not at each one's next turn. The old mode's
     * queue is dropped: its summaries aren't used now. */
    modeChanged(host: ExtensionHost, previous: MemoryMode) {
      if (!compactors) return
      reopen(host, previous)
      catchUp(host)
    },
    forgetFrom,
    /** A chat was removed. */
    forget(chatId: string) {
      compactors?.tree.forget(chatId)
      compactors?.rolling.forget(chatId)
      trees.delete(chatId)
      counted.delete(chatId)
      rollingChecked.delete(chatId)
    },
  }
}
