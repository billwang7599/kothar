import type { CompletionRequest, MemoryMessage, ExtensionStorage } from '@kothar/extension-api'
import {
  clip,
  fullMessage,
  LINE_MAX_CHARS,
  oneLine,
  TAIL_MAX_CHARS,
  VIEW_MAX_CHARS,
} from './tree.ts'
import { COMPACT_DEBOUNCE_MS, COMPACT_MIN_CHARS, RETRY_BASE_MS, RETRY_MAX_MS } from './compactor.ts'
import { callModel, waitOf } from './model-call.ts'
import { type JobOutcome, openJobQueue, type Timers } from './queue.ts'

// The rolling summary: one summary of everything older than the latest messages, rewritten as messages leave them.
// Cheaper than the tree (one call per fold instead of one per message and block), but it can't be zoomed back into
// the past beyond each message whole, and what the summary dropped is gone from the view.

export const ROLLING_FILE = 'rolling.json'
// Fold once this much has left the tail since the last fold, so calls come in steps rather than every turn.
export const ROLLING_STEP_CHARS = 20_000
export const ROLLING_SUMMARY_MAX_CHARS = 8_000
// What one fold reads at most: the old summary plus the messages it folds in, each clipped.
export const ROLLING_INPUT_MAX_CHARS = 60_000
export const ROLLING_MESSAGE_MAX_CHARS = 4_000
// Messages between the summary and the tail, shown as one line each until the next fold.
export const GAP_MAX_CHARS = VIEW_MAX_CHARS / 2

export const ROLLING_INSTRUCTIONS =
  'Each message you get starts with your memory of this chat, oldest first: a summary of its older part, then the ' +
  'messages since the summary, one line each, then the latest messages in full. Items are tagged by kind: user ' +
  "(the user's words), work (a report from a subagent or a message from another chat), talk (your replies), tool " +
  '(your tool calls), echo (their output) and note (a turn that ended early). The latest word on a thing is the ' +
  'truth. The summary keeps little of tool output, so say in your reply what you learned that will matter later.'

export const ROLLING_ZOOM_INSTRUCTIONS =
  'zoom(id, 1) gives message id whole, and date(id) its date and time. Before you act on something the summary ' +
  'mentions only briefly, find the message and zoom it. Only when the user asks you to forget or remove something, ' +
  'forget(ids) removes those messages for good, after the user confirms.'

export const FOLD_INSTRUCTIONS = `You keep the memory of a long chat between a user and an AI agent, as one summary. You \
get the summary so far (empty at first) and the messages that come after it, oldest first. Write the new summary of \
everything: the old summary with the new messages folded in.

Message kinds: user (the user's words), work (a report from a subagent or a message from another chat), talk (the \
agent's reply), tool (a tool call), echo (a tool's output), note (a turn that ended early).

- Keep the specifics: the user's requests and decisions in their own words, names, ids, hashes, numbers, paths, URLs, \
commands, errors, and what is still open or undecided. Cite message ids as #id where it helps to zoom.
- When a later message settles or reverses an earlier one, keep the outcome. Drop greetings, filler and the steps that \
led to a result.
- At most max_chars characters. Plain text, no preamble.`

export type Rolling = { upTo: number; at: string; text: string }

// The summary to build on: throws when its file can't be read just now, so a good one is never folded again from the
// start and written over. A damaged one counts as none: it can't be used, so it's folded again.
export function rollingNow(storage: Pick<ExtensionStorage, 'read'>, messages: MemoryMessage[]): Rolling | undefined {
  const text = storage.read(ROLLING_FILE)
  try {
    const saved = JSON.parse(text ?? 'null') as Rolling | null
    if (!saved || !Number.isInteger(saved.upTo) || saved.upTo < 1 || typeof saved.text !== 'string') return undefined
    // Like a tree summary, it names its last message's time, so one left over from other numbering is dropped.
    return messages[saved.upTo - 1]?.at === saved.at ? saved : undefined
  } catch {
    return undefined
  }
}

/** The summary to show or send; undefined when it can't be read just now. */
export function readRolling(storage: Pick<ExtensionStorage, 'read'>, messages: MemoryMessage[]): Rolling | undefined {
  try {
    return rollingNow(storage, messages)
  } catch {
    return undefined
  }
}

// Removes a rolling summary that no longer matches the messages (rollingNow ignores it), or is damaged, so text it kept of deleted
// messages leaves the disk. Returns whether it removed one.
export function removeStaleRolling(storage: Pick<ExtensionStorage, 'read' | 'remove'>, messages: MemoryMessage[]) {
  if (storage.read(ROLLING_FILE) === undefined || rollingNow(storage, messages)) return false
  storage.remove(ROLLING_FILE)
  return true
}

// Where the latest messages in full begin: newest first while they fit TAIL_MAX_CHARS, the newest always.
export function tailStart(messages: MemoryMessage[], zoomable: boolean) {
  let budget = TAIL_MAX_CHARS
  let start = messages.length
  while (start > 0) {
    const chars = fullMessage(messages[start - 1]!, zoomable).length
    if (chars > budget && start < messages.length) break
    budget -= chars
    start--
  }
  return start
}

const lineOf = ({ id, kind, text }: MemoryMessage) => `${id}|${clip(oneLine(`${kind}: ${text}`), LINE_MAX_CHARS)}`

// What a session's rolling view is made of. summary: sent when it covers anything before the tail (from > 0). Messages
// from to omitted - 1 are in no part of the view (the note says so); omitted to start - 1 go as one line each (gap);
// start on go in full.
export function rollingParts(messages: MemoryMessage[], rolling: Rolling | undefined, zoomable: boolean) {
  const start = tailStart(messages, zoomable)
  const from = Math.min(rolling?.upTo ?? 0, start)
  const gap: string[] = []
  let budget = GAP_MAX_CHARS
  let first = start
  for (let id = start - 1; id >= from; id--) {
    const line = lineOf(messages[id]!)
    if (line.length + 1 > budget) break
    budget -= line.length + 1
    gap.unshift(line)
    first = id
  }
  return { summary: rolling && from > 0 ? rolling : undefined, from, omitted: first, start, gap }
}

export const rollingSummaryText = (rolling: Rolling) =>
  `<summary of="0-${rolling.upTo - 1}">\n${rolling.text.replaceAll('</summary', '<\\/summary')}\n</summary>`

export function rollingView(messages: MemoryMessage[], rolling: Rolling | undefined, zoomable: boolean) {
  if (!messages.length) return ''
  const { summary, from, omitted, start, gap } = rollingParts(messages, rolling, zoomable)
  const parts: string[] = []
  if (summary) parts.push(rollingSummaryText(summary))
  if (omitted > from) {
    const zoom = zoomable ? '; zoom them by id' : ''
    parts.push(`(messages ${from} to ${omitted - 1} are not summarized yet${zoom})`)
  }
  if (gap.length) parts.push(gap.join('\n'))
  parts.push(...messages.slice(start).map((message) => fullMessage(message, zoomable)))
  return parts.join('\n\n')
}

// What to fold next: the messages after the summary up to where the tail starts, once they pass ROLLING_STEP_CHARS
// (and the chat passes COMPACT_MIN_CHARS), as many as one call reads.
export function foldOf(messages: MemoryMessage[], rolling: Rolling | undefined, minChars = COMPACT_MIN_CHARS) {
  const total = messages.reduce((sum, m) => sum + m.text.length, 0)
  const from = rolling?.upTo ?? 0
  const end = tailStart(messages, true)
  if (total <= minChars || end <= from) return undefined
  const waiting = messages.slice(from, end).reduce((sum, m) => sum + m.text.length, 0)
  if (waiting < ROLLING_STEP_CHARS) return undefined
  let chars = rolling?.text.length ?? 0
  const items: string[] = []
  let upTo = from
  for (const { id, kind, text } of messages.slice(from, end)) {
    const item = `<message id="${id}" kind="${kind}">\n${clip(text, ROLLING_MESSAGE_MAX_CHARS)}\n</message>`
    if (items.length && chars + item.length > ROLLING_INPUT_MAX_CHARS) break
    chars += item.length
    items.push(item)
    upTo = id + 1
  }
  const old = rolling ? rolling.text : '(empty)'
  const prompt =
    `<summary max_chars="${ROLLING_SUMMARY_MAX_CHARS}">\n${old}\n</summary>\n\n<messages>\n${items.join('\n')}\n</messages>`
  return { upTo, at: messages[upTo - 1]!.at, prompt }
}

type RollingChat = { messages: MemoryMessage[]; storage: Pick<ExtensionStorage, 'read' | 'write'> }

// Folds chats latest touched first, up to `limit` chats at once and one call per chat (each fold builds on the last),
// with backoff on failure, on the same queue as the tree.
export function openRollingCompactor(options: {
  chat(chatId: string): RollingChat | undefined
  complete(request: CompletionRequest): Promise<string>
  // The summarizer's instructions as the user left them (the prompt "summarizer-rolling"), else FOLD_INSTRUCTIONS.
  system?(): string
  onFailure?(reason: string): void
  // Resolves once Kothar is back online (host.whenOnline): calls made offline wait for it, with no warning.
  whenOnline?(): Promise<void>
  // How many chats fold at once (the setting "Summaries at once"); 1 when absent.
  limit?(): number
  debounceMs?: number
  retryBaseMs?: number
  retryMaxMs?: number
  minChars?: number
  now?(): number
  timers?: Timers
}) {
  return openJobQueue({
    onFailure: options.onFailure,
    whenOnline: options.whenOnline,
    limit: options.limit,
    debounceMs: options.debounceMs ?? COMPACT_DEBOUNCE_MS,
    retryBaseMs: options.retryBaseMs ?? RETRY_BASE_MS,
    retryMaxMs: options.retryMaxMs ?? RETRY_MAX_MS,
    now: options.now,
    timers: options.timers,
    find(chatId) {
      const chat = options.chat(chatId)
      const fold = chat && foldOf(chat.messages, rollingNow(chat.storage, chat.messages), options.minChars)
      return chat && fold ? { chat, fold } : undefined
    },
    async work(chatId, { chat, fold }) {
      const called = await callModel(options.complete, { system: options.system?.() ?? FOLD_INSTRUCTIONS, prompt: fold.prompt, chatId })
      const text = called.kind === 'reply' ? called.text.trim() : ''
      return (): JobOutcome => {
        // Slept through or offline: not a failure, so it runs again.
        const wait = waitOf(called)
        if (wait) return wait
        if (!text) return { failed: called.kind === 'failed' ? called.reason : 'the reply was empty' }
        const rolling: Rolling = { upTo: fold.upTo, at: fold.at, text: clip(text, ROLLING_SUMMARY_MAX_CHARS) }
        try {
          chat.storage.write(ROLLING_FILE, JSON.stringify(rolling) + '\n')
        } catch {
          return 'drop'
        }
        return 'done'
      }
    },
  })
}
