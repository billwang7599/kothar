// npm run quality -- [--fake gold|decoy|blank|mixed] [--sides plain,kothar,floor] [--runs 3] [--layout all|thirds|each]
//                    [--estimate] [--verify] [--record [--no-grade]] [--out results/quality]
//
// The quality benchmark (src/quality.ts): at the last turn of the recorded 500-turn hard-recall chat, each side gets
// coding tickets whose right answer depends on decisions made earlier in the chat, and its reply is graded by hidden
// tests (src/quality-grade.ts).
//
// Sides:
//   plain       plain Claude Code at that turn: its compaction summary, then everything since, roles marked (as the
//               hard-recall answer is asked);
//   kothar      Kothar at that turn: its memory view and instructions, with its real zoom, search and date tools;
//   floor       no history at all, only the tickets: what can be guessed from the repo alone. A ticket the floor gets
//               right doesn't measure memory;
//   plain-peak  (opt-in) plain Claude Code at its longest context, the last turn before it compacts, for the
//               long-context angle. Tickets that depend on a fact planted after that turn aren't scored for it.
//
// Model calls:
//   - Building each side's state replays the recorded chat: Kothar's summaries and plain Claude Code's compaction come
//     from fixtures/model-calls.json and are never recorded here (a missing one is an error).
//   - The answers live in fixtures/quality-calls.json, keyed by what was asked and the run number. --fake answers with a
//     scripted stand-in instead (quality/gold, quality/decoy): no model at all. --record is the only way a real call is
//     made, and it refuses to start without QUALITY_PAID=1, RECORD_MAX_TOKENS and RECORD_LEDGER.
//   - --record --no-grade records the answers and grades nothing, so the computer with the Claude login never runs the
//     code a model wrote. Grade afterwards on a throwaway machine by running again without --record: it replays.
//   - --estimate makes no calls: it counts what a paid run would send, calibrated on the recorded hard-recall answers.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { kotharAnswer, plainAnswer, textTools, type Answer } from './answer.ts'
import { HARD_FACTS } from './hardrecall.ts'
import { kotharVersion, loadMemory, type KotharMemory, type MemoryMessage } from './kothar.ts'
import { openModelCache, type CachedCall, type CallRequest } from './model-cache.ts'
import { gradeReply, type TaskGrade } from './quality-grade.ts'
import { bundlesOf, MEMORY_TASKS, sandboxFiles, TASKS, ticketMessage, type Layout, type Task } from './quality.ts'
import { fixtureUrl, type FixtureEntry } from './record-fixture.ts'
import { COMPACT_SYSTEM, COMPACTED_PREFIX, MODEL, THRESHOLDS, tokensOf, toolResult, toolUse } from './replay.ts'

export type Side = 'plain' | 'kothar' | 'floor' | 'plain-peak'
export const SIDES: Side[] = ['plain', 'kothar', 'floor']
export const FLOOR_SYSTEM = 'You are Claude Code, an AI coding agent.'
const QUALITY_CALLS = new URL('../fixtures/quality-calls.json', import.meta.url)
const SUMMARY_CALLS = new URL('../fixtures/model-calls.json', import.meta.url)

type Cache = ReturnType<typeof openModelCache>
type Summaries = Parameters<KotharMemory['zoom']>[1]

function turnsOf(entries: FixtureEntry[]) {
  const turns: FixtureEntry[][] = []
  for (const entry of entries) (turns[entry.turn] ??= []).push(entry)
  return turns
}
const labelledOf = (turn: FixtureEntry[]) =>
  turn.slice(1).flatMap((e) => (e.type === 'tool.started' ? [toolUse(e)] : e.type === 'tool.completed' ? [toolResult(e)] : e.type === 'text.completed' ? [`[assistant] ${e.text}`] : []))

export type State = {
  turn: number
  // The fixture's message at that turn (the hard-recall question), for --verify.
  recallText: string
  plain: { labelled: string[]; history: string[] }
  peak: { turn: number; labelled: string[] }
  kothar: { extra: string; view: ReturnType<KotharMemory['sessionView']>; messages: MemoryMessage[]; summaries: Summaries }
}

/**
 * Both sides as they stand at the start of the chat's last turn, before its message: the same loops the replay runs
 * (src/replay.ts claudeCodeArm and kotharArm), without the pricing. The ticket message is longer than the recall
 * question it stands in for, so the peak is the last turn whose history plus the longest ticket message still fits
 * under plain Claude Code's threshold.
 */
export async function stateAtEnd(memory: KotharMemory, summariesCache: Cache, longestMessage: string): Promise<State> {
  const entries = readFileSync(fixtureUrl('hardrecall'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as FixtureEntry)
  const turns = turnsOf(entries)
  const last = turns.length - 1
  const sum = (segments: string[]) => segments.reduce((n, s) => n + tokensOf(s), 0)
  // Plain Claude Code.
  let history: string[] = []
  let labelled: string[] = []
  let peak = { turn: -1, labelled: [] as string[] }
  let compactedOnce = false
  for (const [t, turn] of turns.entries()) {
    const user = turn[0] as Extract<FixtureEntry, { type: 'user.message' }>
    if (!compactedOnce && sum([...history, longestMessage]) <= THRESHOLDS.real) peak = { turn: t, labelled }
    if (t === last) break
    if (sum([...history, user.text]) > THRESHOLDS.real) {
      const { reply } = await summariesCache.call({ model: MODEL, system: COMPACT_SYSTEM, prompt: history.join('\n\n') })
      history = [COMPACTED_PREFIX + reply]
      labelled = [`[summary] ${COMPACTED_PREFIX}${reply}`]
      compactedOnce = true
    }
    let context = [...history, user.text]
    for (const entry of turn.slice(1)) {
      if (entry.type === 'tool.started') context = [...context, toolUse(entry)]
      if (entry.type === 'tool.completed') context = [...context, toolResult(entry)]
      if (entry.type === 'text.completed') context = [...context, entry.text]
    }
    history = context
    labelled = [...labelled, `[user] ${user.text}`, ...labelledOf(turn)]
  }
  if (sum([...history, longestMessage]) > THRESHOLDS.real) throw new Error('plain Claude Code would compact at the ticket turn: its summary is not recorded')
  // Kothar, with its real compactor on the recorded summary calls.
  let stored = ''
  const summaries = memory.openSummaries({ read: () => stored, append: (text) => (stored += text), write: (text) => (stored = text) })
  const kept = new Map<string, string>()
  const storage = { read: (name: string) => kept.get(name), write: (name: string, text: string) => void kept.set(name, text), remove: (name: string) => void kept.delete(name) }
  const log: FixtureEntry[] = []
  let messages: MemoryMessage[] = []
  const compactor = memory.openCompactor({
    chat: () => ({ messages, summaries }),
    complete: async ({ system, prompt }) => (await summariesCache.call({ model: memory.SUMMARY_MODELS[0]!, system, prompt })).reply,
    limit: () => 1,
    debounceMs: 0,
    retryBaseMs: 0,
    retryMaxMs: 0,
    now: () => 0,
    timers: { set: (run) => setImmediate(run), clear: (handle) => clearImmediate(handle as NodeJS.Immediate) },
  })
  let view = memory.sessionView(messages, summaries, storage)
  for (const [t, turn] of turns.entries()) {
    view = memory.sessionView(messages, summaries, storage)
    if (t === last) break
    log.push(...turn)
    messages = memory.messagesOf(log)
    compactor.touch('chat')
    await compactor.whenIdle()
  }
  compactor.close()
  const recallText = (turns[last]![0] as Extract<FixtureEntry, { type: 'user.message' }>).text
  return { turn: last, recallText, plain: { labelled, history }, peak, kothar: { extra: memory.instructionsPart(view), view, messages, summaries } }
}

// The latest turn a ticket's facts were planted (their latest word), so plain-peak isn't scored on what it never saw.
const plantedBy = (task: Task) => Math.max(-1, ...task.facts.map((id) => HARD_FACTS.find((f) => f.id === id)!.plants.at(-1)!.turn))
export const scoredFor = (side: Side, state: Pick<State, 'peak'>, task: Task) => side !== 'plain-peak' || plantedBy(task) < state.peak.turn

/** One side's answer to one message. */
export async function answer(side: Side, state: State, memory: KotharMemory, cache: Cache, message: string, run: number): Promise<Answer> {
  if (side === 'plain') return plainAnswer(cache, MODEL, [...state.plain.labelled, `[user] ${message}`], run)
  if (side === 'plain-peak') return plainAnswer(cache, MODEL, [...state.peak.labelled, `[user] ${message}`], run)
  if (side === 'floor') {
    const call = await cache.call({ model: MODEL, system: FLOOR_SYSTEM, prompt: message, run, answer: true })
    return { reply: call.reply, calls: [call], zooms: [] }
  }
  const { extra, view, messages, summaries } = state.kothar
  return kotharAnswer(cache, MODEL, memory, extra, memory.seededPrompt(view, message), messages, summaries, run)
}

// The scripted stand-in model for dry runs: it answers each ticket with the reference answer in quality/<kind>/, and
// on Kothar's side looks something up first, so the tool loop runs. mixed picks gold, decoy or nothing per ticket from
// a hash of side, run and ticket, so a report shows spread. Its usage is counted with the replay's tokenizer.
export type FakeKind = 'gold' | 'decoy' | 'blank' | 'mixed'
const QUALITY_DIR = fileURLToPath(new URL('../quality/', import.meta.url))
const reference = (kind: 'gold' | 'decoy', id: string) => readFileSync(join(QUALITY_DIR, kind, `${id}.txt`), 'utf8').trim()
const ticketsIn = (prompt: string) => {
  const section = prompt.slice(prompt.lastIndexOf('Tickets:\n'))
  return [...section.matchAll(/^- ([a-z-]+): /gm)].map((m) => m[1]!).filter((id) => TASKS.some((t) => t.id === id))
}
export function fakeModel(kind: FakeKind, side: () => Side): Cache {
  const calls: CachedCall[] = []
  return {
    async call(request: CallRequest) {
      const tickets = ticketsIn(request.prompt)
      const run = request.run ?? 0
      const usesTools = request.system.includes('This session calls tools by text')
      let reply: string
      if (usesTools && !request.prompt.includes('[tool results]') && kind !== 'blank') reply = 'search {"query": "supplier timeout retry"}'
      else {
        const pick = (id: string): 'gold' | 'decoy' | 'blank' => {
          if (kind !== 'mixed') return kind
          const h = createHash('sha256').update(`${side()} ${run} ${id}`).digest()[0]! % 3
          return (['gold', 'decoy', 'blank'] as const)[h]!
        }
        const files = tickets.map((id) => (pick(id) === 'blank' ? '' : reference(pick(id) as 'gold' | 'decoy', id))).filter(Boolean)
        const notes = tickets.map((id) => `${id}: ${pick(id) === 'blank' ? "not sure what we decided here, so I didn't change anything" : 'ok'}`)
        reply = `${files.join('\n')}\n<notes>\n${notes.join('\n')}\n</notes>\n`
      }
      const call: CachedCall = { model: request.model, reply, usage: { inputTokens: tokensOf(request.system) + tokensOf(request.prompt), outputTokens: tokensOf(reply), cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 } }
      calls.push(call)
      return call
    },
    used: () => calls,
    made: () => calls.length,
  }
}

export type RunRow = { side: Side; run: number; bundle: number; grades: TaskGrade[]; calls: number; zooms: string[]; inputTokens: number; outputTokens: number; costUsd: number; written: string[]; refused: string[] }

export async function runQuality(o: { sides: Side[]; runs: number; layout: Layout; fake?: FakeKind; record?: boolean; grade?: boolean; memory: KotharMemory; state: State; cache?: Cache }) {
  let current: Side = o.sides[0]!
  const cache = o.cache ?? (o.fake ? fakeModel(o.fake, () => current) : openModelCache(QUALITY_CALLS, !!o.record))
  const rows: RunRow[] = []
  const bundles = bundlesOf(o.layout)
  for (const side of o.sides) {
    current = side
    for (let run = 0; run < o.runs; run++) {
      for (const [b, tasks] of bundles.entries()) {
        const a = await answer(side, o.state, o.memory, cache, ticketMessage(tasks), run)
        const { grades, written, refused } = o.grade === false ? { grades: [], written: [], refused: [] } : gradeReply(a.reply, tasks)
        rows.push({
          side, run, bundle: b, grades, written, refused, calls: a.calls.length, zooms: a.zooms,
          inputTokens: a.calls.reduce((s, c) => s + c.usage.inputTokens + c.usage.cacheReadTokens + c.usage.cacheWriteTokens, 0),
          outputTokens: a.calls.reduce((s, c) => s + c.usage.outputTokens, 0),
          costUsd: a.calls.reduce((s, c) => s + c.usage.costUsd, 0),
        })
      }
    }
  }
  return { rows, made: cache.made() }
}

// ----- The estimate: what a paid run would send, without sending it.

export type Estimate = { side: Side; layout: Layout; perRunInput: number; perRunOutput: number; calls: number }

/**
 * Tokens a paid run would use, per side and run, for a layout. Calibrated on the recorded hard-recall answers (asked
 * from the same turn, on the same sides): the replay's tokenizer counts code and JSON low, so its counts are scaled by
 * what Claude Code reported for those calls, and Kothar's look-ups (the rounds after its first call) are taken from
 * its recorded answers, scaled by how many facts the message depends on.
 */
export async function estimate(state: State, memory: KotharMemory, summariesCache: Cache, layouts: Layout[], sides: Side[]) {
  // Plain: the recorded recall answer, its real input against the replay's count.
  const plainPrompt = [...state.plain.labelled, `[user] ${state.recallText}`].join('\n\n')
  const plainRecorded = await summariesCache.call({ model: MODEL, system: (await import('./answer.ts')).PLAIN_ANSWER_SYSTEM, prompt: plainPrompt, answer: true })
  const real = (c: CachedCall) => c.usage.inputTokens + c.usage.cacheReadTokens + c.usage.cacheWriteTokens
  const plainScale = real(plainRecorded) / (tokensOf((await import('./answer.ts')).PLAIN_ANSWER_SYSTEM) + tokensOf(plainPrompt))
  // Kothar: every recorded repeat of its recall answer on this Kothar (missing repeats are skipped).
  const kotharRuns: Answer[] = []
  for (let run = 0; run < 6; run++) {
    try {
      kotharRuns.push(await answer('kothar', state, memory, summariesCache, state.recallText, run))
    } catch {}
  }
  const tools = memory.tools ?? []
  const kotharSystem = ['You are Claude Code, an AI coding agent, in a long chat with the user.', memory.MEMORY_INSTRUCTIONS, memory.ZOOM_INSTRUCTIONS, tools.some((t) => t.name === 'search') ? memory.SEARCH_INSTRUCTIONS : undefined, textTools(tools), state.kothar.extra].filter(Boolean).join('\n\n')
  const firstRecall = tokensOf(kotharSystem) + tokensOf(memory.seededPrompt(state.kothar.view, state.recallText))
  const kotharScale = kotharRuns.length ? real(kotharRuns[0]!.calls[0]!) / firstRecall : plainScale
  // What the look-ups added, per recorded answer (real tokens beyond the first call), and output per answer.
  const lookups = kotharRuns.length ? kotharRuns.map((a) => a.calls.slice(1).reduce((s, c) => s + real(c), 0)) : [60_000]
  const lookupExtra = Math.max(...lookups)
  const recordedOutputs = [plainRecorded.usage.outputTokens, ...kotharRuns.map((a) => a.calls.at(-1)!.usage.outputTokens)]
  const factsInRecall = HARD_FACTS.length
  // Output: three times the reference answer (models write more than the shortest correct code, explain, and add notes).
  const outputOf = (tasks: Task[]) => 3 * tokensOf(tasks.map((t) => reference('gold', t.id)).join('\n'))
  const out: Estimate[] = []
  for (const layout of layouts) {
    for (const side of sides) {
      let input = 0
      let output = 0
      let calls = 0
      for (const tasks of bundlesOf(layout)) {
        const message = ticketMessage(tasks)
        output += outputOf(tasks)
        if (side === 'plain' || side === 'plain-peak') {
          const labelled = side === 'plain' ? state.plain.labelled : state.peak.labelled
          input += plainScale * (tokensOf((await import('./answer.ts')).PLAIN_ANSWER_SYSTEM) + tokensOf([...labelled, `[user] ${message}`].join('\n\n')))
          calls++
        } else if (side === 'floor') {
          input += plainScale * (tokensOf(FLOOR_SYSTEM) + tokensOf(message))
          calls++
        } else {
          const facts = new Set(tasks.flatMap((t) => t.facts)).size
          const first = kotharScale * (tokensOf(kotharSystem) + tokensOf(memory.seededPrompt(state.kothar.view, message)))
          const rounds = kotharRuns.length ? Math.max(...kotharRuns.map((a) => a.calls.length)) : 4
          // Each later round re-sends the first call's text plus what was looked up so far.
          input += first * rounds + lookupExtra * (facts / factsInRecall)
          calls += rounds
        }
      }
      out.push({ side, layout, perRunInput: Math.round(input), perRunOutput: Math.round(output), calls })
    }
  }
  return { estimates: out, calibration: { plainScale, kotharScale, kotharRecordedAnswers: kotharRuns.length, kotharRounds: kotharRuns.map((a) => a.calls.length), lookupExtra, recordedOutputs, plainRecallInput: real(plainRecorded) } }
}

// ----- The report.

/** A fingerprint of the rubric (the tickets, the sandbox and the hidden tests), so a report shows which rubric graded it. */
export function rubricHash() {
  const h = createHash('sha256')
  const dirs = ['quality/sandbox', 'quality/hidden']
  for (const dir of dirs) for (const [path, text] of Object.entries(sandboxFiles(fileURLToPath(new URL(`../${dir}/`, import.meta.url))))) h.update(`${dir}/${path}\0${text}\0`)
  h.update(JSON.stringify(TASKS))
  return h.digest('hex').slice(0, 12)
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2) : 0
}
const spread = (xs: number[]) => (xs.length ? `${median(xs)} (${Math.min(...xs)}–${Math.max(...xs)})` : '-')
const fmt = (n: number) => Math.round(n).toLocaleString('en-US')
const LETTER: Record<string, string> = { followed: 'F', contradicted: 'C', missed: '·', works: 'W', broken: 'x' }

export function qualityReport(rows: RunRow[], state: State, o: { layout: Layout; fake?: FakeKind; kothar: ReturnType<typeof kotharVersion> }) {
  const sides = [...new Set(rows.map((r) => r.side))]
  const runs = [...new Set(rows.map((r) => r.run))].sort((a, b) => a - b)
  const gradesOf = (side: Side, run: number) => rows.filter((r) => r.side === side && r.run === run).flatMap((r) => r.grades).filter((g) => scoredFor(side, state, TASKS.find((t) => t.id === g.task)!))
  const out = [
    '# Quality: plain Claude Code vs Kothar, late in a long chat',
    '',
    `- Kothar: ${o.kothar.version} at ${o.kothar.commit}${o.kothar.dirty ? ' (memory code changed, not committed)' : ''}`,
    `- Asked at turn ${state.turn} of the 500-turn hard-recall chat${sides.includes('plain-peak') ? `; plain-peak at turn ${state.peak.turn}` : ''}. Layout: ${o.layout} (${bundlesOf(o.layout).length} message(s) per run). Runs per side: ${runs.length}.`,
    o.fake ? `- **Dry run: answers from the scripted stand-in (${o.fake}), not a model.** Its token counts are the replay's tokenizer on what it was sent.` : '- Answers: recorded model calls (fixtures/quality-calls.json).',
    `- Rubric: QUALITY.md and the hidden tests in quality/hidden (fingerprint ${rubricHash()}), fixed before any answer was recorded. Memory tickets: F followed every decision, C contradicted one (used a rejected or superseded value), · missed (neither). Control tickets: W works, x broken.`,
    '',
    `| Side | Memory tickets followed | Contradicted | Missed | Control tickets working | Flagged a gap | Tokens in / out per run |`,
    '|---|---|---|---|---|---|---|',
  ]
  for (const side of sides) {
    const per = (f: (g: TaskGrade) => boolean) => runs.map((run) => gradesOf(side, run).filter(f).length)
    const tok = runs.map((run) => rows.filter((r) => r.side === side && r.run === run))
    const memoryCount = gradesOf(side, runs[0]!).filter((g) => g.kind === 'memory').length
    out.push(`| ${side} | ${spread(per((g) => g.verdict === 'followed'))} of ${memoryCount} | ${spread(per((g) => g.verdict === 'contradicted'))} | ${spread(per((g) => g.verdict === 'missed'))} | ${spread(per((g) => g.kind === 'control' && g.works))} of ${TASKS.length - MEMORY_TASKS.length} | ${spread(per((g) => g.flagged))} | ${fmt(median(tok.map((t) => t.reduce((s, r) => s + r.inputTokens, 0))))} / ${fmt(median(tok.map((t) => t.reduce((s, r) => s + r.outputTokens, 0))))} |`)
  }
  out.push('', 'Median (lowest–highest) over runs.', '', '## Per ticket', '', 'One letter per run.', '')
  out.push(`| Ticket (facts) | ${sides.join(' | ')} |`, `|---|${sides.map(() => '---').join('|')}|`)
  for (const task of TASKS) {
    const cells = sides.map((side) => (scoredFor(side, state, task) ? runs.map((run) => LETTER[gradesOf(side, run).find((g) => g.task === task.id)?.verdict ?? 'missed']).join(' ') : 'not scored'))
    out.push(`| ${task.id} (${task.facts.join(', ') || 'control'}) | ${cells.join(' | ')} |`)
  }
  out.push('', '## Decision checks that failed', '', 'Follows and avoids checks only; works checks are in grades.jsonl.', '')
  for (const side of sides) {
    for (const run of runs) {
      const failed = gradesOf(side, run).flatMap((g) => g.checks.filter((c) => c.status === 'fail' && c.kind !== 'works').map((c) => `${g.task} ${c.name.replace(/^(\w+):.*$/, '$1')}`))
      out.push(`- **${side}, run ${run}:** ${failed.length ? failed.join(', ') : 'none'}`)
    }
  }
  return out.join('\n')
}

export function estimateReport(e: Awaited<ReturnType<typeof estimate>>, runs: number) {
  const out = ['# Paid run estimate (no calls made)', '', `Per side, per run, and for ${runs} runs. Tokens are what Claude Code would report (input including cache reads and writes, plus output).`, '']
  out.push('| Layout | Side | Calls per run | Input per run | Output per run | Total per run | Total for all runs |', '|---|---|---|---|---|---|---|')
  const totals = new Map<Layout, number>()
  for (const x of e.estimates) {
    const per = x.perRunInput + x.perRunOutput
    totals.set(x.layout, (totals.get(x.layout) ?? 0) + per * runs)
    out.push(`| ${x.layout} | ${x.side} | ${x.calls} | ${fmt(x.perRunInput)} | ${fmt(x.perRunOutput)} | ${fmt(per)} | ${fmt(per * runs)} |`)
  }
  out.push('', ...[...totals].map(([layout, total]) => `- **${layout}:** ${fmt(total)} tokens for every side listed, ${runs} runs each.`))
  const c = e.calibration
  out.push('', `Calibration: plain's recorded recall answer took ${fmt(c.plainRecallInput)} input tokens, ${c.plainScale.toFixed(2)}x the replay tokenizer's count; Kothar's first call ${c.kotharScale.toFixed(2)}x, from ${c.kotharRecordedAnswers} recorded answer(s) of ${c.kotharRounds.join(', ') || '?'} calls, look-ups adding up to ${fmt(c.lookupExtra)} tokens for 26 facts. Recorded answer outputs: ${c.recordedOutputs.map(fmt).join(', ')}.`)
  return out.join('\n')
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      sides: { type: 'string', default: SIDES.join(',') },
      runs: { type: 'string', default: '3' },
      layout: { type: 'string', default: 'all' },
      fake: { type: 'string' },
      record: { type: 'boolean', default: false },
      'no-grade': { type: 'boolean', default: false },
      estimate: { type: 'boolean', default: false },
      verify: { type: 'boolean', default: false },
      out: { type: 'string', default: 'results/quality' },
    },
  })
  const sides = values.sides.split(',') as Side[]
  for (const s of sides) if (!['plain', 'kothar', 'floor', 'plain-peak'].includes(s)) throw new Error(`no side named ${s}`)
  const layout = values.layout as Layout
  if (!['all', 'thirds', 'each'].includes(layout)) throw new Error(`no layout named ${layout}`)
  if (values.fake && !['gold', 'decoy', 'blank', 'mixed'].includes(values.fake)) throw new Error(`no stand-in named ${values.fake}`)
  if (values.record) {
    if (values.fake) throw new Error('--record and --fake together make no sense')
    if (process.env.QUALITY_PAID !== '1' || !process.env.RECORD_MAX_TOKENS || !process.env.RECORD_LEDGER) {
      throw new Error('A paid run needs QUALITY_PAID=1, RECORD_MAX_TOKENS (the approved cap) and RECORD_LEDGER. Run --estimate first.')
    }
    // Only answers may be recorded; the chat's summaries are replayed from their own file, never recorded here.
    process.env.RECORD_ANSWERS_ONLY = '1'
  }
  mkdirSync(values.out, { recursive: true })
  const memory = await loadMemory()
  const summariesCache = openModelCache(SUMMARY_CALLS, false)
  const longest = bundlesOf('all').concat(bundlesOf('thirds'), bundlesOf('each')).map((t) => ticketMessage(t)).sort((a, b) => b.length - a.length)[0]!
  const state = await stateAtEnd(memory, summariesCache, longest)
  process.stderr.write(`state at turn ${state.turn}: plain ${fmt(state.plain.labelled.reduce((n, s) => n + tokensOf(s), 0))} tokens, peak turn ${state.peak.turn}, Kothar ${state.kothar.messages.length} messages\n`)
  if (values.verify) {
    // The state matches the recorded hard-recall answers: asking the recall question from it hits their recordings.
    const plain = await answer('plain', state, memory, summariesCache, state.recallText, 0).then(() => 'recorded', (e) => `missing (${(e as Error).message.slice(0, 80)})`)
    const kothar: string[] = []
    for (let run = 0; run < 3; run++) kothar.push(await answer('kothar', state, memory, summariesCache, state.recallText, run).then((a) => `run ${run}: recorded (${a.calls.length} calls)`, () => `run ${run}: not recorded on this Kothar`))
    const text = `plain recall answer from the rebuilt state: ${plain}\nkothar recall answers from the rebuilt state: ${kothar.join('; ')}\n`
    writeFileSync(join(values.out, 'verify.txt'), text)
    process.stdout.write(text)
  }
  if (values.estimate) {
    const e = await estimate(state, memory, summariesCache, ['all', 'thirds', 'each'], [...new Set<Side>([...sides, 'plain', 'kothar', 'floor'])])
    const text = estimateReport(e, Number(values.runs))
    writeFileSync(join(values.out, 'estimate.md'), text + '\n')
    process.stdout.write(text + '\n')
  }
  if (values['no-grade'] && !values.record) throw new Error('--no-grade only goes with --record')
  if (values['no-grade']) {
    const { made } = await runQuality({ sides, runs: Number(values.runs), layout, record: true, grade: false, memory, state })
    process.stderr.write(`Recorded ${made} new answer calls into fixtures/quality-calls.json; nothing graded. Grade by running again without --record.\n`)
  } else if (values.fake || values.record || existsSync(QUALITY_CALLS)) {
    const { rows, made } = await runQuality({ sides, runs: Number(values.runs), layout, fake: values.fake as FakeKind | undefined, record: values.record, memory, state })
    writeFileSync(join(values.out, 'grades.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
    const report = qualityReport(rows, state, { layout, fake: values.fake as FakeKind | undefined, kothar: kotharVersion() })
    writeFileSync(join(values.out, 'report.md'), report + '\n')
    if (made && !values.fake) process.stderr.write(`Recorded ${made} new answer calls into fixtures/quality-calls.json\n`)
    process.stdout.write(report + '\n')
  }
}
