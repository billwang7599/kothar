import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { crc32 } from 'node:zlib'
import type { ExtensionContext, ExtensionHost, ExtensionStorage, ExtensionView } from '@kothar/extension-api'
import { afterEach, expect, it } from 'vitest'
import type { CatalogSkill } from './catalog.ts'
import { createSkillsExtension } from './index.ts'
import { createLibrary } from './library.ts'
import { importGitHub, type Fetch } from './sources.ts'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

const temp = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-market-fixes-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
const skillMd = (name: string) => `---\nname: ${name}\ndescription: Use for ${name}\n---\n\n# ${name}\n`

function storageIn(dir: string): ExtensionStorage {
  return {
    dir,
    read: (name) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : undefined),
    write: (name, text) => write(join(dir, name), text),
    append: () => {},
    remove: (name) => rmSync(join(dir, name), { force: true }),
    list: () => [],
  }
}

/** A stored-only zip of the files, as GitHub's zipball sends a repo. */
function zipOf(files: Record<string, string>): Buffer {
  const parts: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const [path, text] of Object.entries(files)) {
    const name = Buffer.from(path)
    const data = Buffer.from(text)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc32(data), 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(0x031e, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(crc32(data), 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38)
    central.writeUInt32LE(offset, 42)
    parts.push(local, name, data)
    centrals.push(central, name)
    offset += 30 + name.length + data.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(centrals.length / 2, 8)
  end.writeUInt16LE(centrals.length / 2, 10)
  end.writeUInt32LE(centrals.reduce((n, b) => n + b.length, 0), 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, ...centrals, end])
}

const SHA = 'b'.repeat(40)
const ID = 'verification-before-completion'
const verify: CatalogSkill = {
  id: ID,
  name: 'Verify before done',
  author: 'Jesse Vincent',
  description: 'Run the checks before saying work is done',
  repo: 'obra/superpowers',
  path: `skills/${ID}`,
  ref: SHA,
  licence: 'MIT',
  checked: '2026-11-30',
}

function skills(fetch: Fetch) {
  const storage = storageIn(temp())
  const host = { storage, home: temp(), refresh: () => {}, reveal: async () => {} } as unknown as ExtensionHost
  const context = { host, values: {} } as ExtensionContext
  const extension = createSkillsExtension({ home: host.home, env: {}, fetch, bundled: [verify] })
  return { section: extension.marketplace!, extension, context, storage }
}

const catalogFetch: Fetch = async (url) =>
  url.endsWith('/SKILL.md')
    ? new Response(skillMd(ID))
    : new Response(new Uint8Array(zipOf({ [`obra-superpowers-${SHA.slice(0, 7)}/skills/${ID}/SKILL.md`]: skillMd(ID) })))

const texts = (view: ExtensionView): string[] => {
  const out: string[] = []
  const walk = (node: ExtensionView) => {
    if ('title' in node && typeof node.title === 'string') out.push(node.title)
    if ('text' in node && typeof node.text === 'string') out.push(node.text)
    if ('children' in node && Array.isArray(node.children)) (node.children as ExtensionView[]).forEach(walk)
  }
  walk(view)
  return out
}

it('a skill installed from the catalog keeps the catalog name, while its id stays what agents and / use', async () => {
  const { section, context } = skills(catalogFetch)
  expect(section.items([], context)).toEqual([expect.objectContaining({ id: ID, name: 'Verify before done' })])

  await section.onAction!({ name: 'install' }, ID, context)
  const items = section.items([], context)
  expect(items).toEqual([expect.objectContaining({ id: ID, name: 'Verify before done', installed: true })])

  const shown = texts(await section.render(ID, context))
  expect(shown[0]).toBe('Verify before done')
  expect(shown).toContain(`Type /${ID} to use it`)
})

it('uninstalling forgets the catalog name, and installing again brings it back', async () => {
  const { section, context } = skills(catalogFetch)
  section.items([], context)
  await section.onAction!({ name: 'install' }, ID, context)
  await section.uninstall!(ID, context)
  const offered = section.items([], context)
  expect(offered).toEqual([expect.objectContaining({ id: ID, name: 'Verify before done' })])
  expect(offered[0]!.installed).toBeUndefined()
  await section.onAction!({ name: 'install' }, ID, context)
  expect(section.items([], context)[0]).toMatchObject({ name: 'Verify before done', installed: true })
})

it("a skill imported from GitHub shows its SKILL.md's name, kept under a lowercase id", async () => {
  const library = createLibrary(storageIn(temp()))
  const zip = zipOf({ 'a-b-1/skills/notes/SKILL.md': skillMd('Release Notes') })
  await importGitHub(library, async () => new Response(new Uint8Array(zip)), 'https://github.com/a/b/tree/main/skills')
  expect(library.list().map((s) => [s.id, s.title])).toEqual([['release-notes', 'Release Notes']])
})

it('a skill named by its id keeps that name, and a blank or unknown title changes nothing', async () => {
  const library = createLibrary(storageIn(temp()))
  const zip = zipOf({ 'a-b-1/skills/pdf/SKILL.md': skillMd('pdf') })
  await importGitHub(library, async () => new Response(new Uint8Array(zip)), 'https://github.com/a/b/tree/main/skills')
  expect(library.list().map((s) => s.title)).toEqual(['pdf'])
  library.setTitle('pdf', '   ')
  library.setTitle('missing', 'Ghost')
  expect(library.list().map((s) => s.title)).toEqual(['pdf'])
})
