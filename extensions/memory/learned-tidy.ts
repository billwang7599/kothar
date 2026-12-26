// Tidy: Learned's lines sorted into topics and their repeats merged, by model calls the user starts (the Memory tab, or
// the upgrade in upgrade.ts), and shown as a preview to keep or discard.
import type { CompletionRequest, ExtensionStorage } from '@kothar/extension-api'
import { parseLooseJson } from './json.ts'
import {
  agentLines,
  changeState,
  cleanLine,
  cleanTopic,
  dedupe,
  findLine,
  grouped,
  isUserPin,
  LEARNED_FILE,
  LEARNED_SOFT_CHARS,
  linesText,
  matchTopic,
  normalized,
  ownChars,
  parseLines,
  readLines,
  saidIn,
  TOPIC_MARK,
  topicsOf,
  writeLines,
  type LearnedLine,
  type LearnedState,
} from './learned.ts'
import { instructionsBlock, SORT_INSTRUCTIONS, TIDY_INSTRUCTIONS, tidyInstructions } from './learned-prompts.ts'
import { callModel } from './model-call.ts'
import { redact } from './secrets.ts'
import { clip, oneLine } from './tree.ts'

// The Memory tab's Tidy: its preview (kept across restarts), and the list as it was before the last Tidy kept.
export const TIDY_FILE = 'learned-tidy.json'
export const TIDY_BACKUP_FILE = 'learned-items.before-tidy.md'
// How many times Tidy asks again for a call the computer slept through.
const TIDY_SLEEP_RETRIES = 3

// Old lines a fold lost: one whose words aren't kept and whose sources aren't all in a merged line comes back.
const keptBack = (current: LearnedLine[], lines: LearnedLine[]) => {
  const texts = new Set(lines.map((line) => normalized(line.text)))
  const sources = new Set(lines.flatMap((line) => line.from))
  return current.filter((line) => {
    if (texts.has(normalized(line.text))) return false
    return !(line.from.length && line.from.every((id) => sources.has(id)))
  })
}

/**
 * A Tidy call's reply for one topic's lines, applied: its lines, plus any old line whose sources it lost (nothing is
 * dropped). topic: the topic every line goes under, or undefined to take each line's own (the call that sorts
 * General), where a line it gave none stays General.
 */
export function applyTidy(current: LearnedLine[], reply: Record<string, unknown>, topic: string | undefined, known: LearnedLine[] = current) {
  if (!Array.isArray(reply.lines)) return undefined
  const covered = new Set(coveredOf(current, reply).map((c) => normalized(c.text)))
  if (covered.size) current = current.filter((line) => !covered.has(normalized(line.text)))
  // A merged line's sources can only be ones its lines had.
  const sources = new Set(current.flatMap((line) => line.from))
  const lines = reply.lines.flatMap((item) => {
    const raw = item as { text?: unknown; from?: unknown; topic?: unknown }
    const found = cleanLine(raw?.text, raw?.from, Number.MAX_SAFE_INTEGER)
    const line = found && { ...found, from: found.from.filter((id) => sources.has(id)) }
    if (!line || covered.has(normalized(line.text))) return []
    const named = topic ?? matchTopic(known, cleanTopic(raw?.topic))
    return [{ ...line, ...(named && { topic: named }) }]
  })
  const back = keptBack(current, lines).map((line) => (topic ? { ...line, topic } : line))
  return dedupe([...lines, ...back])
}

// A line Tidy found the user's own instructions already say (or, conflict, contradict), with its reason.
export type CoveredLine = { text: string; why?: string; conflict?: boolean }
const WHY_MAX_CHARS = 120

/**
 * The lines a Tidy reply names in covered, as the lines given spell them (by their words, closest match), each once.
 * One it names that isn't among them is ignored.
 */
export function coveredOf(lines: LearnedLine[], reply: Record<string, unknown>): CoveredLine[] {
  if (!Array.isArray(reply.covered)) return []
  const out: CoveredLine[] = []
  for (const item of reply.covered) {
    const raw = item as { text?: unknown; why?: unknown; conflict?: unknown }
    if (typeof raw?.text !== 'string') continue
    const at = findLine(lines, raw.text.replace(TOPIC_MARK, ''))
    const line = at >= 0 ? lines[at] : undefined
    if (!line || out.some((c) => normalized(c.text) === normalized(line.text))) continue
    const why = typeof raw.why === 'string' ? clip(oneLine(redact(raw.why)), WHY_MAX_CHARS) : ''
    out.push({ text: line.text, ...(why && { why }), ...(raw.conflict === true && { conflict: true }) })
  }
  return out
}

// Tidy's preview, in TIDY_FILE until the user keeps or discards it: the agent's list as it was and as Tidy would leave
// it (both as learned-items.md writes them), and how many calls failed (their lines are left as they were).
// removed: the agent's lines Tidy takes out because the user's own instructions already say (or contradict) them.
export type TidyPreview = { before: string; after: string; failed: number; at: string; removed?: CoveredLine[] }

export const readTidy = (storage: ExtensionStorage): TidyPreview | undefined => {
  try {
    const parsed = JSON.parse(storage.read(TIDY_FILE) ?? 'null') as TidyPreview | null
    if (!parsed || typeof parsed.before !== 'string' || typeof parsed.after !== 'string') return undefined
    const removed = Array.isArray(parsed.removed) ? parsed.removed.filter((r) => typeof r?.text === 'string') : []
    const { removed: _, ...rest } = parsed
    return removed.length ? { ...rest, removed } : rest
  } catch {
    return undefined
  }
}

/**
 * Tidy: lines with no topic are sorted into topics first (one call), then each topic of two or more lines has its
 * repeats merged (one call per topic). A call that fails leaves its lines as they were. Nothing is written: the result
 * is a preview. progress: called before each call with (done, total). global: the user's own instructions (globalText),
 * given to each call so lines they already say or contradict come back in removed; then a topic of one line gets its
 * call too. '' (none) runs as before.
 */
export async function runTidy(
  lines: LearnedLine[],
  options: { complete(request: CompletionRequest): Promise<string>; chatId?: string; global?: string; progress?(done: number, total: number): void },
): Promise<{ lines: LearnedLine[]; failed: number; removed: CoveredLine[] }> {
  const own = agentLines(lines)
  const global = options.global ?? ''
  let failed = 0
  const removed: CoveredLine[] = []
  const call = async (system: string, prompt: string, sleeps = 0): Promise<Record<string, unknown> | undefined> => {
    const called = await callModel(options.complete, {
      system: tidyInstructions(system, !!global),
      prompt: global ? `${prompt}\n\n${instructionsBlock(global)}` : prompt,
      ...(options.chatId && { chatId: options.chatId }),
    })
    // The computer slept through it: asked again, a few times, rather than counted as failed.
    if (called.kind === 'slept' && sleeps < TIDY_SLEEP_RETRIES) return call(system, prompt, sleeps + 1)
    // Offline is a failure here: the user is waiting for the result, and can start it again.
    return called.kind === 'reply' ? parseLooseJson(called.text) : undefined
  }
  // A reply applied: the lines it names in covered go to removed (once Tidy keeps its result).
  const take = (group: LearnedLine[], reply: Record<string, unknown> | undefined, applied: LearnedLine[] | undefined) => {
    if (applied && reply) removed.push(...coveredOf(group, reply))
    return applied
  }
  const list = (group: LearnedLine[]) => `<list>\n${group.map((l) => `- ${redact(l.text)}${l.from.length ? ` (from ${l.from.join(', ')})` : ''}`).join('\n')}\n</list>`
  const general = own.filter((l) => !l.topic)
  const named = () => topicsOf(current).filter((t): t is string => !!t)
  let current = own
  // With the user's instructions given, even a topic's one line may be theirs already.
  const least = global ? 1 : 2
  const groupsAfterSort = (lines: LearnedLine[]) => topicsOf(lines).filter((t): t is string => !!t && lines.filter((l) => l.topic === t).length >= least).length
  let total = (general.length ? 1 : 0) + groupsAfterSort(own)
  let done = 0
  if (general.length) {
    options.progress?.(done, total)
    const topics = named()
    const reply = await call(SORT_INSTRUCTIONS, `<topics>\n${topics.map((t) => `- ${t}`).join('\n') || '(none yet)'}\n</topics>\n\n${list(general)}`)
    const sorted = take(general, reply, reply && applyTidy(general, reply, undefined, current))
    if (sorted) current = [...current.filter((l) => l.topic), ...sorted]
    else failed++
    done++
    total = done + groupsAfterSort(current)
  }
  for (const topic of named()) {
    const group = current.filter((l) => l.topic === topic)
    if (group.length < least) continue
    options.progress?.(done, total)
    const reply = await call(TIDY_INSTRUCTIONS, `<topic>${topic}</topic>\n\n${list(group)}`)
    const tidied = take(group, reply, reply && applyTidy(group, reply, topic))
    if (tidied) current = [...current.filter((l) => l.topic !== topic), ...tidied]
    else failed++
    done++
  }
  return { lines: grouped(dedupe(current)), failed, removed }
}

/** Starts Tidy's preview, ready to keep or discard. */
export const writeTidy = (storage: ExtensionStorage, before: LearnedLine[], after: LearnedLine[], failed: number, at: string, removed: CoveredLine[] = []) =>
  storage.write(
    TIDY_FILE,
    JSON.stringify({ before: linesText(before), after: linesText(after), failed, at, ...(removed.length && { removed }) } satisfies TidyPreview, null, 2) + '\n',
  )

/**
 * Drops a preview with a rule from a message that was deleted (or whose id moved): it would show the rule, and Keep would
 * bring it back.
 */
export function dropTidyFrom(storage: ExtensionStorage, firstMessage: number) {
  const preview = readTidy(storage)
  if (!preview) return
  const lines = [...parseLines(preview.before), ...parseLines(preview.after)]
  if (lines.some((line) => line.from.some((id) => id >= firstMessage))) storage.remove(TIDY_FILE)
}

/**
 * Takes the rules from messages that were deleted (or whose ids moved) out of a list kept for undo, which would bring
 * them back. An emptied list stays as an empty file, so the undo still works.
 */
export function dropFromBackup(storage: ExtensionStorage, file: string, firstMessage: number) {
  const lines = parseLines(storage.read(file))
  const kept = lines.filter((line) => !line.from.some((id) => id >= firstMessage))
  if (kept.length !== lines.length) storage.write(file, linesText(kept))
}

// Whether a tidied line may say what a rule said, going by topics alone: Tidy merges only within a topic, but sorts a
// rule with none into any. Sources can't tell: a rule may have none, and a merged line has the ones a model gave it.
const mayStandFor = (line: LearnedLine, rule: LearnedLine) => !rule.topic || rule.topic === line.topic

/**
 * Keeps Tidy's preview: the list as it was goes to TIDY_BACKUP_FILE first, then the tidied list is written with what
 * changed since the preview kept: a rule added since stays (after the tidied ones), one removed since stays out, and the
 * user's pins are untouched. A tidied line that may say a removed rule gives way to the rules it may stand for, as they
 * were: a repeat is fine, a lost rule isn't. Returns the new list, or undefined with no preview.
 */
export function keepTidy(storage: ExtensionStorage): LearnedLine[] | undefined {
  const preview = readTidy(storage)
  if (!preview) return undefined
  const all = readLines(storage)
  const now = agentLines(all)
  const was = parseLines(preview.before)
  const tidied = parseLines(preview.after)
  const textsOf = (lines: { text: string }[]) => new Set(lines.map((l) => normalized(l.text)))
  const has = (texts: Set<string>, line: LearnedLine) => texts.has(normalized(line.text))
  const [before, nowTexts] = [textsOf(was), textsOf(now)]
  const gone = was.filter((rule) => !has(nowTexts, rule))
  const goneTexts = textsOf(gone)
  // A rule Tidy kept word for word says only itself; any other line is Tidy's own wording.
  const saysGone = (line: LearnedLine) => (has(before, line) ? has(goneTexts, line) : gone.some((rule) => mayStandFor(line, rule)))
  // The rules still in the list that Tidy left out of its own, but not for the user's instructions covering them.
  const accounted = textsOf([...tidied, ...(preview.removed ?? [])])
  const leftOut = was.filter((rule) => has(nowTexts, rule) && !has(accounted, rule))
  const after = dedupe(tidied.flatMap((line) => (saysGone(line) ? leftOut.filter((rule) => mayStandFor(line, rule)) : [line])))
  const addedSince = now.filter((l) => !has(before, l))
  const next = grouped([...after, ...addedSince.map((l) => ({ ...l, topic: matchTopic(after, l.topic) }))].map((l) => (l.topic ? l : { text: l.text, from: l.from })))
  const text = storage.read(LEARNED_FILE)
  if (text !== undefined) storage.write(TIDY_BACKUP_FILE, text)
  const kept = [...next, ...all.filter(isUserPin)]
  // First, as it's the one that can fail: while the state can't be read, the preview stays and nothing changes.
  changeState(storage, (state) => ({ ...state, tidied: ownChars(next) }))
  writeLines(storage, kept)
  storage.remove(TIDY_FILE)
  return kept
}

/** Discards Tidy's preview; the list stays as it is, and Tidy is offered again only once the list grows. */
export function discardTidy(storage: ExtensionStorage) {
  const tidied = ownChars(agentLines(readLines(storage)))
  changeState(storage, (state) => ({ ...state, tidied }))
  storage.remove(TIDY_FILE)
}

/**
 * Whether the Memory tab offers Tidy: the list is past the soft limit and has grown since the last Tidy, or some of a
 * list with topics has none, or a rule is word for word in the user's instructions (global, globalText).
 */
export function tidyOffer(lines: LearnedLine[], state: LearnedState, global = ''): 'long' | 'unsorted' | 'covered' | undefined {
  const own = agentLines(lines)
  const size = ownChars(own)
  if (size > LEARNED_SOFT_CHARS && size > (state.tidied ?? 0)) return 'long'
  if (size === state.tidied) return undefined
  if (own.length >= 2 && own.some((l) => !l.topic) && own.some((l) => l.topic)) return 'unsorted'
  if (global && own.some((l) => saidIn(global, l.text))) return 'covered'
  return undefined
}
