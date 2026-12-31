// What Kothar knows of each engine: whether it's installed, signed in and which models it has, as it was last detected,
// and whether the user has it on. Which engine and model a chat runs on is models.ts's.
import type { Detected, openEnginesSeen } from './engines-seen.ts'
import type { Adapter, CoreMessage, EngineInfo, LocalModels, Machine } from './shared.ts'
import type { Settings } from './settings-type.ts'
import { nameModels } from './models.ts'
import { messageOf } from './util.ts'

export type EngineStatusDeps = {
  /** Every engine offered, which the user's ACP agents join and leave (acp-agents.ts). */
  adapters: readonly Adapter[]
  adapterFor: (engine: string) => Adapter | undefined
  machine: Machine
  settings: Pick<Settings, 'engines'>
  /** What the user set for an ACP agent they added; undefined for any other engine. */
  acpAgentOf: (engine: string) => EngineInfo['acp']
  /** The local model server added for an engine (accounts.ts), if it runs local models and has one. */
  localModelsOf: (engine: string) => LocalModels | undefined
  broadcast: (message: CoreMessage) => void
  /** What engines answered at the last start (engines-seen.ts). */
  seen: ReturnType<typeof openEnginesSeen>
}

export function openEngineStatus({ adapters, adapterFor, machine, settings, acpAgentOf, localModelsOf, broadcast, seen }: EngineStatusDeps) {
  const detected = seen.last()
  // How messages the user reads name an engine: "Claude Code", not its id "claude-code".
  const engineLabel = (engine: string) => adapterFor(engine)?.name ?? engine
  const isEnabled = (engine: string) => settings.engines[engine] === true
  const checkEnabled = (engine: string) => {
    if (!isEnabled(engine)) throw new Error(`${engineLabel(engine)} is off. Turn it on in Settings.`)
  }
  // An engine as detected, with its local server's models that can call tools after its own, named as the server names
  // them. One means it can run, signed in or not.
  const statusOf = (id: string): Detected => {
    const status = detected.get(id) ?? { installed: false, signedIn: false }
    const modelId = adapterFor(id)?.localModels?.modelId
    const local = modelId && status.installed && localModelsOf(id)?.models.filter((m) => m.tools)
    if (!local || !local.length) return status
    const options = local.map((m) => ({ id: modelId(m.id), label: m.id, thinking: [] }))
    return { ...status, signedIn: true, models: [...(status.models ?? []), ...options] }
  }
  const engineInfo = (id: string): EngineInfo => {
    const status = statusOf(id)
    const { name, steering, install, about, needs, update, complete, limits, limitResets, usage, localModels } = adapterFor(id) ?? {}
    const acp = acpAgentOf(id)
    return {
      id,
      ...(name && { name }),
      enabled: isEnabled(id),
      ...status,
      ...(steering && { steering }),
      ...(acp && { acp }),
      ...(install && { install }),
      ...(about && { about }),
      ...(needs && { needs }),
      ...(update && { update }),
      ...(complete && { completes: true }),
      ...(limits && { limits: true as const }),
      ...(limitResets && { limitResets }),
      ...(usage && { usageCommand: true as const }),
      ...(localModels && { localModels: true as const }),
    }
  }
  const engineInfos = () => adapters.map((adapter) => engineInfo(adapter.id))
  const detectEngine = async (adapter: Adapter) => {
    try {
      detected.set(adapter.id, nameModels(await adapter.detect(machine)))
    } catch (error) {
      detected.set(adapter.id, { installed: false, signedIn: false, detail: messageOf(error) })
    }
    broadcast({ type: 'engine.updated', engine: engineInfo(adapter.id) })
  }
  // An engine that's on counts on its answer: one not ready last time may be now, and a window mustn't open on "not
  // installed" or "not signed in" that is gone a second later. With none on, setup comes next, which shows them all.
  const unsure = () => {
    if (!adapters.some(({ id }) => isEnabled(id))) return [...adapters]
    return adapters.filter(({ id }) => {
      const { installed, signedIn } = statusOf(id)
      return !detected.has(id) || (isEnabled(id) && !(installed && signedIn))
    })
  }
  // The engines a start asks: those that are on. One that's off isn't started, as it may contact its maker to answer; its
  // last answer stands until it's turned on. It's asked while that answer can't stand for it: never met, or not installed
  // then, when a look finds nothing to run, or that it's here now. With none on, setup comes next and shows them all.
  const toAsk = () => {
    if (!adapters.some(({ id }) => isEnabled(id))) return [...adapters]
    return adapters.filter(({ id }) => isEnabled(id) || !detected.get(id)?.installed)
  }
  const offersModel = (engine: string, model?: string) => statusOf(engine).models?.some((m) => m.id === model) === true

  return {
    engineLabel,
    checkEnabled,
    engineInfo,
    engineInfos,
    detectEngine,
    /** The engines whose last answer isn't enough to open a window on. */
    unsure,
    toAsk,
    /** Keeps what engines answered for the next start. */
    keepSeen: () => seen.keep(new Map(adapters.flatMap(({ id }) => (detected.has(id) ? [[id, detected.get(id)!] as const] : [])))),
    /** Drops what was detected of an engine the user removed. */
    forgetEngine: (engine: string) => void detected.delete(engine),
    offersModel,
  }
}
