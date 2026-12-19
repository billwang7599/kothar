import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { crc32 } from 'node:zlib'
import type { ExtensionContext, ExtensionHost, ExtensionStorage, ExtensionView } from '@kothar/extension-api'
import { afterEach, expect, it } from 'vitest'
import { BUNDLED_SKILLS, checkedSkill, mergedSkills, parseSkillCatalog, type CatalogSkill } from './catalog.ts'
import { createSkillsExtension, gitHubUrl, provenance } from './index.ts'
import type { Fetch } from './sources.ts'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

const temp = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-skills-catalog-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
const skillMd = (name: string) => `---\nname: ${name}\ndescription: Use for ${name}\n---\n\n# ${name}\n\nDo the thing.\n`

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

const SHA = 'a'.repeat(40)
const pinned: CatalogSkill = {
  id: 'pdf',
  name: 'PDF',
  author: 'Anthropic',
  description: 'Work with PDF files',
  repo: 'anthropics/skills',
  path: 'skills/pdf',
  ref: SHA,
  licence: 'Apache-2.0',
  checked: '2026-11-30',
}

function skills(fetch: Fetch, bundled: CatalogSkill[] = [pinned]) {
  const storage = storageIn(temp())
  const host = { storage, home: temp(), refresh: () => {}, reveal: async () => {} } as unknown as ExtensionHost
  const context = { host, values: {} } as ExtensionContext
  return { section: createSkillsExtension({ home: host.home, env: {}, fetch, bundled }).marketplace!, context, storage }
}

const texts = (view: ExtensionView): string[] => {
  const out: string[] = []
  const walk = (node: ExtensionView) => {
    if ('text' in node && typeof node.text === 'string') out.push(node.text)
    if (node.type === 'button') out.push(node.label)
    if ('children' in node && Array.isArray(node.children)) (node.children as ExtensionView[]).forEach(walk)
  }
  walk(view)
  return out
}

it('ships a small catalog of pinned, permissively licensed skills that point at their source', () => {
  expect(BUNDLED_SKILLS.length).toBeGreaterThanOrEqual(6)
  expect(BUNDLED_SKILLS.length).toBeLessThanOrEqual(12)
  expect(new Set(BUNDLED_SKILLS.map((s) => s.id)).size).toBe(BUNDLED_SKILLS.length)
  for (const skill of BUNDLED_SKILLS) {
    expect(skill.ref, skill.id).toMatch(/^[0-9a-f]{40}$/)
    expect(['Apache-2.0', 'MIT'], skill.id).toContain(skill.licence)
    expect(skill.checked, skill.id).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(skill.path, skill.id).toMatch(new RegExp(`/${skill.id}$`))
    expect(skill.description.length, skill.id).toBeGreaterThan(10)
  }
  const raw = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url), 'utf8')) as { skills: Record<string, unknown>[] }
  expect(raw.skills.length).toBe(BUNDLED_SKILLS.length)
  for (const entry of raw.skills) expect(Object.keys(entry).sort()).toEqual(['author', 'checked', 'description', 'id', 'licence', 'name', 'path', 'ref', 'repo'])
})

it('drops catalog entries it could not install safely', () => {
  const base = { id: 'ok', name: 'Ok', repo: 'a/b', path: 'skills/ok', ref: 'v1.0' }
  expect(checkedSkill(base)).toMatchObject({ id: 'ok', author: 'Unknown', description: '' })
  expect(checkedSkill({ ...base, id: 'Not An Id' })).toBeUndefined()
  expect(checkedSkill({ ...base, repo: 'https://github.com/a/b' })).toBeUndefined()
  expect(checkedSkill({ ...base, path: 'skills/../../etc' })).toBeUndefined()
  expect(checkedSkill({ ...base, ref: 'main/../x' })).toBeUndefined()
  expect(checkedSkill({ ...base, name: '' })).toBeUndefined()
  expect(parseSkillCatalog('{ not json')).toEqual([])
  expect(parseSkillCatalog(JSON.stringify({ skills: [base, { ...base, name: 'Twin' }] })).map((s) => s.name)).toEqual(['Ok'])
})

it('lets a Marketplace listing replace a bundled skill with the same id', () => {
  const fromMarket = { id: 'pdf', name: 'PDF (newer)', author: 'Someone', description: 'Newer', repo: 'someone/skills', path: 'pdf' }
  const merged = mergedSkills([fromMarket, { ...fromMarket, id: 'extra', name: 'Extra' }], [pinned])
  expect(merged).toEqual([fromMarket, { ...fromMarket, id: 'extra', name: 'Extra' }])
  expect(gitHubUrl(merged[0]!)).toBe('https://github.com/someone/skills/tree/HEAD/pdf')
  expect(gitHubUrl(pinned)).toBe(`https://github.com/anthropics/skills/tree/${SHA}/skills/pdf`)
})

it('lists your skills first, then bundled ones you don’t have, without going online', () => {
  const asked: string[] = []
  const { section, context, storage } = skills(async (url) => {
    asked.push(url)
    return new Response('', { status: 500 })
  }, [pinned, { ...pinned, id: 'mine', name: 'Mine', path: 'skills/mine' }])
  write(join(storage.dir, 'skills', 'mine', 'SKILL.md'), skillMd('mine'))
  expect(section.items([], context).map((item) => [item.id, item.installed ?? false])).toEqual([
    ['mine', true],
    ['pdf', false],
  ])
  expect(section.items([], context)[1]).toEqual({ id: 'pdf', name: 'PDF', description: 'Work with PDF files', author: 'Anthropic', install: { action: 'install', uses: [{ label: 'Instructions', hint: 'Agents read it when a task calls for it' }, 'Files'] } })
  expect(asked).toEqual([])
})

it('reads a bundled skill’s SKILL.md at its pinned commit, says where it’s from, and installs that commit', async () => {
  const asked: string[] = []
  const zip = zipOf({ [`anthropics-skills-${SHA.slice(0, 7)}/skills/pdf/SKILL.md`]: skillMd('pdf') })
  const { section, context } = skills(async (url) => {
    asked.push(url)
    return url.endsWith('/SKILL.md') ? new Response(skillMd('pdf')) : new Response(new Uint8Array(zip))
  })
  section.items([], context)
  const view = await section.render('pdf', context)
  expect(asked).toEqual([`https://raw.githubusercontent.com/anthropics/skills/${SHA}/skills/pdf/SKILL.md`])
  expect(texts(view)).toEqual(expect.arrayContaining(['Apache-2.0 licence · pinned to aaaaaaa · checked by Kothar 2026-11-30', 'Install']))

  await section.onAction!({ name: 'install' }, 'pdf', context)
  expect(asked.at(-1)).toBe(`https://api.github.com/repos/anthropics/skills/zipball/${SHA}`)
  expect(section.items([], context)).toEqual([expect.objectContaining({ id: 'pdf', installed: true, badge: { text: 'On', tone: 'success' } })])
})

it('shows no source line for a Marketplace listing that has no licence or date', () => {
  expect(provenance({ ...pinned, licence: undefined, ref: undefined, checked: undefined })).toBe('')
  expect(provenance({ ...pinned, ref: undefined, checked: undefined })).toBe('Apache-2.0 licence')
})
