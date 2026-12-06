import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { listed, nodeOf, seedRun, start } from './test-core.ts'
import type { ExtensionView } from '@kothar/extension-api'

const folders = (view: ExtensionView) => nodeOf(view, 'list')!.items.map((i) => i.label)
const sortOf = (view: ExtensionView) => nodeOf(view, 'sort')!

async function spaces() {
  const core = await start()
  const site = core.create('Site')
  const alpha = core.create('alpha')
  const zoo = core.create('Zoo')
  seedRun(core.garage, { id: 'a', spaceId: site, question: 'Cheapest host?', phase: 'done', startedAt: '2026-11-20T10:00:00.000Z', report: true })
  seedRun(core.garage, { id: 'b', spaceId: alpha, question: 'Bees?', phase: 'done', startedAt: '2026-11-28T10:00:00.000Z', report: true })
  seedRun(core.garage, { id: 'c', spaceId: zoo, question: 'Apes?', phase: 'done', startedAt: '2026-11-25T10:00:00.000Z', report: true })
  seedRun(core.garage, { id: 'd', spaceId: zoo, question: 'Zebras?', phase: 'done', startedAt: '2026-11-26T10:00:00.000Z', report: true })
  return { ...core, site, alpha, zoo }
}

it('sorts the folders at All by what’s picked, either way, with this space on top and spaces with no runs last', async () => {
  const { site, popup, create, garage } = await spaces()
  create('Empty')
  let view = await popup(site, { name: 'folder', value: null })
  // Today's order out of the box: this space, then the newest run first, then spaces with none.
  expect(sortOf(view)).toMatchObject({ value: 'activity', direction: 'desc', action: 'sort-folders' })
  expect(sortOf(view).options.map((o) => o.label)).toEqual(['Last activity', 'Name', 'Runs', 'Created'])
  expect(folders(view)).toEqual(['Site', 'alpha', 'Zoo', 'Empty'])
  view = await popup(site, { name: 'sort-folders', value: { by: 'activity', direction: 'asc' } })
  expect(folders(view)).toEqual(['Site', 'Zoo', 'alpha', 'Empty'])
  view = await popup(site, { name: 'sort-folders', value: { by: 'name', direction: 'asc' } })
  expect(folders(view)).toEqual(['Site', 'alpha', 'Empty', 'Zoo'])
  view = await popup(site, { name: 'sort-folders', value: { by: 'name', direction: 'desc' } })
  expect(folders(view)).toEqual(['Site', 'Zoo', 'Empty', 'alpha'])
  view = await popup(site, { name: 'sort-folders', value: { by: 'count', direction: 'desc' } })
  expect(folders(view)).toEqual(['Site', 'Zoo', 'alpha', 'Empty'])
  view = await popup(site, { name: 'sort-folders', value: { by: 'count', direction: 'asc' } })
  expect(folders(view)).toEqual(['Site', 'Empty', 'alpha', 'Zoo'])
  // Kept for every chat and after a restart, in the extension's own folder.
  expect(JSON.parse(readFileSync(join(garage, 'extensions', 'deep-research', '.list-sort.json'), 'utf8'))).toEqual({ folders: { by: 'count', direction: 'asc' } })
  // Something it doesn't know is ignored.
  view = await popup(site, { name: 'sort-folders', value: { by: 'size', direction: 'up' } })
  expect(sortOf(view)).toMatchObject({ value: 'count', direction: 'asc' })
})

it('sorts a folder’s runs by start or question, and a search’s too', async () => {
  const { site, zoo, popup } = await spaces()
  let view = await popup(site, { name: 'folder', value: zoo })
  expect(sortOf(view)).toMatchObject({ value: 'started', direction: 'desc', action: 'sort-runs' })
  expect(listed(view)).toEqual(['Zebras?', 'Apes?'])
  view = await popup(site, { name: 'sort-runs', value: { by: 'question', direction: 'asc' } })
  expect(listed(view)).toEqual(['Apes?', 'Zebras?'])
  view = await popup(site, { name: 'sort-runs', value: { by: 'started', direction: 'asc' } })
  expect(listed(view)).toEqual(['Apes?', 'Zebras?'])
  await popup(site, { name: 'folder', value: null })
  view = await popup(site, { name: 'search', value: '?' })
  expect(listed(view)).toEqual(['Cheapest host?', 'Apes?', 'Zebras?', 'Bees?'])
})
