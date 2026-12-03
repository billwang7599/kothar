import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { ExtensionContext, ExtensionView } from '@kothar/extension-api'
import { createSkillsExtension, MAX_SHOWN, skillBody } from './index.ts'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

function page() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-r13-skills-')))
  cleanups.push(() => rmSync(home, { recursive: true, force: true }))
  const dir = join(home, 'garage', 'extensions', 'skills')
  const storage = {
    dir,
    read: (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : undefined),
    write: (name: string, text: string) => write(join(dir, name), text),
  }
  const context = { host: { storage, home, refresh() {}, reveal: async () => {} } } as unknown as ExtensionContext
  // A skill's pane in the Skills tab.
  const market = createSkillsExtension({ home, env: {} }).marketplace!
  return {
    root: join(dir, 'skills'),
    render: (item: string) => market.render(item, context),
    act: (name: string, value: string) => market.onAction!({ name, value }, value, context),
  }
}

const viewsIn = (view: ExtensionView): ExtensionView[] => [view, ...('children' in view ? view.children.flatMap(viewsIn) : [])]
const cardOf = (view: ExtensionView, title: string) => viewsIn(view).find((v) => v.type === 'card' && v.title === title)

it('shows a skill’s SKILL.md without its front matter', async () => {
  const p = page()
  write(join(p.root, 'release-notes', 'SKILL.md'), '---\nname: release-notes\ndescription: Writes release notes\n---\n\n# Release notes\n\nList each change.\n')
  const card = cardOf(await p.render('release-notes'), 'release-notes')!
  const body = cardOf(card, 'SKILL.md')
  expect(body).toMatchObject({ type: 'card', open: true, children: [{ type: 'markdown', text: '# Release notes\n\nList each change.' }] })
})

it('says whether agents see a skill', async () => {
  const p = page()
  write(join(p.root, 'release-notes', 'SKILL.md'), '---\nname: release-notes\ndescription: Writes release notes\n---\nBody\n')
  const badges = async () => {
    const card = cardOf(await p.render('release-notes'), 'release-notes')!
    return card.type === 'card' ? card.badges?.map((b) => b.text) : undefined
  }
  expect(await badges()).toContain('Agents see it')
  await p.act('off', 'release-notes')
  expect(await badges()).toContain('Off')
  expect(await badges()).not.toContain('Agents see it')
})

it('cuts a long SKILL.md, and gives nothing for one it can’t read', () => {
  const p = page()
  write(join(p.root, 'long', 'SKILL.md'), `---\nname: long\ndescription: Long\n---\n${'x'.repeat(MAX_SHOWN + 50)}`)
  expect(skillBody(join(p.root, 'long'))!.length).toBe(MAX_SHOWN + 3)
  expect(skillBody(join(p.root, 'missing'))).toBeUndefined()
})
