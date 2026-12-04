// Which model writes memory summaries (summaryPick): the cheapest an engine that's on offers, unless the user picked
// one in Settings → Engines → Models → Summaries, and the cheapest again whenever that pick can't run.
import { describe, expect, it } from 'vitest'
import { openModels } from './models.ts'
import { summaryPick, type EngineInfo } from './shared.ts'

const engine = (id: string, models: string[], extra: Partial<EngineInfo> = {}): EngineInfo => ({
  id,
  enabled: true,
  installed: true,
  signedIn: true,
  completes: true,
  models: models.map((m) => ({ id: m, label: m })),
  ...extra,
})
const claude = engine('claude-code', ['claude-opus-5-5', 'claude-haiku-5-5'])
const codex = engine('codex', ['gpt-6', 'gpt-6-luna'])

describe('summaryPick', () => {
  it('runs on the cheapest model an engine that is on offers when nothing is picked', () => {
    expect(summaryPick([claude, codex])).toEqual({
      engine: 'claude-code',
      model: 'claude-haiku-5-5',
      cheapest: { engine: 'claude-code', model: 'claude-haiku-5-5' },
    })
    // An engine that's off, or can't make one-shot calls, is skipped.
    expect(summaryPick([{ ...claude, enabled: false }, codex])).toMatchObject({ engine: 'codex', model: 'gpt-6-luna' })
    expect(summaryPick([{ ...claude, completes: undefined }, codex])).toMatchObject({ engine: 'codex', model: 'gpt-6-luna' })
    expect(summaryPick([engine('pi', ['local'])])).toEqual({ cheapest: {} })
  })

  it('runs on the saved pick while it can run', () => {
    expect(summaryPick([claude, codex], { engine: 'codex', model: 'gpt-6' })).toEqual({
      engine: 'codex',
      model: 'gpt-6',
      cheapest: { engine: 'claude-code', model: 'claude-haiku-5-5' },
    })
    // An engine still detecting its models keeps the saved model.
    expect(summaryPick([claude, { ...codex, models: undefined }], { engine: 'codex', model: 'gpt-6' })).toMatchObject({ engine: 'codex', model: 'gpt-6' })
  })

  it('falls back to the cheapest, and says so, when the saved pick cannot run', () => {
    const fallback = { engine: 'claude-code', model: 'claude-haiku-5-5', cheapest: { engine: 'claude-code', model: 'claude-haiku-5-5' }, unavailable: true }
    expect(summaryPick([claude, { ...codex, enabled: false }], { engine: 'codex', model: 'gpt-6' })).toEqual(fallback)
    expect(summaryPick([claude, codex], { engine: 'codex', model: 'gpt-5' })).toEqual(fallback)
    expect(summaryPick([claude], { engine: 'gone', model: 'x' })).toEqual(fallback)
    expect(summaryPick([claude, { ...codex, completes: undefined }], { engine: 'codex', model: 'gpt-6' })).toEqual(fallback)
  })
})

describe('models.memory', () => {
  it('hands the core the same pick, the cheapest when the saved one cannot run', () => {
    const settings = { engines: { 'claude-code': true, codex: true }, memory: { engine: 'codex', model: 'gpt-6' } }
    let engines = [claude, codex]
    const models = openModels({ settings, save: () => {}, engines: () => engines, defaultEngine: 'claude-code', broadcast: () => {} })
    expect(models.memory()).toEqual({ engine: 'codex', model: 'gpt-6' })
    engines = [claude, { ...codex, enabled: false }]
    expect(models.memory()).toEqual({ engine: 'claude-code', model: 'claude-haiku-5-5' })
  })
})
