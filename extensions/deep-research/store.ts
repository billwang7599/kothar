// Each research run's record, kept so its evidence can be checked later, in its space's own folder
// (<garage>/chats/<space id>/deep-research/, host.chatStorage): <run id>.json holds the question, the plan, every
// worker's findings (dropped ones too, with why), the sources and where the report went; <run id>.md is the report. A
// space's runs go with its folder when the space is deleted. index.json, in the extension's own storage, keeps a short
// summary of every run in every space (RunSummary), so the list of all research reads one small file, not each run's
// findings; it's only a summary, rebuilt from the runs' files.
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import type { ExtensionHost, ExtensionStorage } from '@kothar/extension-api'
import type { Finding, Source } from './report.ts'

export type Depth = 'quick' | 'standard' | 'thorough'
export const DEPTHS: readonly Depth[] = ['quick', 'standard', 'thorough']

// How far each depth goes: workers at once, workers and sources in all, follow-up rounds after the first, and how
// many sub-questions the plan aims for.
export const DEPTH_LIMITS: Record<Depth, { parallel: number; workers: number; sources: number; rounds: number; subs: string }> = {
  quick: { parallel: 2, workers: 4, sources: 12, rounds: 0, subs: '3' },
  standard: { parallel: 3, workers: 10, sources: 30, rounds: 1, subs: '4 to 6' },
  thorough: { parallel: 5, workers: 20, sources: 60, rounds: 2, subs: '6 to 8' },
}

export type Phase = 'planning' | 'awaiting' | 'researching' | 'reviewing' | 'writing' | 'done' | 'stopped' | 'cancelled' | 'failed'
export const ACTIVE: readonly Phase[] = ['planning', 'awaiting', 'researching', 'reviewing', 'writing']

export type Plan = { subQuestions: string[]; sources: string[] }

export type WorkerRecord = { chatId: string; sub: number; round: number; state: 'running' | 'done' | 'failed' | 'stopped'; error?: string }

// Who started a run: you, from its card in the chat (card) or from the plan bar above the message box (bar); you, with
// no plan to approve (you: New research or Run again with Ask first off); or an agent or subagent that ran it without
// asking (agent).
export type StartedBy = 'card' | 'bar' | 'you' | 'agent'

export type ReportPlace = { kind: 'artifact' | 'note' | 'file'; title: string; ref: string }

export type Run = {
  id: string
  spaceId: string
  // The chat that asked: the agent's (the tool), or the space (the popup).
  chatId: string
  question: string
  depth: Depth
  phase: Phase
  startedAt: string
  endedAt?: string
  round: number
  plan?: Plan
  // Sub-questions added by follow-up rounds come after the plan's, so a finding's sub indexes this list.
  subQuestions: string[]
  workers: WorkerRecord[]
  findings: Finding[]
  sources: Record<string, Source>
  limits: { parallel: number; workers: number; sources: number; rounds: number }
  partial?: string
  summary?: string
  report?: ReportPlace
  error?: string
  // Who started it, once it started (runs saved before this have none).
  startedBy?: StartedBy
  // Started by an agent that didn't wait for it: its outcome goes to chatId as a report (ExtensionHost.report).
  background?: true
}

/** What the list of every run shows of one: no plan, findings or sources. */
export type RunSummary = Pick<Run, 'id' | 'spaceId' | 'chatId' | 'question' | 'depth' | 'phase' | 'startedAt' | 'endedAt'> & {
  partial?: true
  report?: true
}

const INDEX = 'index.json'
const QUESTION_CHARS = 300

export const summaryOf = (run: Run): RunSummary => ({
  id: run.id,
  spaceId: run.spaceId,
  chatId: run.chatId,
  question: run.question.slice(0, QUESTION_CHARS),
  depth: run.depth,
  phase: run.phase,
  startedAt: run.startedAt,
  ...(run.endedAt && { endedAt: run.endedAt }),
  ...(run.partial && { partial: true as const }),
  // The report is written (its .md) once the run has a summary, wherever it was then placed.
  ...((run.summary !== undefined || run.report) && { report: true as const }),
})

const sameSummary = (a: RunSummary | undefined, b: RunSummary) => a !== undefined && JSON.stringify(a) === JSON.stringify(b)

// The folder in a space's own storage that holds its runs.
export const RUNS_DIR = 'deep-research'
// Where runs from before they moved into each space's folder are kept, once copied there, in the extension's storage.
export const MOVED_BACKUP = 'moved-to-space-folders'
const fileOf = (runId: string) => `${RUNS_DIR}/${runId}.json`
const reportFileOf = (runId: string) => `${RUNS_DIR}/${runId}.md`

// Where the store keeps things: the extension's own storage (the index), each space's storage (its runs; undefined
// once the space is gone) and every chat's, for finding every space with runs.
export type StorePlaces = {
  own: ExtensionStorage
  space(spaceId: string): ExtensionStorage | undefined
  every(): { chatId: string; storage: ExtensionStorage }[]
}

/** The store's places on a host: runs in each space's chat storage, the index in the extension's own. */
export const placesOf = (host: Pick<ExtensionHost, 'storage' | 'chatStorage' | 'everyChatStorage'>): StorePlaces => ({
  own: host.storage,
  space(spaceId) {
    try {
      return host.chatStorage(spaceId)
    } catch {
      return undefined
    }
  },
  every: () => host.everyChatStorage(),
})

// Once: runs kept per space in the extension's own storage (runs/<space id>/, before every space kept its own files in
// its folder) are copied into the space's folder, and the old folder moves under MOVED_BACKUP rather than being
// deleted. A space that already has runs there, or that Kothar no longer has, is left as it is.
export function moveToSpaceFolders(places: StorePlaces) {
  const old = join(places.own.dir, 'runs')
  let names: string[]
  try {
    names = readdirSync(old, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? [entry.name] : []))
  } catch {
    return
  }
  for (const spaceId of names) {
    const storage = places.space(spaceId)
    if (!storage) continue
    try {
      const to = join(storage.dir, RUNS_DIR)
      if (existsSync(to)) continue
      cpSync(join(old, spaceId), to, { recursive: true, errorOnExist: true, force: false })
      mkdirSync(join(places.own.dir, MOVED_BACKUP), { recursive: true })
      renameSync(join(old, spaceId), join(places.own.dir, MOVED_BACKUP, spaceId))
    } catch {
      // Left where it was, to try again next start.
    }
  }
}

export function openStore(places: StorePlaces) {
  const storage = places.own
  const read = (spaceId: string, runId: string): Run | undefined => {
    const text = places.space(spaceId)?.read(fileOf(runId))
    if (!text) return undefined
    try {
      return JSON.parse(text) as Run
    } catch {
      return undefined
    }
  }
  const runFiles = (space: ExtensionStorage | undefined) => (space?.list(RUNS_DIR) ?? []).filter((f) => f.name.endsWith('.json'))
  // The spaces with a run, by the files in their folders.
  const spaces = (): string[] => places.every().flatMap(({ chatId, storage }) => (runFiles(storage).length ? [chatId] : []))
  // The index by "<space id>/<run id>", read once and kept; written only when a summary changes.
  let index: Record<string, RunSummary> | undefined
  const loadIndex = (): Record<string, RunSummary> => {
    if (index) return index
    try {
      const parsed = JSON.parse(storage.read(INDEX) ?? '{}') as unknown
      index = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, RunSummary>) : {}
    } catch {
      index = {}
    }
    return index
  }
  const writeIndex = () => storage.write(INDEX, JSON.stringify(index ?? {}))
  const keyOf = (spaceId: string, runId: string) => `${spaceId}/${runId}`
  return {
    save(run: Run) {
      places.space(run.spaceId)?.write(fileOf(run.id), JSON.stringify(run, null, 2))
      const all = loadIndex()
      const summary = summaryOf(run)
      const key = keyOf(run.spaceId, run.id)
      if (sameSummary(all[key], summary)) return
      all[key] = summary
      writeIndex()
    },
    read,
    // The space's runs, newest first.
    list(spaceId: string): Run[] {
      return runFiles(places.space(spaceId))
        .flatMap((f) => read(spaceId, f.name.slice(0, -'.json'.length)) ?? [])
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    },
    // Whether the space has any run, without reading them: for whether its Research tab shows.
    has: (spaceId: string) => runFiles(places.space(spaceId)).length > 0,
    // Every space's runs, for finding runs Kothar quit in the middle of.
    spaces,
    /**
     * Every run in every space, newest first, from the index. Runs saved before the index, or missing from it, are read
     * once and added; entries whose run file went are dropped. Only file names are listed for that, never contents.
     */
    all(): RunSummary[] {
      const all = loadIndex()
      const present = new Set<string>()
      let changed = false
      for (const { chatId: spaceId, storage: space } of places.every()) {
        for (const f of runFiles(space)) {
          const runId = f.name.slice(0, -'.json'.length)
          const key = keyOf(spaceId, runId)
          present.add(key)
          if (all[key]) continue
          const run = read(spaceId, runId)
          if (!run) continue
          all[key] = summaryOf(run)
          changed = true
        }
      }
      for (const key of Object.keys(all)) {
        if (present.has(key)) continue
        delete all[key]
        changed = true
      }
      if (changed) writeIndex()
      return Object.values(all).sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    },
    saveReport: (run: Run, markdown: string) => places.space(run.spaceId)?.write(reportFileOf(run.id), markdown),
    readReport: (spaceId: string, runId: string) => places.space(spaceId)?.read(reportFileOf(runId)),
    remove(spaceId: string, runId: string) {
      const space = places.space(spaceId)
      space?.remove(fileOf(runId))
      space?.remove(reportFileOf(runId))
      const all = loadIndex()
      if (!all[keyOf(spaceId, runId)]) return
      delete all[keyOf(spaceId, runId)]
      writeIndex()
    },
    // The space's runs went with its folder; this drops them from the index.
    removeSpace(spaceId: string) {
      const all = loadIndex()
      const keys = Object.keys(all).filter((key) => all[key]!.spaceId === spaceId)
      for (const key of keys) delete all[key]
      if (keys.length) writeIndex()
    },
  }
}

export type Store = ReturnType<typeof openStore>
