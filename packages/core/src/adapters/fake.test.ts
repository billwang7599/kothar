// The fake engine in the dev setup (`npm run dev`) lists a model memory summaries accept, so the dev window doesn't
// say "Memory: summaries can't be written" on every start; a plain fake engine, as tests open it, lists none.
import { describe, expect, it } from 'vitest'
import { summaryPick, type EngineInfo, type Machine } from '../shared.ts'
import { createFakeAdapter, FAKE_MODELS, FAKE_SUMMARY_MODEL } from './fake.ts'

const info = async (adapter: ReturnType<typeof createFakeAdapter>): Promise<EngineInfo> => {
  const status = await adapter.detect({} as Machine)
  return {
    ...status,
    id: adapter.id,
    enabled: true,
    completes: adapter.complete !== undefined,
    models: (status.models ?? []).map((id) => ({ id, label: id })),
  }
}

describe('fake engine summary model', () => {
  it('the dev setup picks a summary model on the fake engine alone', async () => {
    const dev = await info(createFakeAdapter(undefined, undefined, { steering: true, kotharMcp: true }))
    expect(summaryPick([dev])).toMatchObject({ engine: 'fake', model: FAKE_SUMMARY_MODEL })
  })

  it('a plain fake engine still lists only its own models, so summaries stay off', async () => {
    const plain = await info(createFakeAdapter([], 0))
    expect(plain.models?.map((m) => m.id)).toEqual(FAKE_MODELS)
    expect(summaryPick([plain])).toEqual({ cheapest: {} })
  })
})
