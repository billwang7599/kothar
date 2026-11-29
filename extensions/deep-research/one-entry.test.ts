import { expect, it } from 'vitest'
import type { ExtensionView } from '@kothar/extension-api'
import { button, listed, nodeOf, nodes, seedRun, start, texts } from './test-core.ts'

const split = (view: ExtensionView) => {
  if (view.type !== 'split') throw new Error(`Not a split: ${view.type}`)
  return view
}
const heading = (view: ExtensionView) => nodeOf(split(view).side, 'heading')!.text
const scope = (view: ExtensionView) => nodeOf(view, 'segmented')
const selected = (view: ExtensionView) => nodeOf(view, 'list')!.items.find((i) => i.selected)?.label
const reading = (view: ExtensionView) => nodeOf(split(view).main, 'markdown')?.text

async function twoSpaces() {
  const core = await start()
  const site = core.create('Site')
  const trip = core.create('Trip')
  seedRun(core.garage, { id: 'host', spaceId: site, question: 'Cheapest host?', phase: 'done', startedAt: '2026-11-28T10:00:00.000Z', report: true })
  seedRun(core.garage, { id: 'fonts', spaceId: site, question: 'Variable fonts?', phase: 'done', startedAt: '2026-11-27T10:00:00.000Z', report: true })
  seedRun(core.garage, { id: 'cookies', spaceId: site, question: 'Cookie banners?', phase: 'failed', startedAt: '2026-11-26T10:00:00.000Z' })
  seedRun(core.garage, { id: 'seo', spaceId: site, question: 'Web vitals?', phase: 'stopped', startedAt: '2026-11-25T10:00:00.000Z' })
  seedRun(core.garage, { id: 'rail', spaceId: trip, question: 'Interrail pass?', phase: 'done', startedAt: '2026-11-20T10:00:00.000Z', report: true })
  seedRun(core.garage, { id: 'heat', spaceId: core.main, question: 'Heat pumps?', phase: 'done', startedAt: '2026-11-24T10:00:00.000Z', report: true })
  return { ...core, site, trip }
}

it('has one launcher, with the composer mode’s icon, and no sidebar tab even once a space has research', async () => {
  const { site, panels } = await twoSpaces()
  expect(panels(site)).toEqual([
    expect.objectContaining({ id: 'report', placement: 'dock', tab: false }),
    expect.objectContaining({ id: 'history', title: 'Research', icon: 'search', placement: 'popup', launcher: true, shortcut: 'Mod+Shift+D' }),
  ])
})

it('opens on this space’s runs, its newest report beside the list, and offers All spaces', async () => {
  const { site, popup } = await twoSpaces()
  const view = await popup(site)
  expect(heading(view)).toBe('Site')
  expect(listed(view)).toEqual(['Cheapest host?', 'Variable fonts?', 'Cookie banners?', 'Web vitals?'])
  expect(scope(view)).toMatchObject({ value: 'here', options: [{ value: 'here', label: 'This space' }, { value: 'all', label: 'All spaces' }] })
  expect(reading(view)).toContain('# Cheapest host?')
  expect(selected(view)).toBe('Cheapest host?')
  expect(button(view, 'New research')).toMatchObject({ variant: 'primary' })
  const all = await popup(site, { name: 'here', value: 'all' })
  expect(heading(all)).toBe('All research')
  expect(listed(all)).toEqual(['Cheapest host?', 'Variable fonts?', 'Cookie banners?', 'Web vitals?', 'Heat pumps?', 'Interrail pass?'])
  expect(nodeOf(all, 'list')!.items.at(-1)!.detail).toMatch(/^Done · Trip · /)
})

it('shows every space’s runs in Home, with no This space choice', async () => {
  const { main, popup } = await twoSpaces()
  const view = await popup(main)
  expect(heading(view)).toBe('All research')
  expect(scope(view)).toBeUndefined()
  expect(listed(view)).toHaveLength(6)
  expect(await popup(main, { name: 'here', value: 'here' }).then(heading)).toBe('All research')
})

it('reads a finished run’s report in the popup with one click', async () => {
  const { site, popup } = await twoSpaces()
  const row = nodeOf(await popup(site), 'list')!.items.find((i) => i.label === 'Variable fonts?')!
  expect(row.action).toEqual({ name: 'read', value: { space: site, run: 'fonts' } })
  const view = await popup(site, row.action)
  expect(reading(view)).toContain('# Variable fonts?')
  expect(selected(view)).toBe('Variable fonts?')
  expect(split(view).open).toBe(true)
  expect(button(view, 'Beside chat')).toMatchObject({ action: { name: 'beside', value: { space: site, run: 'fonts' } } })
})

it('docks the report beside the chat with Beside chat, another space’s too, and closes the popup', async () => {
  const { site, trip, popup, dock, messages } = await twoSpaces()
  await popup(site, { name: 'here', value: 'all' })
  await popup(site, { name: 'read', value: { space: trip, run: 'rail' } })
  await popup(site, { name: 'evidence', value: 'rail' })
  await popup(site, { name: 'beside', value: { space: trip, run: 'rail' } })
  expect(messages).toContainEqual(expect.objectContaining({ type: 'extension.panel.close', chatId: site, panel: 'history' }))
  expect(messages).toContainEqual(expect.objectContaining({ type: 'extension.panel.show', chatId: site, panel: 'report', placement: 'dock' }))
  const docked = await dock(site)
  expect(texts(docked)).toContain('Interrail pass?')
  expect(nodes(docked).some((n) => n.type === 'badge' && n.text === 'Evidence')).toBe(true)
})

it('opens a failed or stopped run’s chat at its card instead of reading it', async () => {
  const { site, popup, host, chat, messages } = await twoSpaces()
  for (const id of ['cookies', 'seo']) host().note(site, `Deep research: ${id}`, { view: { id: 'run', key: id } })
  const rows = nodeOf(await popup(site), 'list')!.items
  for (const [label, id] of [['Cookie banners?', 'cookies'], ['Web vitals?', 'seo']] as const) {
    const row = rows.find((i) => i.label === label)!
    expect(row.action).toEqual({ name: 'open', value: { space: site, run: id } })
    expect(row.detail).toMatch(label === 'Web vitals?' ? /^Stopped · / : /^Failed · /)
    await popup(site, row.action)
    const entry = chat(site).entries.findLastIndex((e) => e.type === 'extension.note' && e.view?.key === id)
    expect(messages.findLast((m) => m.type === 'extension.chat.open')).toEqual({ type: 'extension.chat.open', extension: 'deep-research', chatId: site, entry })
  }
})

it('keeps each space’s reading state, scope and search its own', async () => {
  const { site, trip, main, popup } = await twoSpaces()
  await popup(site, { name: 'read', value: { space: site, run: 'fonts' } })
  await popup(site, { name: 'evidence', value: 'fonts' })
  await popup(site, { name: 'search', value: 'fonts' })

  let view = await popup(trip)
  expect(heading(view)).toBe('Trip')
  expect(listed(view)).toEqual(['Interrail pass?'])
  expect(nodeOf(view, 'search')!.value).toBe('')
  view = await popup(main)
  expect(selected(view)).toBe('Cheapest host?')
  expect(nodeOf(view, 'search')!.value).toBe('')

  view = await popup(site)
  expect(nodeOf(view, 'search')!.value).toBe('fonts')
  expect(selected(view)).toBe('Variable fonts?')
  expect(nodes(split(view).main).some((n) => n.type === 'badge' && n.text === 'Evidence')).toBe(true)
})

it('shows one pane at a time when narrow: the list first, the report once picked, and the list again on Back', async () => {
  const { site, popup } = await twoSpaces()
  let view = split(await popup(site))
  expect(view.open).toBe(false)
  view = split(await popup(site, { name: 'read', value: { space: site, run: 'host' } }))
  expect(view).toMatchObject({ open: true, back: { name: 'back' } })
  view = split(await popup(site, view.back))
  expect(view.open).toBe(false)
  expect(selected(view)).toBe('Cheapest host?')
})

it('opens New research beside the list, which stays', async () => {
  const { site, popup } = await twoSpaces()
  const view = split(await popup(site, { name: 'compose' }))
  expect(view.open).toBe(true)
  expect(listed(view)).toHaveLength(4)
  expect(nodeOf(view.main, 'form')).toMatchObject({ submit: { label: 'Research', action: 'start-new' }, cancel: { action: { name: 'back' } } })
  expect(nodeOf(split(await popup(site, { name: 'back' })).main, 'form')).toBeUndefined()
})

it('says a space has none yet, and offers all spaces when others have some', async () => {
  const { create, popup } = await twoSpaces()
  const empty = create('Empty')
  const view = await popup(empty)
  expect(nodeOf(view, 'list')).toBeUndefined()
  const none = nodeOf(view, 'empty')!
  expect(none).toMatchObject({ title: 'No research in this space yet', action: { label: 'Show all spaces', action: { name: 'here', value: 'all' } } })
  expect(listed(await popup(empty, none.action!.action))).toHaveLength(6)
})

it('drops a deleted run from what the popup reads', async () => {
  const { site, popup, handle } = await twoSpaces()
  await popup(site, { name: 'read', value: { space: site, run: 'fonts' } })
  await handle({ type: 'extension.noteView.action', chatId: site, extension: 'deep-research', noteView: 'run', key: 'fonts', action: { name: 'delete', value: 'fonts' } })
  const view = await popup(site)
  expect(listed(view)).not.toContain('Variable fonts?')
  expect(reading(view)).toContain('# Cheapest host?')
  expect(split(view).open).toBe(false)
})
