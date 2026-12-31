// One-shot model calls for extensions (host.complete): on the model picked for summaries, run in the work folder's scratch folder.
// Each call is listed in the Activity (activity.ts) under request.chatId, with what was sent and the reply, and what it
// used is recorded (usage.ts).
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Extension, Usage } from '@kothar/extension-api'
import type { openAccounts } from './accounts.ts'
import type { Activity } from './activity.ts'
import { errorKindOf } from './adapters/error-kind.ts'
import type { Chat } from './chat.ts'
import { SCRATCH_FOLDER } from './checkouts.ts'
import type { openConnectivity } from './connectivity.ts'
import type { openKeepAwake } from './keep-awake.ts'
import { watchedCall } from './machine.ts'
import type { openModels } from './models.ts'
import type { Adapter, CompletionRequest, Machine } from './shared.ts'
import { type openUsage, usedText } from './usage.ts'
import { messageOf } from './util.ts'

export type OneShotCallDeps = {
  chats: ReadonlyMap<string, Chat>
  machine: Machine
  now: () => Date
  models: Pick<ReturnType<typeof openModels>, 'memory'>
  adapterFor: (engine: string) => Adapter | undefined
  /** Throws, in words for the user, when the engine is off. */
  checkEnabled: (engine: string) => void
  /** Throws, in words for the user, when none is chosen. */
  chosenWorkFolder: () => string
  sandboxIn: (dir: string) => { writable: string[]; tmpDir: string } | undefined
  accounts: Pick<ReturnType<typeof openAccounts>, 'sessionFor'>
  connectivity: Pick<ReturnType<typeof openConnectivity>, 'osOffline' | 'networkError' | 'success'>
  keepAwake: Pick<ReturnType<typeof openKeepAwake>, 'during'>
  activity: Pick<Activity, 'emit'>
  recordUsage: ReturnType<typeof openUsage<Chat>>['recordUsage']
}

export function openOneShotCalls(deps: OneShotCallDeps) {
  const { chats, machine, now, models, adapterFor, checkEnabled, chosenWorkFolder, sandboxIn, accounts, connectivity, keepAwake, activity, recordUsage } = deps

  const complete = async (request: CompletionRequest, from?: Extension) => {
    const { engine, model } = models.memory()
    const chatId = typeof request.chatId === 'string' && chats.has(request.chatId) ? request.chatId : undefined
    const { chatId: _chatId, ...call } = request
    const started = now().getTime()
    // What the call used, if the engine says, for its Activity line.
    const used: Usage[] = []
    const record = (outcome: { result?: string; error?: unknown }) =>
      activity.emit(chatId, () => ({
        kind: 'model',
        ...(from && { by: from }),
        title: `Called ${model ?? 'a model'}${engine ? ` on ${adapterFor(engine)?.name ?? engine}` : ''}`,
        ...(model && { model }),
        detail: `${((now().getTime() - started) / 1000).toFixed(1)} s${request.schema ? ', asked for JSON' : ''}${usedText(used)}`,
        sections: [
          { label: 'Instructions (system)', text: request.system },
          { label: 'Prompt', text: request.prompt },
        ],
        ...(outcome.result !== undefined && { result: outcome.result }),
        ...(outcome.error !== undefined && { error: outcome.error instanceof Error ? outcome.error.message : String(outcome.error) }),
      }))
    try {
      const adapter = engine === undefined ? undefined : adapterFor(engine)
      if (!adapter?.complete || model === undefined) throw new Error('No engine that is on can write summaries')
      checkEnabled(adapter.id)
      const cwd = join(chosenWorkFolder(), SCRATCH_FOLDER)
      mkdirSync(cwd, { recursive: true })
      const sandbox = sandboxIn(cwd)
      const onUsage = (usage: Usage) => {
        used.push(usage)
        recordUsage(chatId === undefined ? undefined : chats.get(chatId), { model, ...usage }, {
          engine: adapter.id,
          source: 'complete',
          extension: from?.id,
        })
      }
      const options = { ...call, cwd, model, ...accounts.sessionFor(adapter.id), ...(sandbox && { sandbox }), onUsage }
      // The computer says it's offline: the call isn't made, and the caller waits for host.whenOnline.
      if (connectivity.osOffline()) throw Object.assign(new Error("You're offline"), { kind: 'offline' })
      // A call the computer slept through rejects with kind 'slept', so callers retry it rather than count a failure;
      // one that failed on the network, with kind 'offline', so they wait until Kothar is back online.
      const result = await keepAwake.during(() => watchedCall(() => adapter.complete!(machine, options), call.timeoutMs)).catch((error: unknown) => {
        const kind = error instanceof Object ? (error as { kind?: unknown }).kind : undefined
        if (kind === undefined && errorKindOf(messageOf(error)) === 'network') {
          connectivity.networkError()
          throw Object.assign(error instanceof Error ? error : new Error(String(error)), { kind: 'offline' })
        }
        throw error
      })
      connectivity.success()
      record({ result })
      return result
    } catch (error) {
      record({ error })
      throw error
    }
  }

  return { complete }
}
