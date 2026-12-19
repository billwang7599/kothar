import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { crc32 } from 'node:zlib'
import type { ExtensionContext, ExtensionHost, ExtensionMarketListing, ExtensionStorage, ExtensionView } from '@kothar/extension-api'
import { afterEach, expect, it } from 'vitest'
import { createSkillsExtension, gitHubUrl } from './index.ts'
import type { Fetch } from './sources.ts'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

const temp = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-skills-market-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
const skillMd = (name: string, body = `# ${name}\n\nWrite the notes.\n`) => `---\nname: ${name}\ndescription: Use for ${name}\n---\n\n${body}`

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

// A stored-only zip of the files, as GitHub's zipball sends a repo.
function zipOf(files: Record<string, string>): Buffer {
  const locals: Buffer[] = []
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
    locals.push(local, name, data)
    centrals.push(central, name)
    offset += 30 + name.length + data.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(centrals.length / 2, 8)
  end.writeUInt16LE(centrals.length / 2, 10)
  end.writeUInt32LE(centrals.reduce((n, b) => n + b.length, 0), 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, ...centrals, end])
}

const listing: ExtensionMarketListing = { id: 'release-notes', name: 'Release notes', author: 'Someone', description: 'Writes release notes', repo: 'someone/skills', path: 'skills/release-notes' }

function skills(fetch: Fetch) {
  const storage = storageIn(temp())
  const host = { storage, home: temp(), refresh: () => {}, reveal: async () => {} } as unknown as ExtensionHost
  const context = { host, values: {} } as ExtensionContext
  const extension = createSkillsExtension({ home: host.home, env: {}, fetch, bundled: [] })
  return { section: extension.marketplace!, context, storage }
}

const texts = (view: ExtensionView): string[] => {
  const out: string[] = []
  const walk = (node: ExtensionView) => {
    if ('text' in node && typeof node.text === 'string') out.push(node.text)
    if (node.type === 'button') out.push(node.label)
    if (node.type === 'card') out.push(node.title)
    if ('children' in node && Array.isArray(node.children)) (node.children as ExtensionView[]).forEach(walk)
  }
  walk(view)
  return out
}

it('shows a listed skill’s SKILL.md before installing it, then installs it on and lists it as yours', async () => {
  const asked: string[] = []
  const zip = zipOf({ 'someone-skills-1/skills/release-notes/SKILL.md': skillMd('release-notes') })
  const fetch: Fetch = async (url) => {
    asked.push(url)
    if (url.endsWith('/SKILL.md')) return new Response(skillMd('release-notes'))
    return new Response(new Uint8Array(zip))
  }
  const { section, context, storage } = skills(fetch)
  expect(section.kind).toBe('skill')
  expect(section.items([listing], context)).toEqual([
    { id: 'release-notes', name: 'Release notes', description: 'Writes release notes', author: 'Someone', install: { action: 'install', uses: [{ label: 'Instructions', hint: 'Agents read it when a task calls for it' }, 'Files'] } },
  ])

  const before = await section.render('release-notes', context)
  expect(asked).toEqual(['https://raw.githubusercontent.com/someone/skills/HEAD/skills/release-notes/SKILL.md'])
  expect(texts(before)).toEqual(expect.arrayContaining(['SKILL.md', '# release-notes\n\nWrite the notes.', 'Install']))

  await section.onAction!({ name: 'install' }, 'release-notes', context)
  expect(asked.at(-1)).toBe('https://api.github.com/repos/someone/skills/zipball/HEAD')
  expect(section.items([listing], context)).toEqual([
    expect.objectContaining({ id: 'release-notes', installed: true, badge: { text: 'On', tone: 'success' } }),
  ])
  expect(texts(await section.render('release-notes', context))).toContain('Turn off')

  section.uninstall!('release-notes', context)
  expect(section.items([], context)).toEqual([])
  expect(existsSync(join(storage.dir, 'release-notes'))).toBe(false)
})

it('puts a listed skill’s Install before its SKILL.md, as an extension’s or a theme’s is, never a long scroll away', async () => {
  const long = skillMd('release-notes', `# release-notes\n\n${'A long paragraph of guidance.\n\n'.repeat(80)}`)
  const { section, context } = skills(async () => new Response(long))
  section.items([listing], context)
  const order = texts(await section.render('release-notes', context))
  expect(order.indexOf('Install')).toBeGreaterThanOrEqual(0)
  expect(order.indexOf('Install')).toBeLessThan(order.indexOf('SKILL.md'))
})

it('offers no Install when its SKILL.md can’t be read, and says why', async () => {
  const { section, context } = skills(async () => new Response('', { status: 404 }))
  section.items([listing], context)
  const view = await section.render('release-notes', context)
  expect(texts(view)).toContain("Couldn't read its SKILL.md: GitHub answered 404")
  expect(JSON.stringify(view)).toContain('"disabled":true')
})

it('links a listed skill to its folder on GitHub', () => {
  expect(gitHubUrl(listing)).toBe('https://github.com/someone/skills/tree/HEAD/skills/release-notes')
  expect(gitHubUrl({ ...listing, path: undefined })).toBe('https://github.com/someone/skills')
})
