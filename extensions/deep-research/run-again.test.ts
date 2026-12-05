import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { ExtensionView } from '@kothar/extension-api'
import type { ClientMessage } from '@kothar/core/shared'
import { until } from '@kothar/core/test-wait'
import { settingsLinkOf } from './index.ts'
import { button, nodeOf, nodes, seedRun, start, texts } from './test-core.ts'

const MODELS_ERROR = 'Nothing in the Searching model list can run. Add a model or turn its engine on in Settings → Engines → Models.'

async function space() {
  const core = await start()
  const site = core.create('Site')
  const card = async (key: string): Promise<ExtensionView> => {
    await core.handle({ type: 'extension.noteView.get', chatId: site, extension: 'deep-research', noteView: 'run', key })
    const drawn = core.messages.findLast((m) => m.type === 'extension.noteView' && m.chatId === site && m.key === key)
    if (drawn?.type !== 'extension.noteView' || !drawn.view) throw new Error('no card')
    return drawn.view
  }
  const act = (key: string, action: { name: string; value?: unknown }) =>
    core.handle({ type: 'extension.noteView.action', chatId: site, extension: 'deep-research', noteView: 'run', key, action } as ClientMessage)
  const runs = () => readdirSync(join(core.garage, 'extensions', 'deep-research', 'runs', site)).filter((f) => f.endsWith('.json'))
  const read = (file: string) => JSON.parse(readFileSync(join(core.garage, 'extensions', 'deep-research', 'runs', site, file), 'utf8'))
  return { ...core, site, card, act, runs, read }
}

const seedFailed = (garage: string, spaceId: string, id: string, extra: Record<string, unknown> = {}) => {
  seedRun(garage, { id, spaceId, question: 'Which hosted search fits 20k products?', phase: 'failed', startedAt: '2026-11-28T10:00:00.000Z' })
  const file = join(garage, 'extensions', 'deep-research', 'runs', spaceId, `${id}.json`)
  const run = JSON.parse(readFileSync(file, 'utf8'))
  writeFileSync(file, JSON.stringify({ ...run, depth: 'thorough', error: MODELS_ERROR, ...extra }))
}

it('offers Run again on a failed card, which researches the same question at the same depth with a card of its own', async () => {
  const t = await space()
  seedFailed(t.garage, t.site, 'old')
  const card = await t.card('old')
  expect(button(card, 'Run again')).toMatchObject({ variant: 'primary', action: { name: 'again' } })
  await t.act('old', { name: 'again' })
  await until(() => t.runs().length === 2)
  const next = t.runs().map(t.read).find((r) => r.id !== 'old')
  expect(next).toMatchObject({ question: 'Which hosted search fits 20k products?', depth: 'thorough', chatId: t.site })
  expect(t.chat(t.site).entries.findLast((e) => e.type === 'extension.note')).toMatchObject({ view: { id: 'run', key: next.id } })
})

it('offers Run again on a stopped card too, beside its partial report, but not on a finished one', async () => {
  const t = await space()
  seedRun(t.garage, { id: 'stopped', spaceId: t.site, question: 'Delivery estimates?', phase: 'stopped', startedAt: '2026-11-28T10:00:00.000Z', report: true })
  seedRun(t.garage, { id: 'done', spaceId: t.site, question: 'Cheapest host?', phase: 'done', startedAt: '2026-11-28T09:00:00.000Z', report: true })
  const stopped = await t.card('stopped')
  expect(button(stopped, 'Open report')?.variant).toBe('primary')
  expect(button(stopped, 'Run again')?.variant).toBe('normal')
  expect(button(await t.card('done'), 'Run again')).toBeUndefined()
})

it('links to the place in Settings an error names', async () => {
  expect(settingsLinkOf(MODELS_ERROR)).toEqual({ type: 'link', text: 'Open Engines → Models', url: 'kothar:settings/models' })
  expect(settingsLinkOf('Choose a work folder first, in Settings → General')).toMatchObject({ url: 'kothar:settings/general' })
  expect(settingsLinkOf('Turn it on again in Settings → Community extensions to allow that.')).toMatchObject({ url: 'kothar:settings/community-extensions' })
  expect(settingsLinkOf('The page took too long to load.')).toBeUndefined()
  const t = await space()
  seedFailed(t.garage, t.site, 'old')
  const card = await t.card('old')
  expect(texts(card)).toContain(MODELS_ERROR)
  expect(nodeOf(card, 'link')).toMatchObject({ url: 'kothar:settings/models' })
})

it('gives failed and stopped rows in Research a Run again that opens the new run’s card', async () => {
  const t = await space()
  seedFailed(t.garage, t.site, 'old')
  const view = await t.popup(t.site)
  const row = nodeOf(view, 'list')!.items.find((i) => i.key === `${t.site}/old`)!
  expect(row.button).toMatchObject({ label: 'Run again', action: { name: 'again', value: { space: t.site, run: 'old' } } })
  // A failed row with no report opens its card in the chat.
  expect(row.action).toMatchObject({ name: 'open' })
  await t.popup(t.site, row.button!.action as { name: string; value: unknown })
  await until(() => t.runs().length === 2)
  expect(t.messages).toContainEqual(expect.objectContaining({ type: 'extension.panel.close', chatId: t.site, panel: 'history' }))
})

it('says inline where New research runs, and starts each one at Settings’ depth (a new install’s: quick)', async () => {
  const t = await space()
  let view = await t.popup(t.site, { name: 'compose' })
  expect(texts(view)).toContain('It runs in “Site”, and its card shows progress there.')
  expect(nodes(view).find((n) => n.type === 'heading' && n.text === 'New research')).toMatchObject({ text: 'New research' })
  expect(nodes(view).some((n) => n.type === 'heading' && 'hint' in n && n.hint)).toBe(false)
  expect(nodeOf(view, 'breadcrumb')).toMatchObject({ label: 'Research folders' })
  const depth = () => nodes(view).find((n): n is Extract<ExtensionView, { type: 'segmented' }> => n.type === 'segmented' && n.label === 'Depth')!
  expect(depth().value).toBe('standard')
  expect(nodes(view).find((n) => n.type === 'link')).toMatchObject({ text: 'Default in Settings', url: 'kothar:settings/extension:deep-research' })
  view = await t.popup(t.site, { name: 'depth', value: 'thorough' })
  expect(depth().value).toBe('thorough')
  await t.popup(t.site, { name: 'back' })
  view = await t.popup(t.site, { name: 'compose' })
  expect(depth().value).toBe('standard')
})

it('shows a badge on a report only when it’s partial, and the dock the popup’s where and when line', async () => {
  const t = await space()
  seedRun(t.garage, { id: 'full', spaceId: t.site, question: 'Cheapest host?', phase: 'done', startedAt: '2026-11-28T10:00:00.000Z', report: true })
  let view = await t.popup(t.site)
  expect(nodes(view).filter((n) => n.type === 'badge')).toEqual([])
  expect(texts(view).some((s) => s.startsWith('Site · 0 sources'))).toBe(true)
  await t.act('full', { name: 'report' })
  view = await t.dock(t.site)
  expect(nodes(view).filter((n) => n.type === 'badge')).toEqual([])
  expect(texts(view).some((s) => s.startsWith('Site · 0 sources'))).toBe(true)
  // The title is a heading above the report's Markdown, which then starts with its body.
  expect(nodeOf(view, 'heading')).toMatchObject({ text: 'Cheapest host?' })
  expect(nodeOf(view, 'markdown')!.text).not.toMatch(/^# /)

  const partial = JSON.parse(readFileSync(join(t.garage, 'extensions', 'deep-research', 'runs', t.site, 'full.json'), 'utf8'))
  writeFileSync(join(t.garage, 'extensions', 'deep-research', 'runs', t.site, 'full.json'), JSON.stringify({ ...partial, partial: 'Stopped early' }))
  view = await t.dock(t.site)
  expect(nodes(view).filter((n) => n.type === 'badge')).toEqual([expect.objectContaining({ text: 'Partial report', tone: 'warning' })])
})

it('says quietly who started a run in its where and when line, with nothing on hover', async () => {
  const t = await space()
  seedRun(t.garage, { id: 'bar', spaceId: t.site, question: 'Cheapest host?', phase: 'done', startedAt: '2026-11-28T10:00:00.000Z', report: true, startedBy: 'bar' })
  seedRun(t.garage, { id: 'old', spaceId: t.site, question: 'Older host?', phase: 'done', startedAt: '2026-11-27T10:00:00.000Z', report: true })
  const meta = (view: ExtensionView) => nodes(view).find((n): n is Extract<ExtensionView, { type: 'text' }> => n.type === 'text' && n.text.startsWith('Site · 0 sources'))
  let view = await t.popup(t.site)
  expect(meta(view)).toMatchObject({ text: expect.stringMatching(/ · Started by you$/), tone: 'muted' })
  expect(meta(view)!.hint).toBeUndefined()
  // A run saved before this has no one to name.
  view = await t.popup(t.site, { name: 'read', value: { space: t.site, run: 'old' } })
  expect(meta(view)!.text).not.toContain('Started by')
})
