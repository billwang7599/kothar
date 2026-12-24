import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { ExtensionContext, ExtensionHost, ExtensionStorage, ExtensionView } from '@kothar/extension-api'
import { afterEach, expect, it } from 'vitest'
import { ADD_ITEM, createSkillsExtension, sourceBadge, WRITTEN } from './index.ts'
import { editedSkillText, parseSkill } from './skill-md.ts'

// The Skills tab: Add skill writes or imports one; an installed skill's pane edits its SKILL.md in place.

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})
const temp = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-skills-tab-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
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

function tab() {
  const storage = storageIn(temp())
  const host = { storage, home: temp(), refresh: () => {}, reveal: async () => {} } as unknown as ExtensionHost
  const context = { host, values: {} } as ExtensionContext
  const extension = createSkillsExtension({ home: host.home, env: {}, fetch: async () => new Response('', { status: 404 }), bundled: [] })
  const market = extension.marketplace!
  return {
    storage,
    market,
    items: () => market.items([], context),
    pane: async (item: string) => market.render(item, context),
    act: (item: string, name: string, value?: unknown) => market.onAction!({ name, ...(value !== undefined && { value: value as never }) }, item, context),
    uninstall: (item: string) => market.uninstall!(item, context),
    settings: () => extension.settingsView!.render(context) as ExtensionView,
    settingsAct: (name: string, value: string) => extension.settingsView!.onAction!({ name, value }, context),
  }
}

const all = (view: ExtensionView): ExtensionView[] => {
  const kids = 'children' in view ? view.children : view.type === 'split' ? [view.side, view.main] : []
  return [view, ...kids.flatMap(all)]
}
const formsOf = (view: ExtensionView) => all(view).filter((v): v is Extract<ExtensionView, { type: 'form' }> => v.type === 'form')
const buttonsOf = (view: ExtensionView) => all(view).filter((v): v is Extract<ExtensionView, { type: 'button' }> => v.type === 'button').map((b) => b.label)

it('the tab offers Add skill, whose pane writes a new skill or imports, and the new one is installed and on', async () => {
  const t = tab()
  expect(t.market.add).toEqual({ label: 'Add skill', item: ADD_ITEM, hint: expect.any(String) })
  expect(t.items()).toEqual([])
  const pane = await t.pane(ADD_ITEM)
  const [writeForm, linkForm, importForm] = formsOf(pane)
  expect(linkForm!.submit).toEqual({ label: 'Link', action: 'link' })
  expect(writeForm!.fields.map((f) => f.label)).toEqual(['Name', 'When to use it', 'Instructions'])
  expect(writeForm!.submit).toEqual({ label: 'Save skill', action: 'write' })
  expect(importForm!.submit.action).toBe('import')
  expect(buttonsOf(pane)).toEqual(expect.arrayContaining(['Folder…', 'Zip or .skill file…']))

  await t.act(ADD_ITEM, 'write', { name: 'Release Notes', description: 'Writes release notes: from merged PRs', body: '1. List the PRs\n' })
  expect(t.items()).toEqual([
    { id: 'release-notes', name: 'release-notes', description: 'Writes release notes: from merged PRs', installed: true, badge: { text: 'On', tone: 'success' } },
  ])
  const md = readFileSync(join(t.storage.dir, 'skills', 'release-notes', 'SKILL.md'), 'utf8')
  expect(parseSkill(md)).toMatchObject({ name: 'release-notes', description: 'Writes release notes: from merged PRs', body: '\n1. List the PRs\n' })
  expect(sourceBadge(WRITTEN)).toBe('Yours')
  // The form starts over, empty, for the next one.
  expect(formsOf(await t.pane(ADD_ITEM))[0]!.key).not.toBe(writeForm!.key)
})

it("a write that can't be saved keeps the form and says why, under the field it's about", async () => {
  const t = tab()
  await t.act(ADD_ITEM, 'write', { name: '  ', description: 'x', body: 'y' })
  let form = formsOf(await t.pane(ADD_ITEM))[0]!
  expect(form.fields.find((f) => f.name === 'name')?.error).toBe('Give it a name with letters or digits')
  await t.act(ADD_ITEM, 'write', { name: 'tidy', description: '', body: 'y' })
  form = formsOf(await t.pane(ADD_ITEM))[0]!
  expect(form.fields.find((f) => f.name === 'description')?.error).toBe('Say when agents should use it')
  expect(form.fields.find((f) => f.name === 'name')?.error).toBeUndefined()
  await t.act(ADD_ITEM, 'write', { name: 'tidy', description: 'Tidies', body: 'Do it' })
  await t.act(ADD_ITEM, 'write', { name: 'Tidy', description: 'Again', body: 'Do it' })
  form = formsOf(await t.pane(ADD_ITEM))[0]!
  expect(form.fields.find((f) => f.name === 'name')?.error).toBe('You already have a skill named tidy')
  expect(t.items()).toHaveLength(1)
})

it("an installed skill's pane edits its description and instructions, keeping the rest of its front matter", async () => {
  const t = tab()
  const dir = join(t.storage.dir, 'skills', 'pdf')
  write(join(dir, 'SKILL.md'), '---\nname: pdf\ndescription: >\n  Reads PDFs\n  and forms\nlicense: MIT\nmetadata:\n  version: 2\n---\n\n# PDF\n\nOld steps.\n')
  let pane = await t.pane('pdf')
  expect(buttonsOf(pane)).toEqual(expect.arrayContaining(['Edit', 'Turn off']))
  // Removing it is the Marketplace's Uninstall, above the pane: no second way in the card.
  expect(buttonsOf(pane)).not.toContain('Delete')
  expect(formsOf(pane)).toEqual([])

  await t.act('pdf', 'edit', 'pdf')
  pane = await t.pane('pdf')
  const form = formsOf(pane)[0]!
  expect(buttonsOf(pane)).not.toContain('Edit')
  expect(form.fields.map((f) => [f.name, f.value])).toEqual([
    ['description', 'Reads PDFs and forms'],
    ['body', '# PDF\n\nOld steps.'],
  ])
  await t.act('pdf', 'save', { description: 'Reads, fills and merges PDFs', body: '# PDF\n\nNew steps.' })
  const md = readFileSync(join(dir, 'SKILL.md'), 'utf8')
  expect(md).toBe('---\nname: pdf\ndescription: "Reads, fills and merges PDFs"\nlicense: MIT\nmetadata:\n  version: 2\n---\n\n# PDF\n\nNew steps.\n')
  expect(formsOf(await t.pane('pdf'))).toEqual([])
  expect(t.items()[0]?.description).toBe('Reads, fills and merges PDFs')

  // An empty description isn't saved; the form stays open with why.
  await t.act('pdf', 'edit', 'pdf')
  await t.act('pdf', 'save', { description: ' ', body: 'x' })
  expect(formsOf(await t.pane('pdf'))[0]!.fields[0]!.error).toBe('Say when agents should use it')
  expect(readFileSync(join(dir, 'SKILL.md'), 'utf8')).toBe(md)
  await t.act('pdf', 'cancel-edit')
  expect(formsOf(await t.pane('pdf'))).toEqual([])
})

it('editedSkillText adds a description after name when there was none', () => {
  expect(editedSkillText('---\nname: x\n---\nold', 'New one', 'Body')).toBe('---\nname: x\ndescription: "New one"\n---\n\nBody\n')
})

it("a skill made in Kothar says where it came from once, and the Marketplace's Uninstall is how it goes", async () => {
  const t = tab()
  await t.act(ADD_ITEM, 'write', { name: 'tidy', description: 'Tidies', body: 'Do it' })
  const pane = await t.pane('tidy')
  const texts = all(pane).flatMap((v) => (v.type === 'text' ? [v.text] : []))
  expect(texts).toContain(WRITTEN)
  expect(texts.join('\n')).not.toMatch(/From (Written|Made by|Added)/)
  const card = all(pane).find((v) => v.type === 'card' && v.title === 'tidy') as Extract<ExtensionView, { type: 'card' }>
  expect(card.badges?.find((b) => b.text === 'Yours')).toEqual({ text: 'Yours', tone: 'muted' })
  expect(buttonsOf(pane)).not.toContain('Delete')
  // Uninstall does what the card's Delete did: the library removes the skill's folder.
  const dir = join(t.storage.dir, 'skills', 'tidy')
  expect(existsSync(dir)).toBe(true)
  await t.uninstall('tidy')
  expect(existsSync(dir)).toBe(false)
})

it('Settings → Skills lists the skills by name, each with its switch, the first few and then how many more', async () => {
  const t = tab()
  const names = Array.from({ length: 10 }, (_, i) => `skill-${String(i).padStart(2, '0')}`)
  for (const name of names) await t.act(ADD_ITEM, 'write', { name, description: `Does ${name}`, body: 'Do it' })
  type Item = { key: string; label: string; button?: { switch?: boolean; pressed?: boolean; action: { name: string; value?: unknown } } }
  const list = () => all(t.settings()).find((v) => v.type === 'list') as unknown as { label: string; items: Item[] }
  expect(list().items.map((i) => i.label)).toEqual(names.slice(0, 8))
  expect(list().items.every((i) => i.button?.switch === true && i.button.pressed === true)).toBe(true)
  const texts = all(t.settings()).flatMap((v) => (v.type === 'text' ? [v.text] : []))
  expect(texts).toContain('10 skills, 10 on')
  expect(texts).toContain('And 2 more in Add skills…')
  // Only the switch turns one off; the row has no action of its own.
  expect(list().items[0]).not.toHaveProperty('action')
  await t.settingsAct('off', 'skill-00')
  expect(list().items[0]!.button).toMatchObject({ pressed: false, action: { name: 'on', value: 'skill-00' } })
})

it("Settings → Skills: each skill's row opens its pane in the Marketplace by a link; only the switch sends an action", async () => {
  const t = tab()
  await t.act(ADD_ITEM, 'write', { name: 'Tidy imports', description: 'Sorts imports', body: 'Do it' })
  type Item = { key: string; url?: string; action?: unknown; button?: { switch?: boolean } }
  const list = () => all(t.settings()).find((v) => v.type === 'list') as unknown as { items: Item[] }
  const row = list().items[0]!
  expect(row.url).toBe('kothar:marketplace/skill/tidy-imports')
  // The link only opens a page: the row sends nothing, and the switch is still the one thing that changes it.
  expect(row).not.toHaveProperty('action')
  expect(row.button?.switch).toBe(true)
})
