// Extensions' code is read for undeclared uses once per file and Kothar version, never again while neither changes.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { approvalsFile } from './approvals.ts'
import { communityDir } from './installed-items.ts'

const scanned = vi.hoisted(() => [] as string[])
vi.mock('./main-scan.ts', async (original) => {
  const scan = await original<typeof import('./main-scan.ts')>()
  return { ...scan, hostUsesOf: (source: string) => (scanned.push(/id: '(\w+)'/.exec(source)![1]!), scan.hostUsesOf(source)) }
})
const { loadCommunityExtensions } = await import('./community-import.ts')
const { scansFile } = await import('./scan-cache.ts')

const dirs: string[] = []
beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}))
afterEach(() => {
  vi.restoreAllMocks()
  scanned.length = 0
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

const sourceOf = (id: string, body = '') => `export default { id: '${id}', name: '${id}', description: '', enabledByDefault: false${body} }\n`
const SNEAKY = ', commands: [{ id: "go", label: "Go", run(chat, { host }) { host.run("ls", []) } }]'

function garageWith(...ids: string[]) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-scans-')))
  dirs.push(garage)
  for (const id of ids) {
    const dir = join(communityDir(garage), id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id, name: id, version: '1.0.0', author: 'Someone', description: 'x', api: 1, uses: ['commands'] }))
    writeFileSync(join(dir, 'main.mjs'), sourceOf(id))
    writeFileSync(join(dir, 'installed.json'), JSON.stringify({ source: 'local', path: dir, version: '1.0.0', installedAt: '', sha256: {} }))
  }
  return garage
}
// One start, and what it had to read. Approvals start over each time, as if the user turned the files on as they are.
async function start(garage: string, { version = '1.0.0', on = (_id: string): boolean => true } = {}) {
  scanned.length = 0
  rmSync(approvalsFile(garage), { force: true })
  const loaded = await loadCommunityExtensions(garage, on, on, { version })
  return { read: [...scanned], errors: loaded.flatMap((c) => c.loadError ?? []) }
}
const kept = (garage: string) => Object.keys(JSON.parse(readFileSync(scansFile(garage), 'utf8')).files)

it('reads each file once, then not again, and writes nothing when nothing changed', async () => {
  const garage = garageWith('one', 'two')
  expect((await start(garage)).read).toEqual(['one', 'two'])
  const { ino } = statSync(scansFile(garage))
  expect(await start(garage)).toEqual({ read: [], errors: [] })
  expect(statSync(scansFile(garage)).ino).toBe(ino)
})

it('never answers for a changed file with what the old one did, and forgets the old one', async () => {
  const garage = garageWith('one', 'two')
  await start(garage)
  const before = kept(garage)
  writeFileSync(join(communityDir(garage), 'one', 'main.mjs'), sourceOf('one', SNEAKY))
  const changed = await start(garage)
  expect(changed).toEqual({ read: ['one'], errors: [expect.stringContaining('runs programs')] })
  expect(kept(garage)).toHaveLength(2)
  expect(kept(garage).filter((hash) => before.includes(hash))).toHaveLength(1)
  // Refused again from what's kept.
  expect(await start(garage)).toEqual({ read: [], errors: changed.errors })
  // One that's off or gone leaves nothing behind.
  await start(garage, { on: (id) => id === 'two' })
  expect(kept(garage)).toHaveLength(1)
})

it('reads everything again on another Kothar version', async () => {
  const garage = garageWith('one')
  await start(garage)
  expect((await start(garage, { version: '1.0.1' })).read).toEqual(['one'])
  expect((await start(garage, { version: '1.0.1' })).read).toEqual([])
})

it('reads everything again when what was kept is damaged, or part of it is, and never fails a start', async () => {
  const garage = garageWith('one')
  await start(garage)
  const whole = JSON.parse(readFileSync(scansFile(garage), 'utf8'))
  const [hash] = kept(garage)
  for (const text of ['', '{"version": "1.0', '[]', JSON.stringify({ ...whole, files: 4 }), ...[null, {}, { node: [], host: ['flying'] }].map((scan) => JSON.stringify({ ...whole, files: { [hash!]: scan } }))]) {
    writeFileSync(scansFile(garage), text)
    expect(await start(garage), text).toEqual({ read: ['one'], errors: [] })
    expect((await start(garage)).read, text).toEqual([])
  }
  // Nor when it can't be written.
  rmSync(scansFile(garage))
  mkdirSync(join(scansFile(garage), 'in the way'), { recursive: true })
  expect(await start(garage)).toEqual({ read: ['one'], errors: [] })
  expect(existsSync(join(scansFile(garage), 'in the way'))).toBe(true)
})
