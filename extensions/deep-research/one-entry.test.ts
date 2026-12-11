import { expect, it } from 'vitest'
import type { ExtensionView } from '@kothar/extension-api'
import { button, inZone, listed, nodeOf, nodes, seedRun, start, texts } from './test-core.ts'

const split = (view: ExtensionView) => {
  if (view.type !== 'split') throw new Error(`Not a split: ${view.type}`)
  return view
}
const crumbs = (view: ExtensionView) => nodeOf(split(view).side, 'breadcrumb')!
// Where the popup is: the breadcrumb's last item.
const heading = (view: ExtensionView) => crumbs(view).items.at(-1)!.label
const selected = (view: ExtensionView) => nodeOf(view, 'list')!.items.find((i) => i.selected)?.label
// The report being read: its title (drawn as a heading above the Markdown) and its body.
const reading = (view: ExtensionView) => {
  const main = split(view).main
  const body = nodeOf(main, 'markdown')?.text
  return body === undefined ? undefined : `# ${nodeOf(main, 'heading')?.text}\n${body}`
}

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

it('opens on this space’s runs, its newest report beside the list, and goes up to every space as a folder', async () => {
  // The dates below read as UTC's: pinned, so a machine far east or west of it doesn't show them a day off.
  inZone('UTC')
  const { site, trip, popup } = await twoSpaces()
  const view = await popup(site)
  expect(crumbs(view)).toMatchObject({ items: [{ label: 'All', action: { name: 'folder', value: null } }, { label: 'Site' }], up: { name: 'folder', value: null } })
  expect(listed(view)).toEqual(['Cheapest host?', 'Variable fonts?', 'Cookie banners?', 'Web vitals?'])
  expect(nodeOf(view, 'segmented')).toBeUndefined()
  expect(reading(view)).toContain('# Cheapest host?')
  expect(selected(view)).toBe('Cheapest host?')
  expect(button(view, 'New research')).toMatchObject({ variant: 'primary' })
  // Up: every space (and Home, which has research) as a folder, this one first, with its runs and newest date.
  const all = await popup(site, crumbs(view).up!)
  expect(crumbs(all)).toMatchObject({ items: [{ label: 'All' }] })
  expect(crumbs(all).up).toBeUndefined()
  const folders = nodeOf(all, 'list')!
  expect(folders.label).toBe('Spaces')
  expect(folders.items.map((i) => i.label)).toEqual(['Site', 'Home', 'Trip'])
  expect(folders.items[0]).toMatchObject({ detail: '4 runs · Nov 28', action: { name: 'folder', value: site }, badges: [{ text: 'This space' }] })
  expect(folders.items[2]).toMatchObject({ detail: '1 run · Nov 20' })
  // A search at All looks in every space, and says where each one is.
  const found = await popup(site, { name: 'search', value: 'pass' })
  expect(listed(found)).toEqual(['Interrail pass?'])
  expect(nodeOf(found, 'list')!.items[0]!.detail).toMatch(/^Done · Trip · /)
  // Into another space's folder: only its runs, and a search there looks only there.
  const other = await popup(site, { name: 'folder', value: trip })
  expect(heading(other)).toBe('Trip')
  expect(listed(other)).toEqual(['Interrail pass?'])
  expect(listed(await popup(site, { name: 'search', value: 'host' }))).toEqual([])
  // The older This space / All spaces switch still works.
  expect(heading(await popup(site, { name: 'here', value: 'here' }))).toBe('Site')
  expect(heading(await popup(site, { name: 'here', value: 'all' }))).toBe('All')
})

it('opens at All in Home, with Home’s own research as a folder', async () => {
  const { main, popup } = await twoSpaces()
  const view = await popup(main)
  expect(heading(view)).toBe('All')
  expect(crumbs(view).up).toBeUndefined()
  expect(nodeOf(view, 'list')!.items.map((i) => i.label)).toEqual(['Home', 'Site', 'Trip'])
  expect(listed(await popup(main, { name: 'search', value: 'heat' }))).toEqual(['Heat pumps?'])
  const home = await popup(main, { name: 'folder', value: main })
  expect(heading(home)).toBe('Home')
  expect(listed(home)).toEqual(['Heat pumps?'])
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
  await popup(site, { name: 'folder', value: trip })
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
  expect(heading(view)).toBe('All')
  expect(reading(view)).toContain('# Cheapest host?')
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
  expect(none).toMatchObject({ title: 'No research in this space yet', action: { label: 'Show all spaces', action: { name: 'folder', value: null } } })
  expect(nodeOf(await popup(empty, none.action!.action), 'list')!.items.map((i) => i.label)).toEqual(['Empty', 'Site', 'Home', 'Trip'])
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
