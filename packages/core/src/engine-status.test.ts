import { describe, expect, it } from 'vitest'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openEngineStatus } from './engine-status.ts'
import type { Adapter, CoreMessage, EngineInfo } from './shared.ts'

const adapterOf = (id: string, more: Partial<Adapter> = {}) =>
  ({ id, detect: async () => ({ installed: true, signedIn: true, models: ['small'] }), ...more }) as unknown as Adapter

function start(adapters: Adapter[], engines: Record<string, boolean> = {}, acp?: EngineInfo['acp']) {
  const messages: CoreMessage[] = []
  const settings = { engines }
  const status = openEngineStatus({
    adapters,
    adapterFor: (engine) => adapters.find((adapter) => adapter.id === engine),
    machine: sandboxingMachine,
    settings,
    acpAgentOf: () => acp,
    localModelsOf: () => undefined,
    broadcast: (message) => messages.push(message),
    seen: { last: () => new Map(), keep: () => {} },
  })
  return { ...status, messages, settings }
}

describe('engine status', () => {
  it('reads as not installed until it is detected, then tells every window what was found', async () => {
    const one = adapterOf('one')
    const t = start([one], { one: true })
    expect(t.engineInfos()).toEqual([{ id: 'one', enabled: true, installed: false, signedIn: false }])
    await t.detectEngine(one)
    expect(t.engineInfo('one')).toMatchObject({ installed: true, signedIn: true, models: [{ id: 'small' }] })
    expect(t.messages).toEqual([{ type: 'engine.updated', engine: t.engineInfo('one') }])
    expect(t.offersModel('one', 'small')).toBe(true)
    expect(t.offersModel('one', 'large')).toBe(false)
  })

  it('keeps why a detection failed instead of throwing', async () => {
    const broken = adapterOf('broken', { detect: () => Promise.reject(new Error('It crashed')) })
    const t = start([broken])
    await t.detectEngine(broken)
    expect(t.engineInfo('broken')).toMatchObject({ installed: false, signedIn: false, detail: 'It crashed' })
  })

  it('forgets a removed engine, so one added again under its id starts undetected', async () => {
    const one = adapterOf('one')
    const t = start([one])
    await t.detectEngine(one)
    t.forgetEngine('one')
    expect(t.engineInfo('one').installed).toBe(false)
    expect(t.offersModel('one', 'small')).toBe(false)
  })

  it('names an engine that is off as the user knows it, and lets one that is on through', () => {
    const t = start([adapterOf('one', { name: 'Engine One' }), adapterOf('two')])
    expect(() => t.checkEnabled('one')).toThrow('Engine One is off. Turn it on in Settings.')
    expect(() => t.checkEnabled('two')).toThrow('two is off. Turn it on in Settings.')
    t.settings.engines = { one: true }
    expect(() => t.checkEnabled('one')).not.toThrow()
  })
})
