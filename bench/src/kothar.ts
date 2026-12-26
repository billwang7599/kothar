// Which Kothar the bench measures: the Kothar this folder is in, or KOTHAR_DIR, any other Kothar source folder (a
// worktree at an older commit, say). The memory code is imported from there as it is: nothing of Kothar's is copied
// into the bench.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const kotharDir = resolve(process.env.KOTHAR_DIR ?? fileURLToPath(new URL('../..', import.meta.url)))

if (!existsSync(join(kotharDir, 'extensions/memory/tree.ts'))) {
  throw new Error(`No Kothar source at ${kotharDir}. Set KOTHAR_DIR to a Kothar checkout.`)
}

/** The Kothar commit being measured (and whether its folder has changes not committed), for the reports. */
export function kotharVersion() {
  try {
    const git = (...args: string[]) => execFileSync('git', ['-C', kotharDir, ...args], { encoding: 'utf8' }).trim()
    const commit = git('rev-parse', 'HEAD')
    const dirty = git('status', '--porcelain', '--', 'extensions/memory', 'packages/core/src/memory.ts') !== ''
    const version = JSON.parse(git('show', 'HEAD:packages/desktop/package.json')).version as string
    return { commit, version, dirty }
  } catch {
    return { commit: 'unknown', version: 'unknown', dirty: true }
  }
}

const load = (path: string) => import(pathToFileURL(join(kotharDir, path)).href)

export type MemoryMessage = { id: number; kind: string; at: string; text: string }
export type CompletionRequest = { system: string; prompt: string; timeoutMs: number; chatId?: string }
type Summaries = { get(id: number, n: number): unknown; all(): Iterable<{ id: number; n: number; text: string; at: string }> }
type ViewItem = { id: number; n: number; text: string; full?: boolean }
// A session's view: one text (Kothar 0.5.0), or split into a stable part Kothar puts at the end of its instructions and
// the recent part that starts the prompt (from the cache-friendly layout on).
export type SessionView = string | { stable: string; recent: string }
type ChatStorage = { read(name: string): string | undefined; write(name: string, text: string): void; remove(name: string): void }

// The parts of Kothar's memory the replay uses, as Kothar exports them.
export type KotharMemory = {
  messagesOf(entries: unknown[]): MemoryMessage[]
  seededPrompt(view: SessionView, message: string): string
  // The view as Kothar sends it with zoom on, keeping what it keeps between turns in storage.
  sessionView(messages: MemoryMessage[], summaries: Summaries, storage: ChatStorage): SessionView
  // What Kothar appends to the session's instructions from the view ('' when it puts none of it there).
  instructionsPart(view: SessionView): string
  // The TTL Kothar's Claude Code adapter asks for on message cache marks, if it sets one.
  MESSAGES_CACHE_TTL?: '5m' | '1h'
  openSummaries(file: { read(): string | undefined; append(text: string): void; write?(text: string): void }): Summaries
  viewItems(messages: MemoryMessage[], summaries: Summaries, options: { zoom: boolean }): ViewItem[]
  itemText(item: ViewItem, zoomable: boolean): string
  memoryView(messages: MemoryMessage[], summaries: Summaries, options: { zoom: boolean }): string
  zoom(messages: MemoryMessage[], summaries: Summaries, id: number, n?: number, offset?: number, limit?: number, tools?: boolean): string
  openCompactor(options: {
    chat(chatId: string): { messages: MemoryMessage[]; summaries: Summaries } | undefined
    complete(request: CompletionRequest): Promise<string>
    limit?(): number
    debounceMs?: number
    retryBaseMs?: number
    retryMaxMs?: number
    now?(): number
    timers?: { set(run: () => void, delayMs: number): unknown; clear(handle: unknown): void }
  }): { touch(chatId: string): void; whenIdle(): Promise<void>; close(): void }
  SUMMARY_MODELS: string[]
  // What Kothar tells every session about its memory, zoom and search.
  MEMORY_INSTRUCTIONS?: string
  ZOOM_INSTRUCTIONS?: string
  SEARCH_INSTRUCTIONS?: string
  // The memory tools as Kothar offers them (name, description, input schema), and search's own code, if it has them.
  tools?: { name: string; description: string; inputSchema: unknown }[]
  search?(messages: MemoryMessage[], summaries: Summaries | undefined, query: string, options: { limit?: number; from?: number; to?: number }): string
  dateOf?(messages: MemoryMessage[], id: number): string
}

export async function loadMemory(): Promise<KotharMemory> {
  // The extension's search and tool definitions: Kothar from before search had neither.
  const optional = (path: string) => (existsSync(join(kotharDir, path)) ? load(path).catch(() => ({})) : Promise.resolve({}))
  const [searchCode, extension, compactor] = await Promise.all([
    optional('extensions/memory/search.ts'),
    optional('extensions/memory/index.ts'),
    // Where openCompactor is; Kothar from before it was split off has it in tree.ts.
    optional('extensions/memory/compactor.ts'),
  ])
  const MEMORY_TOOLS = ['zoom', 'search', 'date']
  const tools = (extension.createMemoryExtension?.().tools ?? [])
    .filter((tool: { name: string }) => MEMORY_TOOLS.includes(tool.name))
    .map(({ name, description, inputSchema }: { name: string; description: string; inputSchema: unknown }) => ({ name, description, inputSchema }))
  const [core, tree, shared, adapter] = await Promise.all([
    load('packages/core/src/memory.ts'),
    load('extensions/memory/tree.ts'),
    load('packages/core/src/shared.ts'),
    load('packages/core/src/adapters/claude-code.ts'),
  ])
  const sessionView: KotharMemory['sessionView'] = tree.splitView
    ? (messages, summaries, storage) => tree.splitView(messages, summaries, storage, { zoom: true })
    : (messages, summaries) => tree.memoryView(messages, summaries, { zoom: true })
  const instructionsPart: KotharMemory['instructionsPart'] = core.memoryInstructionsPart ?? (() => '')
  return { ...core, ...tree, ...compactor, search: searchCode.search, SEARCH_INSTRUCTIONS: searchCode.SEARCH_INSTRUCTIONS, tools, sessionView, instructionsPart, SUMMARY_MODELS: shared.SUMMARY_MODELS, MESSAGES_CACHE_TTL: adapter.MESSAGES_CACHE_TTL }
}
