import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { ExtensionContext, ExtensionStorage, ExtensionView } from '@kothar/extension-api'
import { ADD_ITEM, createSkillsExtension } from './index.ts'
import { createLibrary } from './library.ts'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

const temp = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-p13-skills-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
const skillMd = (name: string, description?: string) => `---\nname: ${name}\n${description ? `description: ${description}\n` : ''}---\n\nBody\n`

function page() {
  const home = temp()
  const dir = temp()
  const storage = {
    dir,
    read: (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : undefined),
    write: (name: string, text: string) => write(join(dir, name), text),
  }
  const context = { host: { storage, home, refresh() {} } } as unknown as ExtensionContext
  const extension = createSkillsExtension({ home, env: {} })
  const skills = extension.settingsView!
  return {
    home,
    root: join(dir, 'skills'),
    render: () => skills.render(context),
    addPane: () => extension.marketplace!.render(ADD_ITEM, context),
    items: () => extension.marketplace!.items([], context),
    pane: (item: string) => extension.marketplace!.render(item, context),
    marketAct: (item: string, name: string, value?: string) => extension.marketplace!.onAction!({ name, value }, item, context),
    uninstall: (item: string) => extension.marketplace!.uninstall!(item, context),
    act: (name: string, value?: string) => skills.onAction!({ name, value }, context),
  }
}

const viewsIn = (view: ExtensionView): ExtensionView[] => [view, ...('children' in view ? view.children.flatMap(viewsIn) : [])]

it('Settings only counts skills and shows their folder; invalid ones are in the Skills tab', () => {
  const p = page()
  write(join(p.root, 'release-notes', 'SKILL.md'), skillMd('release-notes', 'Writes release notes'))
  write(join(p.root, 'changelog-style', 'SKILL.md'), skillMd('changelog-style'))
  write(join(p.root, 'pdf-forms', 'README.md'), '# PDF forms')
  const views = viewsIn(p.render())
  expect(views.find((v) => v.type === 'text')).toMatchObject({ text: '1 skill, 1 on, 2 invalid' })
  expect(views.filter((v) => v.type === 'card')).toEqual([])
  expect(views.flatMap((v) => (v.type === 'text' && v.mono ? [v.text] : []))).toHaveLength(1)
})

it("lists an invalid skill in the Skills tab as installed, with its error and an Invalid badge, and deletes it there", async () => {
  const p = page()
  write(join(p.root, 'release-notes', 'SKILL.md'), skillMd('release-notes', 'Writes release notes'))
  write(join(p.root, 'changelog-style', 'SKILL.md'), skillMd('changelog-style'))
  write(join(p.root, 'pdf-forms', 'README.md'), '# PDF forms')
  const mine = p.items().filter((item) => item.installed)
  expect(mine.map((item) => [item.id, item.badge?.text, item.error])).toEqual([
    ['release-notes', 'On', undefined],
    ['changelog-style', 'Invalid', "Agents don't see it: its SKILL.md has no description. Fix its SKILL.md, or delete it."],
    ['pdf-forms', 'Invalid', "Agents don't see it: it has no SKILL.md. Fix its SKILL.md, or delete it."],
  ])
  // Its pane: its folder and Delete, which asks first.
  const pane = viewsIn(await p.pane('pdf-forms'))
  expect(pane.find((v) => v.type === 'card')).toMatchObject({ title: 'pdf-forms', badges: [{ text: 'Invalid' }] })
  expect(pane.find((v) => v.type === 'button' && v.label === 'Delete')).toMatchObject({ action: { name: 'delete', value: 'pdf-forms' }, confirm: { ok: 'Delete' } })

  await p.marketAct('pdf-forms', 'delete', 'pdf-forms')
  expect(existsSync(join(p.root, 'pdf-forms'))).toBe(false)
  // The Marketplace's own Uninstall removes one too.
  await p.uninstall('changelog-style')
  expect(existsSync(join(p.root, 'changelog-style'))).toBe(false)
  expect(p.items().filter((item) => item.installed).map((item) => item.id)).toEqual(['release-notes'])
  await expect(p.act('delete', '..')).rejects.toThrow('There is no skill named ..')
})

it("lists each engine's skills folder with how many skills it has, and Link or Unlink", async () => {
  const p = page()
  write(join(p.root, 'release-notes', 'SKILL.md'), skillMd('release-notes', 'Writes release notes'))
  write(join(p.home, '.claude', 'skills', 'api-docs', 'SKILL.md'), skillMd('api-docs', 'Drafts API pages'))
  write(join(p.home, '.claude', 'skills', 'release-notes', 'SKILL.md'), skillMd('release-notes', 'Writes release notes'))
  write(join(p.home, '.codex', 'skills', 'release-notes', 'SKILL.md'), skillMd('release-notes', 'Writes release notes'))
  mkdirSync(join(p.home, '.agents', 'skills'), { recursive: true })
  const rows = async () => {
    const list = viewsIn(await p.addPane()).find((v) => v.type === 'list' && v.label === "Engines' skills folders")
    return list?.type === 'list' ? list.items.map((i) => [i.label, i.description, i.button?.label]) : []
  }
  expect(await rows()).toEqual([
    ['Claude Code', '~/.claude/skills · 2 skills', 'Link'],
    ['Codex', '~/.codex/skills · 1 skill', 'Link'],
    ['Shared agents', '~/.agents/skills · no skills yet', 'Link'],
    ['pi', 'No skills folder at ~/.pi/agent/skills', undefined],
  ])
  await p.marketAct(ADD_ITEM, 'link', join(p.home, '.claude', 'skills'))
  expect((await rows())[0]).toEqual(['Claude Code', '~/.claude/skills · 2 skills · linked', 'Unlink'])
  await p.marketAct(ADD_ITEM, 'unlink', join(p.home, '.claude', 'skills'))
  expect((await rows())[0]![2]).toBe('Link')
})

it('scans a folder for skills new and had', () => {
  const dir = temp()
  const library = createLibrary({ dir, read: () => undefined, write: (name: string, text: string) => write(join(dir, name), text) } as unknown as ExtensionStorage)
  expect(library.scan(join(dir, 'missing'))).toEqual({ exists: false, fresh: [], have: 0 })
})
