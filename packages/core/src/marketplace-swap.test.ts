// A Marketplace update cut off part way (Kothar quits or crashes during the folder swap) or whose folder move fails
// never uninstalls what was there.
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// What the next move or removal does instead: throw, or note the disk as a quit at that moment would leave it.
type Step = 'aside' | 'in' | 'remove'
const disk: { fail?: Step; cut?: { step: Step; when: 'before' | 'after'; to: string } } = {}
const stepOf = (from: string, to?: string): Step | undefined =>
  to === undefined ? (from.endsWith('.old') ? 'remove' : undefined) : to.endsWith('.old') ? 'aside' : from.endsWith('.tmp') ? 'in' : undefined

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  // The garage as it is right now, copied (links as links) to where the "next start" will read it.
  const snapshot = (step: Step, when: 'before' | 'after', path: string) => {
    if (disk.cut?.step !== step || disk.cut.when !== when) return
    fs.cpSync(join(path, '..', '..'), disk.cut.to, { recursive: true, verbatimSymlinks: true })
    disk.cut = undefined
  }
  const failing = (step: Step | undefined) => {
    if (!step || disk.fail !== step) return
    disk.fail = undefined
    throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
  }
  const renameSync = ((from: string, to: string) => {
    const step = stepOf(String(from), String(to))
    if (step) snapshot(step, 'before', String(to))
    failing(step)
    fs.renameSync(from, to)
    if (step) snapshot(step, 'after', String(to))
  }) as typeof fs.renameSync
  const rmSync = ((path: string, options?: Parameters<typeof fs.rmSync>[1]) => {
    const step = stepOf(String(path))
    if (step) snapshot(step, 'before', String(path))
    failing(step)
    fs.rmSync(path, options)
  }) as typeof fs.rmSync
  return { ...fs, default: { ...fs, renameSync, rmSync }, renameSync, rmSync }
})
const { finishInterruptedInstalls, installedExtensions } = await import('./installed-items.ts')
const { openMarketplace } = await import('./marketplace.ts')
const { CATALOG_URL, fakeGitHub } = await import('./test-github.ts')
const { checkTheme } = await import('./catalog-check.ts')

let dirs: string[] = []
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs = []
  disk.fail = undefined
  disk.cut = undefined
})
const tempDir = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-swap-')))
  dirs.push(dir)
  return dir
}

const ID = 'hello-ext'
const manifestOf = (version: string) => JSON.stringify({ id: ID, name: 'Hello', version, author: 'a', description: 'd', api: 1, uses: [] })
const nord = checkTheme(JSON.parse(readFileSync(new URL('test-themes/nord.json', import.meta.url), 'utf8')))

// Installs version 1.0.0 of the extension or theme, then makes 1.1.0 the latest release: returns how to update.
async function installed(kind: 'extension' | 'theme') {
  const garage = join(tempDir(), 'garage')
  mkdirSync(garage)
  const repo = kind === 'extension' ? 'someone/hello-ext' : 'someone/themes'
  const filesOf = (version: string): Record<string, string> =>
    kind === 'extension'
      ? { 'manifest.json': manifestOf(version), 'main.mjs': `export default { id: '${ID}' } // ${version}` }
      : { 'nord.json': JSON.stringify({ ...nord, version }) }
  const repos = { [repo]: { tag: 'v1.0.0', files: filesOf('1.0.0') } }
  const entry = kind === 'extension' ? { id: ID, kind, name: 'Hello', author: 'a', description: 'd', repo } : { id: 'nord', kind, name: nord.name, author: 'a', description: 'd', repo }
  const { fetch } = fakeGitHub([entry], repos)
  const open = () => openMarketplace({ garage, url: CATALOG_URL, fetch })
  await open().install(kind, entry.id)
  repos[repo] = { tag: 'v1.1.0', files: filesOf('1.1.0') }
  return { garage, update: () => open().install(kind, entry.id), uninstall: () => open().uninstall(kind, entry.id) }
}

// The installed version of the item, as Kothar reads it, and every name in the folder it's installed in.
function versionIn(garage: string, kind: 'extension' | 'theme') {
  if (kind === 'extension') {
    const install = installedExtensions(garage)
    const main = install[0] && readFileSync(join(install[0].dir, 'main.mjs'), 'utf8')
    return { versions: install.map((one) => `${one.manifest.id}@${one.manifest.version}`), main, folder: readdirSync(join(garage, 'community')) }
  }
  const market = openMarketplace({ garage, url: CATALOG_URL, fetch: vi.fn() })
  return { versions: market.themes().map((one) => `${one.id}@${one.version}`), folder: readdirSync(join(garage, 'themes')) }
}

describe.each(['extension', 'theme'] as const)('updating a Marketplace %s', (kind) => {
  const itemId = kind === 'extension' ? ID : 'nord'

  it('keeps the old version installed and working when moving the new one in fails', async () => {
    const { garage, update } = await installed(kind)
    disk.fail = 'in'
    await expect(update()).rejects.toThrow('EPERM')
    const now = versionIn(garage, kind)
    expect(now.versions).toEqual([`${itemId}@1.0.0`])
    expect(now.folder).toEqual([itemId])
    if (kind === 'extension') expect(now.main).toContain('// 1.0.0')
    // And it updates once the move works.
    await update()
    expect(versionIn(garage, kind).versions).toEqual([`${itemId}@1.1.0`])
  })

  it('keeps the old version when moving it aside fails', async () => {
    const { garage, update } = await installed(kind)
    disk.fail = 'aside'
    await expect(update()).rejects.toThrow('EPERM')
    expect(versionIn(garage, kind)).toMatchObject({ versions: [`${itemId}@1.0.0`], folder: [itemId] })
  })

  it.each([
    { cut: 'before the new one moves in', step: 'in', when: 'before', version: '1.0.0' },
    { cut: 'after the old one is moved aside', step: 'aside', when: 'after', version: '1.0.0' },
    { cut: 'after the new one is in', step: 'in', when: 'after', version: '1.1.0' },
    { cut: 'before the old one is deleted', step: 'remove', when: 'before', version: '1.1.0' },
  ] as const)('comes back installed at the next start when cut off $cut', async ({ step, when, version }) => {
    const { garage, update } = await installed(kind)
    const next = join(tempDir(), 'garage')
    disk.cut = { step, when, to: next }
    await update()
    expect(disk.cut, 'the update reached that step').toBeUndefined()
    finishInterruptedInstalls(next)
    expect(versionIn(next, kind)).toMatchObject({ versions: [`${itemId}@${version}`], folder: [itemId] })
    expect(versionIn(garage, kind)).toMatchObject({ versions: [`${itemId}@1.1.0`], folder: [itemId] })
  })

  it("counts the update as done when the old copy won't delete, and removes it at the next start", async () => {
    const { garage, update } = await installed(kind)
    disk.fail = 'remove'
    await update()
    const now = versionIn(garage, kind)
    expect(now.versions).toEqual([`${itemId}@1.1.0`])
    expect(now.folder).toHaveLength(2)
    finishInterruptedInstalls(garage)
    expect(versionIn(garage, kind)).toMatchObject({ versions: [`${itemId}@1.1.0`], folder: [itemId] })
  })

  it("stays uninstalled after the next start when an update's old copy wouldn't delete", async () => {
    const { garage, update, uninstall } = await installed(kind)
    disk.fail = 'remove'
    await update()
    uninstall()
    finishInterruptedInstalls(garage)
    expect(versionIn(garage, kind)).toMatchObject({ versions: [], folder: [] })
  })

  it("keeps the item installed and reports why when its leftover won't delete", async () => {
    const { garage, update, uninstall } = await installed(kind)
    disk.fail = 'remove'
    await update()
    disk.fail = 'remove'
    expect(uninstall).toThrow('EPERM')
    const now = versionIn(garage, kind)
    expect(now.versions).toEqual([`${itemId}@1.1.0`])
    expect(now.folder).toHaveLength(2)
  })
})

describe.each(['extension', 'theme'] as const)('uninstalling: %s', (kind) => {
  const folderOf = (garage: string) => join(garage, kind === 'extension' ? 'community' : 'themes')
  const uninstall = (garage: string, id: string) => openMarketplace({ garage, url: CATALOG_URL, fetch: vi.fn() }).uninstall(kind, id)

  it("leaves another id's leftovers alone", () => {
    const garage = tempDir()
    const folder = folderOf(garage)
    const names = ['hello', 'hello.0123abcd.old', 'hello.89abcdef.tmp', 'hello-ext', 'hello-ext.0123abcd.old', 'hello-ext.89abcdef.tmp', 'hello.old']
    for (const name of names) mkdirSync(join(folder, name), { recursive: true })
    uninstall(garage, 'hello')
    expect(readdirSync(folder).sort()).toEqual(['hello-ext', 'hello-ext.0123abcd.old', 'hello-ext.89abcdef.tmp', 'hello.old'])
  })

  it('removes a linked leftover, not what it points to', () => {
    const garage = tempDir()
    const folder = folderOf(garage)
    const work = join(tempDir(), 'my-item')
    mkdirSync(work)
    writeFileSync(join(work, 'main.mjs'), 'mine')
    mkdirSync(join(folder, 'dev-ext'), { recursive: true })
    symlinkSync(work, join(folder, 'dev-ext.0123abcd.old'))
    symlinkSync(work, join(folder, 'dev-ext.89abcdef.tmp'))
    uninstall(garage, 'dev-ext')
    finishInterruptedInstalls(garage)
    expect(readdirSync(folder)).toEqual([])
    expect(readdirSync(work)).toEqual(['main.mjs'])
    expect(readFileSync(join(work, 'main.mjs'), 'utf8')).toBe('mine')
  })
})

describe('finishing cut-off installs at start', () => {
  it('leaves linked folders, other names and extensions/ data alone', () => {
    const garage = tempDir()
    const work = join(tempDir(), 'my-ext')
    mkdirSync(work)
    writeFileSync(join(work, 'main.mjs'), 'mine')
    const community = join(garage, 'community')
    const data = join(garage, 'extensions', 'dev-ext.0123abcd.tmp')
    mkdirSync(data, { recursive: true })
    mkdirSync(community)
    symlinkSync(work, join(community, 'dev-ext'))
    // Links that look like what a swap leaves: never deleted, nor anything through them.
    symlinkSync(work, join(community, 'dev-ext.0123abcd.old'))
    symlinkSync(work, join(community, 'dev-ext.89abcdef.tmp'))
    // Names a swap doesn't make.
    for (const name of ['dev-ext.old', 'dev-ext.0123ABCD.tmp', 'Not_An_Id.0123abcd.tmp', 'approvals.json']) mkdirSync(join(community, name))
    finishInterruptedInstalls(garage)
    expect(readdirSync(community).sort()).toEqual(
      ['Not_An_Id.0123abcd.tmp', 'approvals.json', 'dev-ext', 'dev-ext.0123ABCD.tmp', 'dev-ext.0123abcd.old', 'dev-ext.89abcdef.tmp', 'dev-ext.old'].sort(),
    )
    expect(readFileSync(join(work, 'main.mjs'), 'utf8')).toBe('mine')
    expect(readdirSync(join(garage, 'extensions'))).toEqual(['dev-ext.0123abcd.tmp'])
  })

  it('moves a linked install back without touching what it points to', () => {
    const garage = tempDir()
    const work = join(tempDir(), 'my-ext')
    mkdirSync(work)
    writeFileSync(join(work, 'main.mjs'), 'mine')
    mkdirSync(join(garage, 'community'))
    symlinkSync(work, join(garage, 'community', 'dev-ext.0123abcd.old'))
    finishInterruptedInstalls(garage)
    expect(readdirSync(join(garage, 'community'))).toEqual(['dev-ext'])
    expect(realpathSync(join(garage, 'community', 'dev-ext'))).toBe(realpathSync(work))
    expect(readFileSync(join(work, 'main.mjs'), 'utf8')).toBe('mine')
  })

  it('updating a linked install replaces the link, not what it points to', async () => {
    const { garage, update } = await installed('extension')
    const work = join(tempDir(), 'my-ext')
    cpSync(join(garage, 'community', ID), work, { recursive: true })
    rmSync(join(garage, 'community', ID), { recursive: true })
    symlinkSync(work, join(garage, 'community', ID))
    await update()
    expect(versionIn(garage, 'extension')).toMatchObject({ versions: [`${ID}@1.1.0`], folder: [ID] })
    expect(readFileSync(join(work, 'main.mjs'), 'utf8')).toContain('// 1.0.0')
  })

  it('puts back the newest old copy when an earlier one was never removed', () => {
    const garage = tempDir()
    const community = join(garage, 'community')
    for (const [hex, at] of [['00000001', '2026-12-01T00:00:00.000Z'], ['ffffffff', '2026-12-20T00:00:00.000Z']] as const) {
      mkdirSync(join(community, `${ID}.${hex}.old`), { recursive: true })
      writeFileSync(join(community, `${ID}.${hex}.old`, 'installed.json'), JSON.stringify({ installedAt: at }))
    }
    mkdirSync(join(community, `${ID}.12345678.tmp`))
    finishInterruptedInstalls(garage)
    expect(readdirSync(community)).toEqual([ID])
    expect(readFileSync(join(community, ID, 'installed.json'), 'utf8')).toContain('2026-12-20')
  })

  it("doesn't stop when a folder can't be cleaned", () => {
    const garage = tempDir()
    const community = join(garage, 'community')
    mkdirSync(join(community, `${ID}.0123abcd.old`), { recursive: true })
    mkdirSync(join(community, ID))
    mkdirSync(join(garage, 'themes', 'nord.0123abcd.tmp'), { recursive: true })
    disk.fail = 'remove'
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => finishInterruptedInstalls(garage)).not.toThrow()
    quiet.mockRestore()
    expect(readdirSync(community).sort()).toEqual([ID, `${ID}.0123abcd.old`])
    // The rest was still cleaned.
    expect(readdirSync(join(garage, 'themes'))).toEqual([])
  })

  it('does nothing without the folders', () => {
    expect(() => finishInterruptedInstalls(join(tempDir(), 'none'))).not.toThrow()
  })
})
