// What Kothar knows of each engine: whether it's installed, signed in and which models it has, as it was last detected,
// and whether the user has it on. Which engine and model a chat runs on is models.ts's.
import type { Adapter, CoreMessage, EngineInfo, Machine } from './shared.ts'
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
  broadcast: (message: CoreMessage) => void
}

export function openEngineStatus({ adapters, adapterFor, machine, settings, acpAgentOf, broadcast }: EngineStatusDeps) {
  const detected = new Map<string, Omit<EngineInfo, 'id' | 'enabled'>>()
  // How messages the user reads name an engine: "Claude Code", not its id "claude-code".
  const engineLabel = (engine: string) => adapterFor(engine)?.name ?? engine
  const isEnabled = (engine: string) => settings.engines[engine] === true
  const checkEnabled = (engine: string) => {
    if (!isEnabled(engine)) throw new Error(`${engineLabel(engine)} is off. Turn it on in Settings.`)
  }
  const engineInfo = (id: string): EngineInfo => {
    const status = detected.get(id) ?? { installed: false, signedIn: false }
    const { name, steering, install, complete, limits, limitResets, usage } = adapterFor(id) ?? {}
    const acp = acpAgentOf(id)
    return {
      id,
      ...(name && { name }),
      enabled: isEnabled(id),
      ...status,
      ...(steering && { steering }),
      ...(acp && { acp }),
      ...(install && { install }),
      ...(complete && { completes: true }),
      ...(limits && { limits: true as const }),
      ...(limitResets && { limitResets }),
      ...(usage && { usageCommand: true as const }),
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
  const offersModel = (engine: string, model?: string) => detected.get(engine)?.models?.some((m) => m.id === model) === true

  return {
    engineLabel,
    checkEnabled,
    engineInfo,
    engineInfos,
    detectEngine,
    /** Drops what was detected of an engine the user removed. */
    forgetEngine: (engine: string) => void detected.delete(engine),
    offersModel,
  }
}
