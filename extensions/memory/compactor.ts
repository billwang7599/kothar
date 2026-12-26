// Writes the summary tree (tree.ts): finds the messages and blocks with no line yet, sends them to the summary model in
// batches, and adds its lines to the chat's summaries.
import type { CompletionRequest, MemoryMessage } from '@kothar/extension-api'
import { endOf, headOf } from './cut.ts'
import { parseLooseJson, scanSummaries } from './json.ts'
import { callModel, waitOf } from './model-call.ts'
import { type JobOutcome, openJobQueue, type Timers } from './queue.ts'
import {
  type Block,
  clip,
  escapeTag,
  fallbackLine,
  floorPow2,
  isConversation,
  keyOf,
  lineMaxChars,
  type LineOf,
  lineReader,
  oneLine,
  type Summaries,
  type Summary,
  TAIL_MAX_CHARS,
} from './tree.ts'

export const SUMMARY_CLIP_FACTOR = 2
const PREVIOUS_PREVIEW_CHARS = 150
export const COMPACT_MIN_CHARS = TAIL_MAX_CHARS / 2
export const LEAF_INPUT_MAX_CHARS = 12_000
export const BATCH_MAX_ITEMS = 24
export const BATCH_MAX_INPUT_CHARS = 60_000
export const ITEM_MAX_ATTEMPTS = 3
// A lone item that runs out its whole time awake this many times is reported (once is quietly retried).
export const ITEM_TIMEOUTS_REPORTED = 2
export const COMPACT_DEBOUNCE_MS = 2_000
export const RETRY_BASE_MS = 10_000
export const RETRY_MAX_MS = 600_000

export const COMPACTOR_INSTRUCTIONS = `You write the memory of a long chat between a user and an AI agent. Each <item> is \
either one message to summarize, or two adjacent summaries (key|text lines, oldest first) to merge into one. Write \
one summary per item, as a single line of plain text.

Message kinds: user (the user's words), work (a report from a subagent or a message from another chat), talk (the \
agent's reply), note (a turn that ended early). Older summaries may also mention tool (a tool call) and echo (its \
output).

- Tag what you keep by kind, in order: "user: … work: … talk: …".
- Keep the specifics: the user's requests and decisions in their own words, names, ids, hashes, numbers, paths, \
URLs, commands, errors, and what is still open or undecided.
- max_chars is a hard limit. A merge must fit in about the length of one half, so compress both: keep decisions, \
outcomes, findings and open questions, and drop the steps that led to them. Never copy the halves or their keys.
- Drop greetings, filler and repetition. When a later part settles or reverses an earlier one, keep the outcome.
- A message may open with "(previous: …)", the message before it. That is context only; don't summarize it.
- No newlines, no preamble.

Reply with JSON only: {"summaries":[{"key":"<the item's key>","text":"<summary>"}]}, one entry per item.`

// The blocks ready to summarize: no line yet, and both halves have one (or a single message). from: blocks that end at
// or before it are left out (openPendingScan knows they all have lines), with lineOf knowing those blocks' lines.
export function pendingOf(messages: MemoryMessage[], summaries: Summaries, from = 0, lineOf = lineReader(messages, summaries)): Block[] {
  const pending: Block[] = []
  for (let n = 1; n <= messages.length; n *= 2) {
    for (let id = Math.floor(from / n) * n; id + n <= messages.length; id += n) {
      if (lineOf(id, n) !== undefined) continue
      if (n === 1 || (lineOf(id, n / 2) !== undefined && lineOf(id + n / 2, n / 2) !== undefined)) {
        pending.push({ id, n })
      }
    }
  }
  return pending.sort((a, b) => b.id + b.n - (a.id + a.n) || a.n - b.n)
}

// The aligned blocks that make up messages 0 to upTo - 1, biggest (oldest) first: one per bit of upTo.
function blocksBefore(upTo: number): Block[] {
  const blocks: Block[] = []
  for (let n = floorPow2(Math.max(1, upTo)), id = 0; n >= 1 && id < upTo; n /= 2) {
    if (upTo & n) {
      blocks.push({ id, n })
      id += n
    }
  }
  return blocks
}

// pendingOf for a chat that grows, without reading the whole chat each time. The messages before a point whose blocks
// all have lines (settled: every block inside them has a line, so none is pending) are kept with the lines of the few
// blocks that make them up (blocksBefore); the next scan starts there and reads those lines from the cache. A block's
// line depends only on its own messages and the summaries inside it, so the cache holds while the message it ends on is
// the same one (its time) and no summary inside it was added or dropped (Summaries.changedSince); otherwise, or for
// other Summaries, it scans the whole chat again. The result is always pendingOf's.
export function openPendingScan() {
  type Settled = { summaries: Summaries; version: number; upTo: number; at?: string; lines: Map<string, string> }
  const settled = new Map<string, Settled>()
  return {
    pending(chatId: string, messages: MemoryMessage[], summaries: Summaries): Block[] {
      let known = settled.get(chatId)
      const holds =
        known &&
        known.summaries === summaries &&
        known.upTo <= messages.length &&
        (known.upTo === 0 || messages[known.upTo - 1]!.at === known.at) &&
        summaries.changedSince(known.version) > known.upTo
      if (!holds) known = undefined
      const version = summaries.version()
      const lineOf = lineReader(messages, summaries, known?.lines)
      const pending = pendingOf(messages, summaries, known?.upTo ?? 0, lineOf)
      // Settled up to just before the earliest end of a pending block: every block before it has a line.
      let upTo = messages.length
      for (const { id, n } of pending) upTo = Math.min(upTo, id + n - 1)
      const lines = new Map<string, string>()
      for (const { id, n } of blocksBefore(upTo)) lines.set(keyOf(id, n), lineOf(id, n)!)
      settled.set(chatId, { summaries, version, upTo, at: messages[upTo - 1]?.at, lines })
      return pending
    },
    forget(chatId: string) {
      settled.delete(chatId)
    },
  }
}

function itemInput(messages: MemoryMessage[], lineOf: LineOf, { id, n }: Block) {
  const key = keyOf(id, n)
  if (n > 1) {
    const half = n / 2
    const halves = `${id}+${half}|${lineOf(id, half)}\n${id + half}+${half}|${lineOf(id + half, half)}`
    return `<item key="${key}" max_chars="${lineMaxChars(n)}">\n${halves}\n</item>`
  }
  const { kind, text } = messages[id]!
  const headChars = Math.floor((LEAF_INPUT_MAX_CHARS * 2) / 3)
  const body =
    text.length > LEAF_INPUT_MAX_CHARS
      ? `${headOf(text, headChars)}\n… [${text.length - LEAF_INPUT_MAX_CHARS} chars cut] …\n` +
        endOf(text, LEAF_INPUT_MAX_CHARS - headChars)
      : text
  // The conversation message before it: tool calls between are no context for a summary of the conversation.
  let before = id - 1
  while (before >= 0 && !isConversation(messages[before]!.kind)) before--
  const previous = messages[before]
  const context = previous
    ? `(previous: ${previous.kind}: ${headOf(oneLine(previous.text), PREVIOUS_PREVIEW_CHARS)})\n`
    : ''
  return `<item key="${key}" kind="${kind}" max_chars="${lineMaxChars(1)}">\n${context}${escapeTag(body, 'item')}\n</item>`
}

// The summaries in a reply, by key. A reply with stray quotes in a text (common in chats about code) is repaired; one
// that still won't parse is read entry by entry, for the keys that were sent. Undefined when nothing can be read.
export function parseReply(reply: string, keys: readonly string[] = []) {
  const clean = (text: string) => oneLine(text.replace(/\b\d+\+\d+\|/g, ''))
  const lines = new Map<string, string>()
  const { summaries } = parseLooseJson(reply) ?? {}
  if (Array.isArray(summaries)) {
    for (const entry of summaries) {
      const { key, text } = (entry ?? {}) as { key?: unknown; text?: unknown }
      const line = typeof text === 'string' ? clean(text) : ''
      if (typeof key === 'string' && line && (!keys.length || keys.includes(key))) lines.set(key, line)
    }
    return lines
  }
  for (const [key, text] of scanSummaries(reply, keys)) {
    const line = clean(text)
    if (line) lines.set(key, line)
  }
  return lines.size ? lines : undefined
}

type CompactorChat = { messages: MemoryMessage[]; summaries: Summaries }

export function openCompactor(options: {
  chat(chatId: string): CompactorChat | undefined
  complete(request: CompletionRequest): Promise<string>
  // The summarizer's instructions as the user left them (the prompt "summarizer-tree"), else COMPACTOR_INSTRUCTIONS.
  system?(): string
  onFailure?(reason: string): void
  // Resolves once Kothar is back online (host.whenOnline): calls made offline wait for it, with no warning.
  whenOnline?(): Promise<void>
  // How many calls run at once (the setting "Summaries at once"); 1 when absent. A chat with more ready items than
  // one batch takes more than one of them, once every other chat with work has one.
  limit?(): number
  debounceMs?: number
  retryBaseMs?: number
  retryMaxMs?: number
  minChars?: number
  now?(): number
  timers?: Timers
}) {
  const minChars = options.minChars ?? COMPACT_MIN_CHARS
  // A chat's batch size, when below BATCH_MAX_ITEMS. A failed call halves it, down to one item; each success grows it
  // back by a quarter (at least one), so a chat whose batches are too big doesn't jump straight back to failing.
  const batchMaxItems = new Map<string, number>()
  // Chats whose last call failed: they take one call at a time until one works.
  const failingChats = new Set<string>()
  // mark: how many calls had succeeded at the item's first failed try, then at its last try alone. timeouts: how many
  // times it ran out its time awake, sent alone.
  const items = new Map<string, { tries: number; mark: number; alone: boolean; timeouts?: number }>()
  let successes = 0
  // Each chat's items in a call that hasn't committed yet, so its next call takes the items after them. A ready item
  // never waits on another ready one (pendingOf lists a block only once both its halves are written), so calls on
  // disjoint items can run at once; their commits each add to the same Summaries, one after the other.
  const inFlight = new Map<string, Set<string>>()
  // Each chat's pending blocks, scanned only past what's already summarized; and its conversation's size so far, the
  // count kept up to the last message read (its time, to tell a chat that changed under it, which is counted again).
  const scan = openPendingScan()
  const sizes = new Map<string, { upTo: number; at?: string; chars: number }>()
  const charsOf = (chatId: string, messages: readonly MemoryMessage[]) => {
    let size = sizes.get(chatId)
    if (!size || size.upTo > messages.length || (size.upTo > 0 && messages[size.upTo - 1]!.at !== size.at)) size = { upTo: 0, chars: 0 }
    let chars = size.chars
    for (let id = size.upTo; id < messages.length; id++) if (isConversation(messages[id]!.kind)) chars += messages[id]!.text.length
    sizes.set(chatId, { upTo: messages.length, at: messages.at(-1)?.at, chars })
    return chars
  }

  const queue = openJobQueue({
    onFailure: options.onFailure,
    whenOnline: options.whenOnline,
    limit: options.limit,
    perChat: options.limit,
    debounceMs: options.debounceMs ?? COMPACT_DEBOUNCE_MS,
    retryBaseMs: options.retryBaseMs ?? RETRY_BASE_MS,
    retryMaxMs: options.retryMaxMs ?? RETRY_MAX_MS,
    now: options.now,
    timers: options.timers,
    find(chatId) {
      const chat = options.chat(chatId)
      // Only the conversation is ever summarized or sent, so only it counts toward the size that starts summaries.
      const chars = chat ? charsOf(chatId, chat.messages) : 0
      const pending = chat && chars > minChars ? scan.pending(chatId, chat.messages, chat.summaries) : []
      const failedAlone = (block: Block) => items.get(`${chatId}:${keyOf(block.id, block.n)}`)?.alone === true
      const sent = inFlight.get(chatId)
      // A chat whose calls are failing takes one at a time, while its batches shrink. A batch split for running out of
      // time isn't a failure: both halves go at once.
      if (sent?.size && failingChats.has(chatId)) return undefined
      const ready = pending.filter((b) => !sent?.has(keyOf(b.id, b.n)))
      if (!chat || !ready.length) return undefined
      return { ...chat, pending: [...ready.filter((b) => !failedAlone(b)), ...ready.filter(failedAlone)] }
    },
    async work(chatId, { messages, summaries, pending }) {
      const lineOf = lineReader(messages, summaries)
      const batch: (Block & { input: string })[] = []
      let promptChars = 0
      for (const block of pending.slice(0, batchMaxItems.get(chatId) ?? BATCH_MAX_ITEMS)) {
        const input = itemInput(messages, lineOf, block)
        if (batch.length && promptChars + 2 + input.length > BATCH_MAX_INPUT_CHARS) break
        promptChars += (batch.length ? 2 : 0) + input.length
        batch.push({ ...block, input })
      }
      const sent = inFlight.get(chatId) ?? new Set<string>()
      inFlight.set(chatId, sent)
      for (const { id, n } of batch) sent.add(keyOf(id, n))
      let lines: Map<string, string> | undefined
      let reason = ''
      // No schema: asked for one, Claude Code answers in two turns (the reply, then the schema's tool call), which
      // doubles the time; the instructions ask for JSON, and parseReply takes it from plain text.
      const called = await callModel(options.complete, {
        system: options.system?.() ?? COMPACTOR_INSTRUCTIONS,
        prompt: batch.map((item) => item.input).join('\n\n'),
        chatId,
      })
      const timedOut = called.kind === 'failed' && called.timedOut
      if (called.kind === 'failed') reason = called.reason
      if (called.kind === 'reply') {
        lines = parseReply(
          called.text,
          batch.map(({ id, n }) => keyOf(id, n)),
        )
        if (!lines) reason = `the reply wasn't JSON (${clip(oneLine(called.text), 200) || 'empty'})`
      }

      return (): JobOutcome => {
        for (const { id, n } of batch) sent.delete(keyOf(id, n))
        if (!sent.size) inFlight.delete(chatId)
        // Slept through or offline: nothing failed, and the batch isn't split; it runs again as it was.
        const wait = waitOf(called)
        if (wait) return wait
        // Too big to finish in time: split it, and send both halves now.
        if (timedOut && batch.length > 1) {
          batchMaxItems.set(chatId, Math.floor(batch.length / 2))
          return 'again'
        }
        if (lines) successes++
        const written: Summary[] = []
        for (const { id, n } of batch) {
          const itemKey = `${chatId}:${keyOf(id, n)}`
          const at = messages[id + n - 1]!.at
          const line = lines?.get(keyOf(id, n))
          if (line !== undefined) {
            items.delete(itemKey)
            const kind = n === 1 ? messages[id]!.kind : undefined
            const tagged = kind && !line.startsWith(`${kind}:`) ? `${kind}: ${line}` : line
            written.push({ id, n, text: clip(tagged, lineMaxChars(n) * SUMMARY_CLIP_FACTOR), at })
            continue
          }
          // A failed call counts against one item only when it was sent alone and the engine has worked since its
          // last try, so an outage never turns items into fallbacks.
          const item = items.get(itemKey)
          const alone = lines === undefined && batch.length === 1
          const counts = lines !== undefined || (alone && item !== undefined && successes > item.mark)
          const tries = (item?.tries ?? 0) + (counts ? 1 : 0)
          if (tries < ITEM_MAX_ATTEMPTS) {
            const mark = alone || !item ? successes : item.mark
            items.set(itemKey, { ...item, tries, mark, alone: alone || item?.alone === true })
            continue
          }
          items.delete(itemKey)
          written.push({ id, n, text: fallbackLine(messages, lineOf, { id, n }), at })
        }
        try {
          summaries.add(written)
        } catch {
          return 'drop'
        }
        if (lines && written.length) {
          failingChats.delete(chatId)
          const size = batchMaxItems.get(chatId)
          if (size !== undefined) {
            const grown = size + Math.max(1, Math.ceil(size / 4))
            if (grown >= BATCH_MAX_ITEMS) batchMaxItems.delete(chatId)
            else batchMaxItems.set(chatId, grown)
          }
          return 'done'
        }
        failingChats.add(chatId)
        batchMaxItems.set(chatId, Math.max(1, Math.floor(batch.length / 2)))
        // One item alone that ran out its time awake: retried quietly once, reported if it does it again.
        if (timedOut) {
          const itemKey = `${chatId}:${keyOf(batch[0]!.id, batch[0]!.n)}`
          const item = items.get(itemKey)
          const timeouts = (item?.timeouts ?? 0) + 1
          if (item) items.set(itemKey, { ...item, timeouts })
          return { failed: reason, quiet: timeouts < ITEM_TIMEOUTS_REPORTED }
        }
        return { failed: reason || 'the model left every item out' }
      }
    },
  })
  return {
    ...queue,
    // A removed chat's caches go with it.
    forget(chatId: string) {
      scan.forget(chatId)
      sizes.delete(chatId)
      queue.forget(chatId)
    },
  }
}
