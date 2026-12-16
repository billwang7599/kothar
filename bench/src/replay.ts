// npm run replay [-- --out results/replay] [--record] [--only <chat>] [--summaries-out <dir>]
//
// The deterministic comparison: no model in the loop. For every turn of each frozen conversation it works out what
// each side would send the model:
//   - Claude Code (plain): one long session carrying the whole history, tool calls and output included; when the
//     history passes a fixed token threshold it is replaced by a compaction summary (recorded once, replayed).
//   - Kothar: a fresh session per message, laid out as Kothar's own code lays it out (memory instructions and any
//     part of the memory view Kothar puts in the instructions, then the prompt), summaries recorded once and replayed,
//     plus that turn's tool calls.
// Each model call in a turn (one per tool call, plus one) is a request of content blocks: the fixed parts both sides
// send (fixtures/fixed-prefix.json), then the conversation. src/cache-model.ts prices it the way Anthropic's prompt
// cache does: what an earlier request marked and this one repeats byte for byte is read, the rest up to its last mark
// written. Recall: for each planted fact, at the turn that asks for it, is it in what is sent, or (Kothar) reachable by
// zoom?
// Running it twice gives byte-identical output (test/determinism.test.ts).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { countTokens } from '@anthropic-ai/tokenizer'
import { costOf, markLastTwo, openPromptCache, PRICES, type Block, type CallTokens, type Ttl } from './cache-model.ts'
import { kotharVersion, loadMemory, type KotharMemory, type MemoryMessage } from './kothar.ts'
import { MissingCall, openModelCache, type CachedCall } from './model-cache.ts'
import { FIXTURES, fixtureUrl, type FixtureEntry, type FixtureName } from './record-fixture.ts'
import { type Fact } from './scenario.ts'
import { kotharAnswer, plainAnswer, type Answer } from './answer.ts'
import { answersByLetter, gradeAnswer, HARD_FACTS, type Grade } from './hardrecall.ts'

export const TOKENIZER = '@anthropic-ai/tokenizer 0.0.4 (Anthropic’s published Claude tokenizer; approximate for current models)'
// The model both sides run, which also writes Claude Code's compaction summary (Claude Code compacts with the session's
// model).
export const MODEL = 'claude-sonnet-5-5'
// Claude Code's auto-compaction: about 167k tokens on a 200k window (the window less its summary buffer). The
// conversations here never reach it, so a lower, fixed threshold shows what compaction does too.
export const THRESHOLDS = { real: 167_000, low: 40_000 } as const

// Claude Code's own compaction prompt isn't public API; this asks for the same kind of summary.
export const COMPACT_SYSTEM = `You compact a coding agent's conversation so the session can continue in a smaller context. \
Write a detailed summary of the conversation so far: the user's requests and intent, every decision, preference, \
name, number, identifier and piece of context the user gave (even ones not used yet), the files and functions \
changed and why, errors and fixes, commands that matter, and what is pending. Plain text, no preamble.`
export const COMPACTED_PREFIX = 'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.\n\n'

type Segment = string

const tokenMemo = new Map<string, number>()
export const tokensOf = (text: string) => {
  let n = tokenMemo.get(text)
  if (n === undefined) tokenMemo.set(text, (n = countTokens(text)))
  return n
}
const sum = (segments: Segment[]) => segments.reduce((total, s) => total + tokensOf(s), 0)

export const toolUse = (e: Extract<FixtureEntry, { type: 'tool.started' }>) => `[tool_use ${e.name}] ${JSON.stringify(e.input)}`
export const toolResult = (e: Extract<FixtureEntry, { type: 'tool.completed' }>) => `[tool_result] ${e.output}`
const matches = (fact: Fact, text: string) => fact.match.every((re) => re.test(text))

export type TurnRow = {
  fixture: FixtureName
  arm: string
  turn: number
  calls: number
  contextTokens: number
  sentTokens: number
  uncached: number
  cacheRead: number
  cacheWrite: number
  write5m: number
  write1h: number
  // US$ for the turn's input side (output is the same frozen replies on both sides, so it's left out).
  costUsd: number
  // Memory upkeep after the turn's own calls: Kothar's background summaries, plain Claude Code's compaction (tokens in,
  // and US$ with output, which differs between the sides here).
  upkeepTokens: number
  upkeepUsd: number
  factsPlanted: number
  factsCarried: number
  compacted?: true
}
export type RecallRow = { fixture: FixtureName; arm: string; fact: string; turn: number; found: 'context' | 'zoom' | 'lost' }
// The hard-recall chat's graded answers: one row per side and fact (src/hardrecall.ts GRADING).
export type AnswerRow = { fixture: FixtureName; arm: string; fact: string; grade: Grade; found: RecallRow['found']; answer: string }
export type AnswerCalls = { fixture: FixtureName; arm: string; calls: number; zooms: string[]; inputTokens: number; outputTokens: number; costUsd: number; reply: string }
export type SummaryRow = { fixture: FixtureName; arm: string; calls: number; model: string; inputTokens: number; outputTokens: number; costUsd: number }

function turnsOf(entries: FixtureEntry[]) {
  const turns: FixtureEntry[][] = []
  for (const entry of entries) (turns[entry.turn] ??= []).push(entry)
  return turns
}

const plantedBy = (facts: Fact[], turn: number) => facts.filter((fact) => fact.turn < turn)

// The fixed parts of each request (fixtures/fixed-prefix.json), as blocks with stand-in text: only their size and
// whether they repeat matter. head: tools and first system blocks; system: the last system block.
const FIXED = JSON.parse(readFileSync(new URL('../fixtures/fixed-prefix.json', import.meta.url), 'utf8')) as {
  head: number
  plain: { system: number; reminder: number; env: number }
  kotharSide: { system: number; reminder: number; env: number }
}
const fixedBlock = (key: string, tokens: number, mark?: Ttl): Block => ({ key: `[fixed ${key}]`, tokens, ...(mark && { mark }) })
const textBlock = (text: string): Block => ({ key: text, tokens: tokensOf(text) })
// Plain Claude Code marks everything 1 hour on a subscription (its default).
const PLAIN_TTL: Ttl = '1h'

type TurnTotals = Pick<TurnRow, 'calls' | 'sentTokens' | 'uncached' | 'cacheRead' | 'cacheWrite' | 'write5m' | 'write1h' | 'costUsd'>
const emptyTotals = (): TurnTotals => ({ calls: 0, sentTokens: 0, uncached: 0, cacheRead: 0, cacheWrite: 0, write5m: 0, write1h: 0, costUsd: 0 })
function addCall(row: TurnTotals, t: CallTokens) {
  row.calls++
  row.sentTokens += t.total
  row.uncached += t.uncached
  row.cacheRead += t.read
  row.cacheWrite += t.write5m + t.write1h
  row.write5m += t.write5m
  row.write1h += t.write1h
  row.costUsd += costOf(t)
}

/** Plain Claude Code: one session, compacted when the history passes threshold. */
async function claudeCodeArm(fixture: FixtureName, entries: FixtureEntry[], threshold: number, cache: ReturnType<typeof openModelCache>) {
  const arm = `claude-code@${threshold / 1000}k`
  const rows: TurnRow[] = []
  const recall: RecallRow[] = []
  const summaryCalls: CachedCall[] = []
  const { facts } = FIXTURES[fixture]
  const recallTurn = FIXTURES[fixture].recallTurns()
  const promptCache = openPromptCache()
  // [head][system][reminder][first user message][environment][the rest of the history]: Claude Code adds the reminder
  // and the environment once, around the session's first message (and again around a compaction summary).
  const head = [fixedBlock('head', FIXED.head, '1h'), fixedBlock('plain system', FIXED.plain.system, '1h'), fixedBlock('plain reminder', FIXED.plain.reminder)]
  const env = fixedBlock('plain env', FIXED.plain.env)
  const requestOf = (context: Segment[]) =>
    markLastTwo([...head, ...context.flatMap((segment, i) => (i === 0 ? [textBlock(segment), env] : [textBlock(segment)]))], head.length, PLAIN_TTL)
  let history: Segment[] = []
  // The same history with roles marked, for the hard-recall answer only (the compaction calls keep their recorded
  // prompts).
  let labelled: Segment[] = []
  let answer: ReturnType<typeof graded> | undefined
  for (const [t, turn] of turnsOf(entries).entries()) {
    const user = turn[0] as Extract<FixtureEntry, { type: 'user.message' }>
    let compacted = false
    let upkeepTokens = 0
    let upkeepUsd = 0
    if (sum([...history, user.text]) > threshold) {
      const { reply, ...call } = await cache.call({ model: MODEL, system: COMPACT_SYSTEM, prompt: history.join('\n\n') })
      // The summary's text was recorded as a one-shot call, but Claude Code compacts inside the session: the same tools
      // and system, the whole history (read from the cache), then its compaction request. So it's priced as one more
      // call on the session's cache, plus the summary's output.
      const t = promptCache.call(requestOf([...history, COMPACT_SYSTEM]))
      upkeepTokens = t.total
      upkeepUsd = costOf(t) + (call.usage.outputTokens * PRICES.output) / 1e6
      summaryCalls.push({ reply, ...call, usage: { inputTokens: t.uncached, cacheReadTokens: t.read, cacheWriteTokens: t.write5m + t.write1h, outputTokens: call.usage.outputTokens, costUsd: upkeepUsd } })
      history = [COMPACTED_PREFIX + reply]
      labelled = [`[summary] ${COMPACTED_PREFIX}${reply}`]
      compacted = true
    }
    const labelledStart = [...labelled, `[user] ${user.text}`]
    let context = [...history, user.text]
    const start = context
    const row = emptyTotals()
    const send = () => addCall(row, promptCache.call(requestOf(context)))
    send()
    for (const entry of turn.slice(1)) {
      if (entry.type === 'tool.started') context = [...context, toolUse(entry)]
      if (entry.type === 'tool.completed') {
        context = [...context, toolResult(entry)]
        send()
      }
      if (entry.type === 'text.completed') context = [...context, entry.text]
    }
    history = context
    labelled = [...labelledStart, ...turn.slice(1).flatMap((e) => (e.type === 'tool.started' ? [toolUse(e)] : e.type === 'tool.completed' ? [toolResult(e)] : e.type === 'text.completed' ? [`[assistant] ${e.text}`] : []))]
    const text = start.join('\n\n')
    const planted = plantedBy(facts, t)
    rows.push({ fixture, arm, turn: t, ...row, upkeepTokens, upkeepUsd, contextTokens: sum(start), factsPlanted: planted.length, factsCarried: planted.filter((f) => matches(f, text)).length, ...(compacted && { compacted: true as const }) })
    for (const fact of facts.filter((f) => recallTurn[f.id] === t)) {
      recall.push({ fixture, arm, fact: fact.id, turn: t, found: matches(fact, text) ? 'context' : 'lost' })
    }
    if (fixture === 'hardrecall' && Object.values(recallTurn).includes(t)) answer = graded(fixture, arm, await plainAnswer(cache, MODEL, labelledStart, ANSWER_RUNS.plain), recall)
  }
  return { rows, recall, summaries: summaryRow(fixture, arm, summaryCalls), answer }
}

function graded(fixture: FixtureName, arm: string, answer: Answer, recall: RecallRow[]) {
  const byLetter = answersByLetter(answer.reply)
  const rows: AnswerRow[] = HARD_FACTS.map((fact, i) => {
    const text = byLetter[String.fromCharCode(97 + i)] ?? ''
    return { fixture, arm, fact: fact.id, grade: gradeAnswer(fact, text), found: recall.find((r) => r.fact === fact.id)!.found, answer: text.trim() }
  })
  const calls: AnswerCalls = {
    fixture, arm, calls: answer.calls.length, zooms: answer.zooms,
    inputTokens: answer.calls.reduce((s, c) => s + c.usage.inputTokens + c.usage.cacheReadTokens + c.usage.cacheWriteTokens, 0),
    outputTokens: answer.calls.reduce((s, c) => s + c.usage.outputTokens, 0),
    costUsd: answer.calls.reduce((s, c) => s + c.usage.costUsd, 0),
    reply: answer.reply,
  }
  return { rows, calls }
}

function summaryRow(fixture: FixtureName, arm: string, calls: CachedCall[]): SummaryRow {
  const models = [...new Set(calls.map((c) => c.model))].join(', ')
  const input = calls.reduce((s, c) => s + c.usage.inputTokens + c.usage.cacheReadTokens + c.usage.cacheWriteTokens, 0)
  const costUsd = calls.reduce((s, c) => s + c.usage.costUsd, 0)
  return { fixture, arm, calls: calls.length, model: models || '-', inputTokens: input, outputTokens: calls.reduce((s, c) => s + c.usage.outputTokens, 0), costUsd }
}

// Which repeat of the hard-recall answers to use, per side (--answer-run for Kothar, --plain-run for plain Claude
// Code): 0 is the first, as recorded; each other number is a fresh answer to the same question.
export const ANSWER_RUNS = { kothar: 0, plain: 0 }

// --summaries-out: where to save Kothar's summaries (summaries.jsonl as Kothar stores them) at each recall turn, one
// file per chat, to read what they kept. Saved before the answer is asked for, so a run that stops there still has them.
let SUMMARIES_OUT: string | undefined
function dumpSummaries(fixture: FixtureName, stored: string) {
  mkdirSync(SUMMARIES_OUT!, { recursive: true })
  writeFileSync(join(SUMMARIES_OUT!, `${fixture}.summaries.jsonl`), stored)
}

/** Kothar: a fresh session per message, laid out by Kothar's memory code; summaries written between turns. */
// floor: the same sessions with no memory at all (only the new message, nothing in the instructions). Not a real
// setting: a lower bound on what a fresh Claude Code session per message costs, whatever the memory does.
async function kotharArm(fixture: FixtureName, entries: FixtureEntry[], memory: KotharMemory, cache: ReturnType<typeof openModelCache>, floor = false) {
  const arm = floor ? 'kothar-floor' : 'kothar'
  const rows: TurnRow[] = []
  const recall: RecallRow[] = []
  const summaryCalls: CachedCall[] = []
  const { facts } = FIXTURES[fixture]
  const recallTurn = FIXTURES[fixture].recallTurns()
  const promptCache = openPromptCache()
  // Kothar's Claude Code adapter may set its own TTL for the message marks; the system marks stay Claude Code's.
  const messageTtl: Ttl = memory.MESSAGES_CACHE_TTL ?? '1h'
  // Kothar's summary model: the first of its SUMMARY_MODELS that Claude Code offers.
  const summaryModel = memory.SUMMARY_MODELS[0]!
  let stored = ''
  const summaries = memory.openSummaries({ read: () => stored, append: (text) => (stored += text), write: (text) => (stored = text) })
  // What Kothar's memory keeps between turns besides the summaries (the frozen part of the view, if it has one).
  const kept = new Map<string, string>()
  const storage = { read: (name: string) => kept.get(name), write: (name: string, text: string) => void kept.set(name, text), remove: (name: string) => void kept.delete(name) }
  const log: FixtureEntry[] = []
  let messages: MemoryMessage[] = []
  let answer: ReturnType<typeof graded> | undefined
  // A summary that isn't recorded stops the replay. Kothar's compactor treats a failed call as one to retry later, so
  // without this the replay would wait for it forever.
  let missing: (error: unknown) => void = () => {}
  const missed = new Promise<never>((_, reject) => (missing = reject))
  missed.catch(() => {})
  // The real compactor, one call at a time, with no waiting: Kothar's debounce and retries run on timers that fire at once.
  const compactor = memory.openCompactor({
    chat: () => ({ messages, summaries }),
    complete: async ({ system, prompt }) => {
      const call = await cache.call({ model: summaryModel, system, prompt }).catch((error) => {
        if (error instanceof MissingCall) missing(error)
        throw error
      })
      summaryCalls.push(call)
      return call.reply
    },
    limit: () => 1,
    debounceMs: 0,
    retryBaseMs: 0,
    retryMaxMs: 0,
    now: () => 0,
    timers: { set: (run) => setImmediate(run), clear: (handle) => clearImmediate(handle as NodeJS.Immediate) },
  })
  for (const [t, turn] of turnsOf(entries).entries()) {
    const user = turn[0] as Extract<FixtureEntry, { type: 'user.message' }>
    const view = memory.sessionView(messages, summaries, storage)
    // What Kothar appends to its instructions from the view (nothing, before it split the view), and the prompt.
    const extra = floor ? '' : memory.instructionsPart(view)
    const prompt = floor ? user.text : memory.seededPrompt(view, user.text)
    const system: Block = { key: `[fixed kothar system]${extra}`, tokens: FIXED.kotharSide.system + (extra ? tokensOf(`\n\n${extra}`) : 0), mark: '1h' }
    const head = [fixedBlock('head', FIXED.head, '1h'), system, fixedBlock('kothar reminder', FIXED.kotharSide.reminder)]
    const env = fixedBlock('kothar env', FIXED.kotharSide.env)
    let context: Block[] = [textBlock(prompt), env]
    const row = emptyTotals()
    const send = () => addCall(row, promptCache.call(markLastTwo([...head, ...context], head.length, messageTtl)))
    send()
    for (const entry of turn.slice(1)) {
      if (entry.type === 'tool.started') context = [...context, textBlock(toolUse(entry))]
      if (entry.type === 'tool.completed') {
        context = [...context, textBlock(toolResult(entry))]
        send()
      }
    }
    const sent = `${extra}\n\n${prompt}`
    const planted = plantedBy(facts, t)
    const thisRow: TurnRow = { fixture, arm, turn: t, ...row, upkeepTokens: 0, upkeepUsd: 0, contextTokens: sum([extra, prompt]), factsPlanted: planted.length, factsCarried: planted.filter((f) => matches(f, sent)).length }
    rows.push(thisRow)
    for (const fact of facts.filter((f) => recallTurn[f.id] === t)) {
      // Reachable by zoom: the message that planted it, opened whole from the line that covers it.
      // (The hard-recall chat plants some facts in the agent's replies, and reverses some: its latest word counts.)
      const plantedAt = fixture === 'hardrecall' ? messages.findLastIndex((m) => matches(fact, m.text)) : messages.findIndex((m) => m.kind === 'user' && matches(fact, m.text))
      const found = matches(fact, sent) ? 'context' : plantedAt >= 0 && matches(fact, memory.zoom(messages, summaries, plantedAt, 1)) ? 'zoom' : 'lost'
      recall.push({ fixture, arm, fact: fact.id, turn: t, found })
    }
    if (SUMMARIES_OUT && !floor && Object.values(recallTurn).includes(t)) dumpSummaries(fixture, stored)
    if (fixture === 'hardrecall' && !floor && Object.values(recallTurn).includes(t)) answer = graded(fixture, arm, await kotharAnswer(cache, MODEL, memory, extra, prompt, messages, summaries, ANSWER_RUNS.kothar), recall)
    log.push(...turn)
    messages = memory.messagesOf(log)
    const before = summaryCalls.length
    compactor.touch('chat')
    await Promise.race([compactor.whenIdle(), missed]).catch((error) => {
      compactor.close()
      throw error
    })
    // The floor has no memory, so it pays for no summaries (they still run, only so recall can say what zoom reaches).
    if (!floor) {
      for (const call of summaryCalls.slice(before)) {
        thisRow.upkeepTokens += call.usage.inputTokens + call.usage.cacheReadTokens + call.usage.cacheWriteTokens
        thisRow.upkeepUsd += call.usage.costUsd
      }
    }
  }
  compactor.close()
  // The floor has no memory, so it pays for no summaries (they still run, only so recall can say what zoom reaches).
  return { rows, recall, summaries: summaryRow(fixture, arm, floor ? [] : summaryCalls), answer }
}

export async function replay(record = false, estimate = false, floor = false, marathon = false, hardrecall = false, only?: FixtureName) {
  const memory = await loadMemory()
  const cache = openModelCache(new URL('../fixtures/model-calls.json', import.meta.url), record, estimate)
  const rows: TurnRow[] = []
  const recall: RecallRow[] = []
  const summaries: SummaryRow[] = []
  const answers: AnswerRow[] = []
  const answerCalls: AnswerCalls[] = []
  for (const fixture of fixturesOf(marathon, hardrecall).filter((name) => !only || name === only)) {
    const entries: FixtureEntry[] = readFileSync(fixtureUrl(fixture), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    for (const result of [
      await claudeCodeArm(fixture, entries, THRESHOLDS.real, cache),
      // The lowered threshold only shows what compaction does on the shorter sessions; the marathon compacts anyway.
      ...(fixture === 'marathon' || fixture === 'hardrecall' ? [] : [await claudeCodeArm(fixture, entries, THRESHOLDS.low, cache)]),
      await kotharArm(fixture, entries, memory, cache),
      ...(floor ? [await kotharArm(fixture, entries, memory, cache, true)] : []),
    ]) {
      rows.push(...result.rows)
      recall.push(...result.recall)
      summaries.push(result.summaries)
      if (result.answer) {
        answers.push(...result.answer.rows)
        answerCalls.push(result.answer.calls)
      }
    }
  }
  return { rows, recall, summaries, answers, answerCalls, made: cache.made() }
}

const fmt = (n: number) => n.toLocaleString('en-US')
const usd = (n: number) => `$${n.toFixed(n < 1 ? 3 : 2)}`
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2)
}

// The marathon and the hard-recall chat are opt-in: they need their own recorded model calls, and take a while.
const fixturesOf = (marathon: boolean, hardrecall: boolean) =>
  (Object.keys(FIXTURES) as FixtureName[]).filter((name) => (name === 'marathon' ? marathon : name === 'hardrecall' ? hardrecall : true))

const MILESTONES = [7, 25, 38, 100, 278, 500, 1000, 2000]
const PLAIN_ARM = `claude-code@${THRESHOLDS.real / 1000}k`

/** Each arm's running total, everything included (its turns' calls and its memory upkeep), turn by turn. */
export function cumulative(rows: TurnRow[]) {
  let usd = 0
  let tokens = 0
  return rows.map((r) => ({ usd: (usd += r.costUsd + r.upkeepUsd), tokens: (tokens += r.sentTokens + r.upkeepTokens) }))
}

/** The turn from which an arm's running cost stays below plain Claude Code's (1-based: after that many messages). */
export function crossover(arm: TurnRow[], plain: TurnRow[]) {
  const a = cumulative(arm)
  const p = cumulative(plain)
  let from: number | undefined
  for (let i = 0; i < Math.min(a.length, p.length); i++) {
    if (a[i]!.usd < p[i]!.usd) from ??= i + 1
    else from = undefined
  }
  return from
}

function runningTotals(fixtureRows: TurnRow[], turns: number) {
  const arms = [...new Set(fixtureRows.map((r) => r.arm))]
  const at = (fixtureRows[0]?.fixture === 'hardrecall' ? [100, 250] : MILESTONES).filter((n) => n <= turns)
  if (!at.includes(turns)) at.push(turns)
  const plain = fixtureRows.filter((r) => r.arm === PLAIN_ARM)
  const out = ['Running totals after N messages, everything included (each turn\'s calls, plus memory upkeep: Kothar\'s summaries, plain Claude Code\'s compactions). Cost / tokens sent.', '']
  out.push(`| Side | ${at.map((n) => `${fmt(n)} msgs`).join(' | ')} | Cheaper than plain from |`, `|---|${at.map(() => '---|').join('')}---|`)
  for (const arm of arms) {
    const armRows = fixtureRows.filter((r) => r.arm === arm)
    const c = cumulative(armRows)
    const cross = arm === PLAIN_ARM ? '-' : (crossover(armRows, plain) ?? 'never')
    out.push(`| ${arm} | ${at.map((n) => `${usd(c[n - 1]!.usd)} / ${(c[n - 1]!.tokens / 1e6).toFixed(2)}M`).join(' | ')} | ${typeof cross === 'number' ? `message ${fmt(cross)}` : cross} |`)
  }
  return out
}

function recallByFact(recall: RecallRow[]) {
  const arms = [...new Set(recall.map((r) => r.arm))]
  const facts = [...new Set(recall.map((r) => r.fact))]
  const plantedAt = Object.fromEntries(FIXTURES.marathon.facts.map((f) => [f.id, f.turn]))
  const out = ['Recall per fact (in context, by zoom, or lost):', '', `| Fact (planted at) | ${arms.join(' | ')} |`, `|---|${arms.map(() => '---|').join('')}`]
  for (const fact of facts) out.push(`| ${fact} (${plantedAt[fact]}) | ${arms.map((arm) => recall.find((r) => r.arm === arm && r.fact === fact)?.found ?? '-').join(' | ')} |`)
  return out
}

function gradesOf(answers: AnswerRow[], answerCalls: AnswerCalls[]) {
  const arms = [...new Set(answers.map((r) => r.arm))]
  const grades: Grade[] = ['exact', 'partial', 'wrong', 'missing']
  const out = ['Recall graded on each side\'s recorded answer (rubric: GRADING in src/hardrecall.ts, written before any answer was recorded). Kothar\'s "found" says whether the fact was in what it sent, reachable by zoom, or neither.', '']
  out.push(`| Side | ${grades.join(' | ')} | Answer calls (tokens in / out, cost) | Zooms |`, `|---|${grades.map(() => '---|').join('')}---|---|`)
  for (const arm of arms) {
    const c = answerCalls.find((x) => x.arm === arm)!
    out.push(`| ${arm} | ${grades.map((g) => answers.filter((r) => r.arm === arm && r.grade === g).length).join(' | ')} | ${c.calls} (${fmt(c.inputTokens)} / ${fmt(c.outputTokens)}, ${usd(c.costUsd)}) | ${c.zooms.join(', ') || '-'} |`)
  }
  const plantedAt = Object.fromEntries(HARD_FACTS.map((f) => [f.id, `${f.kind}, ${f.plants.map((p) => p.turn).join(' then ')}`]))
  out.push('', `| Fact (kind, planted at) | ${arms.join(' | ')} |`, `|---|${arms.map(() => '---|').join('')}`)
  for (const fact of HARD_FACTS) out.push(`| ${fact.id} (${plantedAt[fact.id]}) | ${arms.map((arm) => { const r = answers.find((x) => x.arm === arm && x.fact === fact.id)!; return `${r.grade} (${r.found})` }).join(' | ')} |`)
  out.push('', 'The answers, per side:', '')
  for (const arm of arms) {
    out.push(`### ${arm}`, '')
    for (const r of answers.filter((x) => x.arm === arm)) out.push(`- **${r.fact}** (${r.grade}): ${r.answer.replaceAll('\n', ' ').replaceAll('|', '\\|') || '(no answer)'}`)
    out.push('')
  }
  return out
}

export function reportOf({ rows, recall, summaries, answers, answerCalls }: Awaited<ReturnType<typeof replay>>, kothar: ReturnType<typeof kotharVersion>) {
  const out: string[] = []
  out.push('# Memory replay: plain Claude Code vs Kothar', '')
  out.push(`- Kothar: ${kothar.version} at ${kothar.commit}${kothar.dirty ? ' (with uncommitted memory changes)' : ''}`)
  out.push(`- Tokens counted with ${TOKENIZER}. Every request includes the fixed parts each side sends (tools, system prompt, Claude Code's reminder and environment: fixtures/fixed-prefix.json).`)
  out.push(`- Compaction thresholds for plain Claude Code: ${fmt(THRESHOLDS.real)} (its real one) and ${fmt(THRESHOLDS.low)} (lowered, to show compaction).`)
  out.push('- Summaries come from fixtures/model-calls.json, recorded once; nothing here called a model.')
  out.push(`- Cost: Claude Sonnet 5.5 input-side prices per million tokens (src/cache-model.ts): input $${PRICES.input}, cache write $${PRICES.write5m} (5 min) or $${PRICES.write1h} (1 hour), cache read $${PRICES.read}. Output is the same frozen replies on both sides, so it's left out. Summary calls are priced as Claude Code reported them when they were recorded. Every message is assumed to come within the cache's lifetime.`, '')
  for (const fixture of [...new Set(rows.map((r) => r.fixture))]) {
    const fixtureRows = rows.filter((r) => r.fixture === fixture)
    const turns = Math.max(...fixtureRows.map((r) => r.turn)) + 1
    out.push(`## ${fixture} conversation (${turns} turns)`, '')
    out.push('| Side | Tokens sent | Uncached | Cache read | Cache write 5m / 1h | Input cost | Summary calls (tokens in / out, cost) | Total cost | Context at turn start: early / middle / late (median) | Compactions | Facts recalled |')
    out.push('|---|---|---|---|---|---|---|---|---|---|---|')
    for (const arm of [...new Set(fixtureRows.map((r) => r.arm))]) {
      const armRows = fixtureRows.filter((r) => r.arm === arm)
      const third = Math.ceil(armRows.length / 3)
      const phase = (i: number) => fmt(median(armRows.slice(i * third, (i + 1) * third).map((r) => r.contextTokens)))
      const total = (key: 'sentTokens' | 'uncached' | 'cacheRead' | 'write5m' | 'write1h') => fmt(armRows.reduce((s, r) => s + r[key], 0))
      const input = armRows.reduce((s, r) => s + r.costUsd, 0)
      const s = summaries.find((x) => x.fixture === fixture && x.arm === arm)!
      const armRecall = recall.filter((r) => r.fixture === fixture && r.arm === arm)
      const inContext = armRecall.filter((r) => r.found === 'context').length
      const byZoom = armRecall.filter((r) => r.found === 'zoom').length
      const recalled = `${inContext}/${armRecall.length} in context${byZoom ? `, ${byZoom} more by zoom` : ''}`
      const summary = s.calls ? `${s.calls} (${fmt(s.inputTokens)} / ${fmt(s.outputTokens)}, ${usd(s.costUsd)})` : '0'
      out.push(`| ${arm} | ${total('sentTokens')} | ${total('uncached')} | ${total('cacheRead')} | ${total('write5m')} / ${total('write1h')} | ${usd(input)} | ${summary} | ${usd(input + s.costUsd)} | ${phase(0)} / ${phase(1)} / ${phase(2)} | ${armRows.filter((r) => r.compacted).length} | ${recalled} |`)
    }
    out.push('')
    const lostRows = recall.filter((r) => r.fixture === fixture && r.found !== 'context')
    if (lostRows.length) out.push(`Not in context at recall: ${lostRows.map((r) => `${r.arm} ${r.fact} (${r.found})`).join(', ')}.`, '')
    out.push(...runningTotals(fixtureRows, turns), '')
    if (fixture === 'marathon') out.push(...recallByFact(recall.filter((r) => r.fixture === fixture)), '')
    if (fixture === 'hardrecall') out.push(...gradesOf(answers.filter((r) => r.fixture === fixture), answerCalls.filter((r) => r.fixture === fixture)))
  }
  return out.join('\n')
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { 'answer-run': { type: 'string', default: '0' }, 'plain-run': { type: 'string', default: '0' }, out: { type: 'string', default: 'results/replay' }, record: { type: 'boolean', default: false }, marathon: { type: 'boolean', default: false }, hardrecall: { type: 'boolean', default: false }, estimate: { type: 'boolean', default: false }, floor: { type: 'boolean', default: false }, only: { type: 'string' }, 'summaries-out': { type: 'string' } } })
  SUMMARIES_OUT = values['summaries-out']
  ANSWER_RUNS.kothar = Number(values['answer-run'])
  ANSWER_RUNS.plain = Number(values['plain-run'])
  const result = await replay(values.record, values.estimate, values.floor, values.marathon, values.hardrecall || values.only === 'hardrecall', values.only as FixtureName | undefined)
  mkdirSync(values.out, { recursive: true })
  writeFileSync(join(values.out, 'turns.jsonl'), result.rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
  writeFileSync(join(values.out, 'recall.jsonl'), result.recall.map((r) => JSON.stringify(r)).join('\n') + '\n')
  writeFileSync(join(values.out, 'summaries.jsonl'), result.summaries.map((r) => JSON.stringify(r)).join('\n') + '\n')
  if (result.answers.length) writeFileSync(join(values.out, 'answers.jsonl'), result.answers.map((r) => JSON.stringify(r)).join('\n') + '\n')
  writeFileSync(join(values.out, 'report.md'), reportOf(result, kotharVersion()) + '\n')
  if (result.made) process.stderr.write(`Recorded ${result.made} new model calls into fixtures/model-calls.json\n`)
  process.stdout.write(readFileSync(join(values.out, 'report.md'), 'utf8'))
}
