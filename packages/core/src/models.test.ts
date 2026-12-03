import { describe, expect, it } from 'vitest'
import type { Chat } from './chat.ts'
import { followModels, nameModels, openModels, type ModelSettings } from './models.ts'
import type { ChatInfo, EngineInfo, Run } from './shared.ts'

describe('nameModels', () => {
  it('names Claude models, drops dated snapshots and keeps each provider together, newest first', () => {
    const named = nameModels({
      installed: true,
      signedIn: true,
      models: ['claude-sonnet-4-5', 'claude-opus-5-5', 'claude-haiku-4-5-20251001', 'other/model', 'claude-opus-4'],
      defaultModel: 'claude-haiku-4-5-20251001',
    })
    expect(named.models?.map((m) => m.label)).toEqual(['Opus 5.5', 'Opus 4', 'Sonnet 4.5', 'other/model'])
    // A default that was dropped falls back to the first model.
    expect(named.defaultModel).toBe('claude-opus-5-5')
  })
})

describe('followModels', () => {
  const chatOf = (info: Partial<ChatInfo>, status: Chat['status'] = 'idle', shownRun?: string) =>
    ({ info: { id: 'c', name: 'c', folders: [], files: [], engine: 'a', archived: false, createdAt: '', ...info }, status, shownRun }) as Chat

  it('moves an idle chat that follows its list to the engine the list picks, and reshows any other whose run changed', () => {
    const run: Run = { engine: 'b', model: 'm' }
    const moved: string[] = []
    const shown: string[] = []
    const deps = {
      runOf: () => run,
      setEngine: (chat: Chat, engine: string) => void moved.push(`${chat.info.name}->${engine}`),
      showRun: (chat: Chat) => void shown.push(chat.info.name),
    }
    followModels(
      [
        chatOf({ name: 'follows' }),
        chatOf({ name: 'pinned', model: 'x' }),
        chatOf({ name: 'busy' }, 'running'),
        chatOf({ name: 'same', model: 'x' }, 'idle', JSON.stringify(run)),
      ],
      deps,
    )
    expect(moved).toEqual(['follows->b'])
    expect(shown).toEqual(['pinned', 'busy'])
  })
})

describe('skipped engines', () => {
  const engine = (id: string): EngineInfo => ({ id, installed: true, signedIn: true, enabled: true, models: [{ id: 'm1', label: 'm1' }, { id: 'm2', label: 'm2' }] })
  const setup = () => {
    const clock = { now: 1_000 }
    const settings: ModelSettings = {
      engines: { a: true, b: true },
      models: { chat: [{ engine: 'a', model: 'm1', thinking: 'high' }, { engine: 'a', model: 'm2', thinking: 'high' }, { engine: 'b', model: 'm2', thinking: 'high' }] },
    }
    const models = openModels({ settings, save: () => {}, engines: () => [engine('a'), engine('b')], defaultEngine: 'a', broadcast: () => {}, now: () => clock.now })
    return { clock, models }
  }

  it('passes over every row on a skipped engine until its time is up, then goes back to the first', () => {
    const { clock, models } = setup()
    expect(models.runOf({ engine: 'a' })).toMatchObject({ engine: 'a', model: 'm1' })
    models.skip('a', 2_000)
    expect(models.runOf({ engine: 'a' })).toMatchObject({ engine: 'b', model: 'm2' })
    clock.now = 2_000
    expect(models.runOf({ engine: 'a' })).toMatchObject({ engine: 'a', model: 'm1' })
    expect(models.skips().size).toBe(0)
  })

  it('lets a chat’s own pick on a skipped engine give way to its list, and keeps the engine when nothing else runs', () => {
    const { models } = setup()
    models.skip('a', 2_000)
    expect(models.runOf({ engine: 'a', model: 'm2' })).toMatchObject({ engine: 'b', model: 'm2' })
    models.skip('b', 2_000)
    // Nothing else can run: the chat runs as it would have, and shows its engine's own error.
    expect(models.runOf({ engine: 'a' })).toMatchObject({ engine: 'a', model: 'm1' })
  })

  it('ends a skip given a time already past', () => {
    const { models } = setup()
    models.skip('a', 2_000)
    models.skip('a', 500)
    expect(models.runOf({ engine: 'a' })).toMatchObject({ engine: 'a', model: 'm1' })
  })
})
