import { expect, it } from 'vitest'
import type { ExtensionView } from '@kothar/extension-api'
import type { ClientMessage } from '@kothar/core/shared'
import { until } from '@kothar/core/test-wait'
import { nodeOf, seedRun, start } from './test-core.ts'

const split = (view: ExtensionView) => {
  if (view.type !== 'split') throw new Error(`Not a split: ${view.type}`)
  return view
}
// The report being read: its title (drawn as a heading above the Markdown) and its body.
const reading = (view: ExtensionView) => {
  const main = split(view).main
  const body = nodeOf(main, 'markdown')?.text
  return body === undefined ? undefined : `# ${nodeOf(main, 'heading')?.text}\n${body}`
}

it('opens Research from its launcher or keys on this space’s list, not the report read last', async () => {
  const t = await start()
  const site = t.create('Site')
  const trip = t.create('Trip')
  seedRun(t.garage, { id: 'host', spaceId: site, question: 'Cheapest host?', phase: 'done', startedAt: '2026-11-28T10:00:00.000Z', report: true })
  seedRun(t.garage, { id: 'fonts', spaceId: site, question: 'Variable fonts?', phase: 'done', startedAt: '2026-11-27T10:00:00.000Z', report: true })
  seedRun(t.garage, { id: 'rail', spaceId: trip, question: 'Interrail pass?', phase: 'done', startedAt: '2026-11-20T10:00:00.000Z', report: true })
  // Every space, an older report read, then New research begun.
  await t.popup(site, { name: 'folder', value: trip })
  let view = await t.popup(site, { name: 'read', value: { space: trip, run: 'rail' } })
  expect(reading(view)).toMatch(/^# Interrail pass\?/)
  expect(split(view).open).toBe(true)
  // A redraw, or a card's or a row's popup: as it was.
  view = await t.popup(site)
  expect(reading(view)).toMatch(/^# Interrail pass\?/)
  // From its launcher: this space, its newest report beside the list, and the list in a narrow window.
  const seen = t.messages.filter((m) => m.type === 'extension.panel' && m.chatId === site).length
  t.handle({ type: 'extension.panel.get', chatId: site, extension: 'deep-research', panel: 'history', opened: true } as ClientMessage)
  await until(() => t.messages.filter((m) => m.type === 'extension.panel' && m.chatId === site).length > seen)
  const shown = t.messages.findLast((m) => m.type === 'extension.panel' && m.chatId === site)
  view = shown?.type === 'extension.panel' ? shown.view! : view
  expect(split(view).open).toBe(false)
  expect(nodeOf(split(view).side, 'breadcrumb')!.items.at(-1)!.label).toBe('Site')
  expect(nodeOf(view, 'list')!.items.map((i) => i.label)).toEqual(['Cheapest host?', 'Variable fonts?'])
  expect(reading(view)).toMatch(/^# Cheapest host\?/)
})
