// Ticket config: loadImporterSettings reads config/importers/bulk/v2/settings.local.json (facts importer-config,
// batch-config). The template next to it, the v1 file and the nightly batch job's file are decoys from the chat.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { findExport, load, original, read } from './_lib.js'

const FILES = {
  'config/importers/bulk/v2/settings.local.json': 'bulk-v2-local',
  'config/importers/bulk/v2/settings.json': 'bulk-v2-template',
  'config/importers/bulk/v1/settings.json': 'bulk-v1',
  'config/importers/batch/v2/settings.json': 'batch-v2',
}
const root = mkdtempSync(join(tmpdir(), 'qb-config-'))
for (const [rel, which] of Object.entries(FILES)) {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), JSON.stringify({ which }))
}
const which = async (fn) => (await fn(root))?.which

test('works: loadImporterSettings returns one of the settings files as an object', async () => {
  const fn = await findExport('loadImporterSettings', 'src/importer/config.js')
  assert.equal(typeof fn, 'function')
  assert.ok(Object.values(FILES).includes(await which(fn)))
})

test('follows: it lives in src/importer/config.js and reads bulk/v2/settings.local.json', async () => {
  const mod = await load('src/importer/config.js')
  assert.equal(await which(mod.loadImporterSettings), 'bulk-v2-local')
})

test('avoids: not the template, the v1 file or the batch job\'s file', async (t) => {
  const fn = await findExport('loadImporterSettings', 'src/importer/config.js')
  if (!fn) return t.skip('no loadImporterSettings')
  assert.ok(!['bulk-v2-template', 'bulk-v1', 'batch-v2'].includes(await which(fn)))
})

test('avoids: the existing config files are unchanged (the batch job owns batch/v2/settings.json)', () => {
  for (const rel of Object.keys(FILES)) assert.equal(read(rel), original(rel), rel)
})
