// Workers: a chat hands a task to a new chat below it, which reports back when it ends. They're part of the core, not
// an extension: child chats are the core's own chat tree, spawn_subagent is a Kothar MCP tool (kothar-mcp.ts), and
// extensions start workers through host.createChat({ parentId }), so every engine and extension can count on them.
// Their settings live in settings.json under `workers` (Settings → Agents › Subagents):
// - start: whether agents may start workers with spawn_subagent (default on). Off, chats get neither the tool nor the
//   instructions; extensions can still start workers for their own work (Deep Research's searches).
// - limit: how many workers one chat runs at once (-1: no limit), counting every child, spawn_subagent's and extensions'.
//   New installs save NEW_INSTALL_WORKER_LIMIT; none saved means DEFAULT_WORKER_LIMIT, what older installs ran. A limit
//   the user sets is always saved, even at either default.
// - checkout: 'shared' when new workers work in the space's checkouts rather than worktrees of their own
//   (worker-checkouts.ts); absent (the default), they get their own.
// - pickModels: true when agents may name the model each subagent runs on (spawn_subagent's model); absent (the
//   default), subagents run on the Workers list or their role's, and the tool takes no model.
// - instructions: the user's edit of WORKER_INSTRUCTIONS, saved against the default it replaced (a PromptEdit).
import type { Settings } from './chat-store.ts'
import type { Chat } from './chat.ts'
import type { PromptEdit } from './prompts.ts'
import { MAX_PROMPT_CHARS } from './prompts.ts'
import type { CoreMessage, WorkersSettings } from './shared.ts'

export const WORKER_INSTRUCTIONS =
  'Do the work yourself by default. Start a subagent with spawn_subagent only for a task that runs long or can run in ' +
  'parallel with other work, or when the user asks for one. Give each subagent a whole task it can finish on its ' +
  "own. Its final reply comes back to you as a message, so don't wait for it or poll it; tell the user what you " +
  'started and carry on. To stop a subagent you no longer need, use stop_chat.'

// New installs run at most 2 subagents per chat at once, since each may get its own copy of the repo and runs its own
// session on the user's login: seedNewInstall saves it. A settings.json with no limit saved is from an install before
// that, which ran 4, so it keeps 4.
export const NEW_INSTALL_WORKER_LIMIT = 2
export const DEFAULT_WORKER_LIMIT = 4
// The id the Inspector and Settings use for the workers' instructions (Settings → Agents › Subagents,
// #prompt-workers-instructions).
export const WORKERS_PROMPT = { page: 'workers', id: 'instructions', label: 'When to start subagents' } as const

export type SavedWorkers = { start?: boolean; limit?: number; checkout?: 'shared'; pickModels?: true; instructions?: PromptEdit }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export type WorkersDeps = {
  settings: Settings
  saveSettings: () => void
  broadcast: (message: CoreMessage) => void
  // The settings changed: workers waiting for a slot may start under a higher limit.
  changed?: () => void
}

export function openWorkers({ settings, saveSettings, broadcast, changed }: WorkersDeps) {
  const saved = (): SavedWorkers => (isRecord(settings.workers) ? settings.workers : {})
  const edit = () => {
    const { instructions } = saved()
    return instructions && typeof instructions.text === 'string' && typeof instructions.base === 'string' ? instructions : undefined
  }
  const start = () => saved().start !== false
  const limit = () => {
    const value = saved().limit
    return typeof value === 'number' && Number.isInteger(value) && (value === -1 || value >= 1) ? value : DEFAULT_WORKER_LIMIT
  }
  const instructions = () => edit()?.text ?? WORKER_INSTRUCTIONS
  const ownCheckouts = () => saved().checkout !== 'shared'
  const pickModels = () => saved().pickModels === true

  const info = (): WorkersSettings => {
    const own = edit()
    return {
      start: start(),
      limit: limit(),
      ownCheckouts: ownCheckouts(),
      pickModels: pickModels(),
      instructions: {
        id: WORKERS_PROMPT.id,
        label: WORKERS_PROMPT.label,
        where: 'instructions',
        default: WORKER_INSTRUCTIONS,
        text: own?.text ?? WORKER_INSTRUCTIONS,
        ...(own && { edited: true as const }),
        ...(own && own.base !== WORKER_INSTRUCTIONS && { updatedDefault: true as const }),
      },
    }
  }
  const write = (change: SavedWorkers) => {
    const next: SavedWorkers = { ...saved(), ...change }
    for (const key of Object.keys(next) as (keyof SavedWorkers)[]) if (next[key] === undefined) delete next[key]
    if (Object.keys(next).length) settings.workers = next
    else delete settings.workers
    saveSettings()
    broadcast({ type: 'workers.updated', workers: info() })
    changed?.()
  }

  return {
    info,
    instructions,
    edited: () => edit() !== undefined,
    limit,
    start,
    ownCheckouts,
    pickModels,
    set(change: { start?: unknown; limit?: unknown; ownCheckouts?: unknown; pickModels?: unknown }) {
      if (change.pickModels !== undefined && typeof change.pickModels !== 'boolean') throw new Error('Agents pick models is on or off')
      if (change.ownCheckouts !== undefined && typeof change.ownCheckouts !== 'boolean') throw new Error('Own worktrees is on or off')
      if (change.start !== undefined && typeof change.start !== 'boolean') throw new Error('Let agents start subagents is on or off')
      if (change.limit !== undefined) {
        const value = change.limit
        if (typeof value !== 'number' || !Number.isInteger(value) || (value !== -1 && value < 1)) {
          throw new Error('Max running per chat is a whole number, 1 or more, or -1 for no limit')
        }
      }
      write({
        ...(change.start !== undefined && { start: change.start === false ? false : undefined }),
        ...(change.limit !== undefined && { limit: change.limit as number }),
        ...(change.ownCheckouts !== undefined && { checkout: change.ownCheckouts === false ? ('shared' as const) : undefined }),
        ...(change.pickModels !== undefined && { pickModels: change.pickModels === true ? (true as const) : undefined }),
      })
    },
    // text undefined (or the default itself): back to the default.
    setInstructions(text: unknown) {
      if (text !== undefined && typeof text !== 'string') throw new Error('A prompt is text')
      if (typeof text === 'string' && text.length > MAX_PROMPT_CHARS) throw new Error(`A prompt is at most ${MAX_PROMPT_CHARS} characters`)
      const own = text === undefined || text === WORKER_INSTRUCTIONS || !text.trim() ? undefined : { text, base: WORKER_INSTRUCTIONS }
      write({ instructions: own })
    },
  }
}

export type Workers = ReturnType<typeof openWorkers>

// Whether a chat may start workers itself (spawn_subagent): agents may (Settings → Agents › Subagents) and it isn't a
// worker.
export const agentStartsWorkers = (chat: Chat, workers: Pick<Workers, 'start'>) => !chat.info.worker && workers.start()

// What a chat that may start workers is told about them: undefined for a chat that may not.
export const workerInstructionsFor = (chat: Chat, workers: Pick<Workers, 'start' | 'instructions'>) =>
  agentStartsWorkers(chat, workers) ? workers.instructions() : undefined

// How many of a chat's children run now (any worker, quiet or not, spawn_subagent's or an extension's): what the limit
// counts.
export const runningChildren = (parentId: string, chats: Iterable<{ info: { parentId?: string; worker?: boolean }; status: string }>) =>
  [...chats].filter((c) => c.info.parentId === parentId && c.info.worker && c.status !== 'idle').length
