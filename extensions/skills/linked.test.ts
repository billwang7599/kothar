import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { ExtensionContext, ExtensionView } from '@kothar/extension-api'
import { ADD_ITEM, createSkillsExtension, invalidLinkedItem, linkItem, shadowedItem } from './index.ts'

// Linked folders: skills used where they are (such as ~/.claude/skills, which an automation keeps up to date), read
// again for every message and every read_skill, never copied.

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

const temp = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-linked-skills-')))
  cleanups.push(() => {
    try {
      chmodSync(dir, 0o755)
    } catch {}
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}
const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
const skillMd = (name: string, description = `Use for ${name}`, body = `# ${name}\n`) => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}`

function page() {
  const home = temp()
  const dir = temp()
  const storage = {
    dir,
    read: (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : undefined),
    write: (name: string, text: string) => write(join(dir, name), text),
  }
  const revealed: string[] = []
  const context = { host: { storage, home, refresh() {}, reveal: (path: string) => revealed.push(path) }, caller: { name: 'Work' } } as unknown as ExtensionContext
  const extension = createSkillsExtension({ home, env: {} })
  const market = extension.marketplace!
  const tool = (name: string) => extension.tools!.find((t) => t.name === name)!
  return {
    home,
    revealed,
    root: join(dir, 'skills'),
    claude: join(home, '.claude', 'skills'),
    state: () => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')),
    index: () => extension.instructions!({ tools: true } as never, context) as string | undefined,
    read: async (name: string) => String(await tool('read_skill').run({ name }, context as never)),
    readFile: async (name: string, file: string) => String(await tool('read_skill_file').run({ name, file }, context as never)),
    items: () => market.items([], context),
    pane: (item: string) => market.render(item, context),
    act: (name: string, value?: unknown, item = ADD_ITEM) => market.onAction!({ name, value } as never, item, context),
    settings: () => extension.settingsView!.render(context) as ExtensionView,
    message: (text: string) => extension.transformMessage!(text, {} as never, context) as string,
  }
}

const textsOf = (view: ExtensionView): string[] => {
  const out: string[] = []
  const walk = (node: ExtensionView) => {
    if ('text' in node && typeof node.text === 'string') out.push(node.text)
    if (node.type === 'card') out.push(node.title)
    if (node.type === 'button') out.push(node.label)
    if (node.type === 'list') out.push(...node.items.map((i) => i.label))
    if ('children' in node) node.children.forEach(walk)
  }
  walk(view)
  return out
}

it('uses a linked folder’s skills where they are: in the index and read_skill, with edits on disk showing at once', async () => {
  const p = page()
  write(join(p.claude, 'deploy', 'SKILL.md'), skillMd('deploy', 'Ship the app', 'Run make ship'))
  write(join(p.claude, 'deploy', 'steps.md'), 'Step one')
  expect(p.index()).toBeUndefined()

  await p.act('link', '~/.claude/skills')
  expect(p.state().links).toEqual([p.claude])
  expect(p.index()).toContain('- deploy: Ship the app')
  expect(await p.read('deploy')).toContain(`Skill deploy, in ${join(p.claude, 'deploy')}`)
  expect(await p.read('deploy')).toContain('Run make ship')
  expect(await p.readFile('deploy', 'steps.md')).toBe('Step one')
  // Nothing is copied into Kothar's library.
  expect(existsSync(p.root)).toBe(false)

  // An outside automation rewrites the skill and adds one: the next read and the next index see both, with no import.
  write(join(p.claude, 'deploy', 'SKILL.md'), skillMd('deploy', 'Ship the app, now to prod', 'Run make ship-prod'))
  write(join(p.claude, 'deploy', 'steps.md'), 'Step two')
  write(join(p.claude, 'review', 'SKILL.md'), skillMd('review', 'Review a diff'))
  expect(await p.read('deploy')).toContain('Run make ship-prod')
  expect(await p.readFile('deploy', 'steps.md')).toBe('Step two')
  expect(p.index()).toContain('- deploy: Ship the app, now to prod')
  expect(p.index()).toContain('- review: Review a diff')
  // The / picker reads it live too.
  expect(p.message('/deploy now')).toContain('Run make ship-prod')

  // Unlink: gone from the index and the tools; the folder stays.
  await p.act('unlink', p.claude)
  expect(p.index()).toBeUndefined()
  await expect(p.read('deploy')).rejects.toThrow('No skill named deploy is on')
  expect(existsSync(join(p.claude, 'deploy', 'SKILL.md'))).toBe(true)
  expect(p.state().links).toEqual([])
})

it('lists a linked folder and its skills under Installed, with no Uninstall, and its pane offers Unlink', async () => {
  const p = page()
  write(join(p.root, 'mine', 'SKILL.md'), skillMd('mine'))
  write(join(p.claude, 'deploy', 'SKILL.md'), skillMd('deploy', 'Ship the app'))
  await p.act('link', p.claude)
  const items = p.items().filter((i) => i.installed)
  expect(items.map((i) => [i.id, i.name, i.badge?.text, i.removable])).toEqual([
    ['mine', 'mine', 'On', undefined],
    [linkItem(p.claude), 'Linked · ~/.claude/skills', 'Folder', false],
    ['deploy', 'deploy', 'Linked', false],
  ])
  expect(items[1]!.description).toBe('1 skill, read live from this folder')
  const folder = textsOf(await p.pane(linkItem(p.claude)))
  expect(folder).toContain('1 skill')
  expect(folder).toContain('Unlink')
  expect(folder).toContain('Show in Finder')
  // A linked skill's pane: on/off and a Kothar copy, never Edit or Delete.
  const skill = textsOf(await p.pane('deploy'))
  expect(skill).toEqual(expect.arrayContaining(['Turn off', 'Make a Kothar copy']))
  expect(skill).not.toContain('Edit')
  expect(skill).not.toContain('Delete')
  await expect(p.act('delete', 'deploy', 'deploy')).rejects.toThrow("Kothar doesn't delete it")
  await expect(p.act('save', { description: 'x', body: 'y' }, 'deploy')).resolves.toBeUndefined()
  expect(readFileSync(join(p.claude, 'deploy', 'SKILL.md'), 'utf8')).toBe(skillMd('deploy', 'Ship the app'))
  // Show in Finder works for the linked folder and its skills, and nowhere else outside Kothar.
  await p.act('reveal', p.claude)
  await p.act('reveal', join(p.claude, 'deploy'))
  expect(p.revealed).toEqual([p.claude, join(p.claude, 'deploy')])
  await expect(p.act('reveal', p.home)).rejects.toThrow("isn't in your skills")
})

it('turns one linked skill off without touching the others or a Kothar skill of the same name', async () => {
  const p = page()
  write(join(p.claude, 'deploy', 'SKILL.md'), skillMd('deploy'))
  write(join(p.claude, 'review', 'SKILL.md'), skillMd('review'))
  await p.act('link', p.claude)
  await p.act('off', 'deploy', 'deploy')
  expect(p.state().linkOff).toEqual({ [p.claude]: ['deploy'] })
  expect(p.state().off).toEqual([])
  expect(p.index()).not.toContain('- deploy:')
  expect(p.index()).toContain('- review:')
  await expect(p.read('deploy')).rejects.toThrow('No skill named deploy is on')
  expect(p.items().find((i) => i.id === 'deploy')).toMatchObject({ off: true, badge: { text: 'Off' } })
  await p.act('on', 'deploy', 'deploy')
  expect(p.index()).toContain('- deploy:')
})

it("lets Kothar's own skills win a name clash, then linked folders in link order, and shows the shadowed ones", async () => {
  const p = page()
  const team = join(p.home, 'team-skills')
  write(join(p.root, 'deploy', 'SKILL.md'), skillMd('deploy', 'Kothar deploy'))
  write(join(p.claude, 'deploy', 'SKILL.md'), skillMd('deploy', 'Claude deploy'))
  write(join(p.claude, 'review', 'SKILL.md'), skillMd('review', 'Claude review'))
  write(join(team, 'review', 'SKILL.md'), skillMd('review', 'Team review'))
  await p.act('link', p.claude)
  await p.act('link', team)

  expect(p.index()).toContain('- deploy: Kothar deploy')
  expect(p.index()).toContain('- review: Claude review')
  expect(p.index()).not.toContain('Claude deploy')
  expect(p.index()).not.toContain('Team review')
  expect(await p.read('review')).toContain(join(p.claude, 'review'))

  const shadowed = p.items().filter((i) => i.badge?.text === 'Shadowed')
  expect(shadowed.map((i) => [i.id, i.description, i.off])).toEqual([
    [shadowedItem({ linked: p.claude, id: 'deploy' }), 'Not used: your Kothar skill has the same name', true],
    [shadowedItem({ linked: team, id: 'review' }), 'Not used: ~/.claude/skills has the same name', true],
  ])
  expect(textsOf(await p.pane(shadowed[1]!.id))).toContain('Unlink the earlier folder to use this one instead.')

  // Unlinking the first folder lets the second one's review through.
  await p.act('unlink', p.claude)
  expect(p.index()).toContain('- review: Team review')
})

it('shows a missing or unreadable linked folder with its error, and an invalid SKILL.md in one as Invalid', async () => {
  const p = page()
  write(join(p.claude, 'deploy', 'SKILL.md'), skillMd('deploy'))
  write(join(p.claude, 'broken', 'SKILL.md'), '---\nname: broken\n---\n')
  await p.act('link', p.claude)

  const invalid = p.items().find((i) => i.id === invalidLinkedItem(join(p.claude, 'broken')))
  expect(invalid).toMatchObject({ name: 'broken', installed: true, removable: false, badge: { text: 'Invalid' } })
  expect(invalid!.error).toContain('Fix its SKILL.md in ~/.claude/skills/broken')
  const pane = textsOf(await p.pane(invalid!.id))
  expect(pane).toContain('In the linked folder ~/.claude/skills; fix its SKILL.md there.')
  expect(pane).not.toContain('Delete')
  expect(textsOf(p.settings())[0]).toBe('1 skill, 1 on, 1 from 1 linked folder, 1 invalid')

  // The folder is moved away: no crash, its row says why, and nothing from it reaches agents.
  renameSync(p.claude, `${p.claude}-moved`)
  expect(p.index()).toBeUndefined()
  expect(p.items().find((i) => i.id === linkItem(p.claude))).toMatchObject({ error: 'The folder is gone: it was moved or deleted' })
  expect(textsOf(await p.pane(linkItem(p.claude)))).toContain('The folder is gone: it was moved or deleted')
  expect(textsOf(p.settings())).toContain('~/.claude/skills: The folder is gone: it was moved or deleted')
  // It comes back: so do its skills.
  renameSync(`${p.claude}-moved`, p.claude)
  expect(p.index()).toContain('- deploy:')

  // Unreadable (where permissions apply; root reads anything).
  if (process.getuid?.() !== 0) {
    chmodSync(p.claude, 0o000)
    expect(p.items().find((i) => i.id === linkItem(p.claude))).toMatchObject({ error: "Kothar isn't allowed to read it" })
    expect(p.index()).toBeUndefined()
    chmodSync(p.claude, 0o755)
  }
})

it('makes a Kothar copy of a linked skill to edit, which then comes first', async () => {
  const p = page()
  write(join(p.claude, 'deploy', 'SKILL.md'), skillMd('deploy', 'Ship the app'))
  write(join(p.claude, 'deploy', 'steps.md'), 'Step one')
  await p.act('link', p.claude)
  await p.act('copy', 'deploy', 'deploy')
  expect(readFileSync(join(p.root, 'deploy', 'steps.md'), 'utf8')).toBe('Step one')
  expect(await p.read('deploy')).toContain(`Skill deploy, in ${join(p.root, 'deploy')}`)
  expect(p.items().filter((i) => i.badge?.text === 'Shadowed').map((i) => i.name)).toEqual(['deploy'])
  // The copy is Kothar's own: it can be edited; the linked file stays as it was.
  await p.act('edit', 'deploy', 'deploy')
  await p.act('save', { description: 'Ship it my way', body: 'My steps' }, 'deploy')
  expect(p.index()).toContain('- deploy: Ship it my way')
  expect(readFileSync(join(p.claude, 'deploy', 'SKILL.md'), 'utf8')).toBe(skillMd('deploy', 'Ship the app'))
})

it("says why a folder can't be linked, in the Link form", async () => {
  const p = page()
  await p.act('link', { dir: '~/nowhere' })
  const form = (view: ExtensionView): ExtensionView | undefined =>
    view.type === 'form' && view.key === 'link' ? view : 'children' in view ? view.children.map(form).find(Boolean) : undefined
  expect(form(await p.pane(ADD_ITEM))).toMatchObject({ error: `${join(p.home, 'nowhere')} isn't a folder` })
  await p.act('link', { dir: '' })
  expect(form(await p.pane(ADD_ITEM))).toMatchObject({ error: 'Type or pick a folder to link' })
  mkdirSync(p.root, { recursive: true })
  await p.act('link', p.root)
  expect(form(await p.pane(ADD_ITEM))).toMatchObject({ error: expect.stringContaining("Kothar's own skills folder") })
  mkdirSync(p.claude, { recursive: true })
  await p.act('link', p.claude)
  expect(form(await p.pane(ADD_ITEM))).not.toHaveProperty('error')
  expect(p.state().links).toEqual([p.claude])
})
