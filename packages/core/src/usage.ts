// Usage: the tokens and cost engines report, kept as plain files. Each chat's reports go in usage.jsonl in its folder,
// one JSON line each (UsageRecord): a turn's model calls (turn.usage, source 'turn') and the one-shot calls made for it
// (host.complete with its chatId, source 'complete'). A one-shot call no chat asked for goes in the garage's own
// usage.jsonl. The file stays when messages are deleted or forgotten (the calls were made all the same). A worker's
// folder goes once it has reported, so its records move to its lead's file first (carried: chatId names the worker),
// and the space's total keeps them (a file that can't be read moves whole, into usage-kept/, and counts once it reads);
// a deleted space takes its file with it.
import { appendFileSync, mkdirSync, readdirSync, renameSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { ChatDetail, ChatUsage, Usage, UsageRecord, UsageTotals } from '@kothar/extension-api'
import { readSavedText } from './damaged-file.ts'
import { saysMissing } from './fs-errors.ts'
import type { CoreMessage } from './shared.ts'

export const USAGE_FILE = 'usage.jsonl'
// Removed subagents' usage files that couldn't be read or added to the chat's own then, each as <chat id>.jsonl, and
// their own usage-kept that couldn't be listed, as <chat id>/.
export const USAGE_KEPT_DIR = 'usage-kept'

const FIELDS = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'costUsd'] as const

export const emptyTotals = (): UsageTotals => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: 0,
  turns: 0,
  calls: 0,
  unpriced: 0,
})

const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined)

/**
 * The usage an engine reported, kept to what Kothar stores: numbers that are finite and above 0 (an engine's zeros and
 * nonsense left out), and a model id. Undefined when nothing is left, so a turn that used nothing records nothing.
 */
export function cleanUsage(usage: Usage | undefined): Usage | undefined {
  if (!usage || typeof usage !== 'object') return undefined
  const clean: Usage = {}
  for (const field of FIELDS) {
    const value = count(usage[field])
    if (value !== undefined) clean[field] = field === 'costUsd' ? value : Math.round(value)
  }
  if (!FIELDS.some((field) => clean[field] !== undefined)) return undefined
  if (typeof usage.model === 'string' && usage.model) clean.model = usage.model
  return clean
}

/** Adds one record to totals, in place, and returns them. */
export function addUsage(totals: UsageTotals, record: Usage & { source?: UsageRecord['source'] }): UsageTotals {
  for (const field of FIELDS) totals[field] += count(record[field]) ?? 0
  if (record.source === 'complete') totals.calls += 1
  else totals.turns += 1
  const tokens = (record.inputTokens ?? 0) + (record.outputTokens ?? 0) + (record.cacheReadTokens ?? 0) + (record.cacheWriteTokens ?? 0)
  if (record.costUsd === undefined && tokens > 0) totals.unpriced += 1
  return totals
}

/** Totals added together, into a new one. */
function sumTotals(all: readonly (UsageTotals | undefined)[]): UsageTotals {
  const sum = emptyTotals()
  for (const totals of all) {
    if (!totals) continue
    for (const key of Object.keys(sum) as (keyof UsageTotals)[]) sum[key] += totals[key]
  }
  return sum
}

// A chat's usage files: its own, and its removed subagents' that were kept whole.
const usageFiles = (dir: string): string[] => [join(dir, USAGE_FILE), ...keptIn(join(dir, USAGE_KEPT_DIR))]

// The files in a usage-kept folder and the folders in it. One that can't be listed just now stands for what it holds: it
// reads as a file that can't be read, so it has no records yet, and is moved whole.
function keptIn(folder: string): string[] {
  try {
    const entries = readdirSync(folder, { withFileTypes: true }).toSorted((a, b) => (a.name < b.name ? -1 : 1))
    return entries.flatMap((entry) => (entry.isDirectory() ? keptIn(join(folder, entry.name)) : [join(folder, entry.name)]))
  } catch (error) {
    return saysMissing(error) ? [] : [folder]
  }
}

/** The records in dir's usage files, oldest first in each; one that's missing or can't be read just now has none. */
export const readUsage = (dir: string): UsageRecord[] => usageFiles(dir).flatMap((file) => recordsIn(file) ?? [])

// A usage file's records; a line that isn't one is skipped, a missing file is none. Undefined when it can't be read.
function recordsIn(file: string): UsageRecord[] | undefined {
  const saved = readSavedText(file)
  if (saved.is === 'unreadable') return undefined
  const text = saved.is === 'read' ? saved.text : ''
  const records: UsageRecord[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const parsed = JSON.parse(line) as UsageRecord
      if (parsed && typeof parsed === 'object' && typeof parsed.at === 'string') records.push(parsed)
    } catch {
      // A line cut short by a crash.
    }
  }
  return records
}

/**
 * The totals of dir's usage.jsonl, the chat chatId's own (own) apart from those of its workers that have been removed
 * (carried).
 */
export function totalsOf(dir: string, chatId: string) {
  const own = emptyTotals()
  const carried = emptyTotals()
  for (const record of readUsage(dir)) addUsage(record.chatId === undefined || record.chatId === chatId ? own : carried, record)
  return { own, carried }
}

/**
 * Adds every record in each of `from`'s usage files to `to`'s, as they are, and returns them. A file that can't be read,
 * or added, moves whole into `to`'s usage-kept, since its folder goes next. Never throws: a subagent can always go.
 */
function carryUsage(from: readonly string[], to: string) {
  return from.flatMap(usageFiles).flatMap((file) => {
    const records = recordsIn(file)
    if (records && !records.length) return []
    try {
      if (records) {
        try {
          appendFileSync(join(to, USAGE_FILE), records.map((record) => JSON.stringify(record) + '\n').join(''))
          return records
        } catch {
          // Kept whole, below.
        }
      }
      const kept = join(to, USAGE_KEPT_DIR)
      mkdirSync(kept, { recursive: true })
      renameSync(file, join(kept, keptName(file)))
    } catch (error) {
      console.error('Kothar could not keep a subagent’s usage:', error)
    }
    return records ?? []
  })
}

// What a file, or a folder that can't be listed, is called in usage-kept: a chat's own take its id.
function keptName(file: string) {
  const name = basename(file)
  const chatId = basename(dirname(file))
  return name === USAGE_FILE ? `${chatId}.jsonl` : name === USAGE_KEPT_DIR ? chatId : name
}

/** Adds one record to dir's usage.jsonl. */
const appendUsage = (dir: string, record: UsageRecord) =>
  appendFileSync(join(dir, USAGE_FILE), JSON.stringify(record) + '\n')

/**
 * Adds up usage the engine reports per model and per call, for adapters: each entry's fields read through `read` and
 * summed per model, so an engine that reports each model call (pi's messages) or each model (Claude Code's per-model
 * usage) sends one turn.usage per model.
 */
export function usageByModel<T>(items: Iterable<[model: string | undefined, item: T]>, read: (item: T) => Usage): Usage[] {
  const by = new Map<string, Usage>()
  for (const [model, item] of items) {
    const usage = cleanUsage(read(item))
    if (!usage) continue
    const key = model ?? ''
    const sum = by.get(key) ?? (model ? { model } : {})
    for (const field of FIELDS) {
      const value = usage[field]
      if (value !== undefined) sum[field] = (sum[field] ?? 0) + value
    }
    by.set(key, sum)
  }
  return [...by.values()]
}

const short = (n: number) => (n >= 1000 ? `${Number((n / 1000).toFixed(n >= 10_000 ? 0 : 1))}k` : String(n))

/** What one-shot calls used, for an Activity line: ", 1.2k tokens, $0.0021", or nothing when none was reported. */
export function usedText(used: readonly Usage[]) {
  const totals = used.map((usage) => cleanUsage(usage)).filter((u) => u !== undefined).reduce(addUsage, emptyTotals())
  const tokens = totals.inputTokens + totals.outputTokens + totals.cacheReadTokens + totals.cacheWriteTokens
  if (!tokens && !totals.costUsd) return ''
  return `, ${short(tokens)} tokens${totals.costUsd ? `, $${Number(totals.costUsd.toPrecision(2))}` : ''}`
}

// The part of a chat the bookkeeping below reads: its folder, its id and the totals it keeps once read.
type UsageChat = { dir: string; info: { id: string }; usage?: { own: UsageTotals; carried: UsageTotals } }

export type UsageDeps<C extends UsageChat> = {
  garage: string
  now: () => Date
  // Whether chat is still one of the core's chats (not removed since a call began).
  current: (chat: C) => boolean
  parentOf: (chat: C) => C | undefined
  chainOf: (chat: C) => C[]
  familyOf: (chat: C) => C[]
  broadcast: (message: CoreMessage) => void
  // Whether Kothar is quitting: extensions aren't told then.
  quitting: () => boolean
  detailOf: (chat: C) => ChatDetail
  // Hands a saved report to the extensions that watch (onUsage).
  notify: (report: UsageReport) => void
}

type UsageReport = { usage: UsageRecord; chat?: ChatDetail }

/** The core's usage bookkeeping: each chat's totals, read from its usage.jsonl once and kept up to date as reports come in. */
export function openUsage<C extends UsageChat>(deps: UsageDeps<C>) {
  const { garage, now, current, parentOf, chainOf, familyOf, broadcast, quitting, detailOf, notify } = deps

  const usageOf = (chat: C) => (chat.usage ??= totalsOf(chat.dir, chat.info.id))
  // Saves what an engine reported, tells the UI the chat's new totals and the extensions that watch (onUsage). chat
  // absent: a one-shot call no chat asked for, kept in the garage's usage.jsonl.
  const recordUsage = (chat: C | undefined, reported: Usage, meta: Pick<UsageRecord, 'engine' | 'source' | 'turn' | 'extension'>) => {
    const usage = cleanUsage(reported)
    if (!usage) return
    // A chat removed since the call began (a discarded worker): its folder and totals are gone, so the report is dropped
    // rather than written into a folder that's no longer there, or handed to extensions that can't reach the chat.
    if (chat && !current(chat)) return
    const record: UsageRecord = {
      at: now().toISOString(),
      ...(chat && { chatId: chat.info.id }),
      ...Object.fromEntries(Object.entries(meta).filter(([, value]) => value !== undefined)),
      ...usage,
    } as UsageRecord
    // Read before the file grows, or the new record would count twice.
    const totals = chat && usageOf(chat)
    try {
      appendUsage(chat?.dir ?? garage, record)
    } catch (error) {
      console.error('Kothar could not save usage:', error)
      return
    }
    if (chat && totals) {
      addUsage(totals.own, record)
      broadcast({ type: 'chat.usage', chatId: chat.info.id, usage: { ...totals.own } })
    }
    if (quitting()) return
    notify({ usage: record, ...(chat && { chat: detailOf(chat) }) })
  }
  // A chat's usage, its workers' (running and removed) and its space's: the top chat and every chat below it.
  const chatUsage = (chat: C): ChatUsage => {
    const everything = (c: C) => [usageOf(c).own, usageOf(c).carried]
    return {
      chat: { ...usageOf(chat).own },
      workers: sumTotals([usageOf(chat).carried, ...familyOf(chat).slice(1).flatMap(everything)]),
      space: sumTotals(familyOf(chainOf(chat)[0] ?? chat).flatMap(everything)),
    }
  }
  // A worker's folder is about to go (removeChats): its usage, and that of any chat below it, moves to the chat above, so
  // the space's total keeps it.
  const keepUsage = (family: C[]) => {
    const parent = family[0] && parentOf(family[0])
    if (!parent || family.includes(parent)) return
    try {
      const totals = usageOf(parent)
      const moved = carryUsage(family.map((c) => c.dir), parent.dir)
      if (!moved.length) return
      for (const record of moved) addUsage(totals.carried, record)
      broadcast({ type: 'chat.usage', chatId: parent.info.id, usage: { ...totals.own }, workers: { ...totals.carried } })
    } catch (error) {
      console.error('Kothar could not keep a subagent’s usage:', error)
    }
  }
  return { usageOf, recordUsage, chatUsage, keepUsage }
}
