import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { ExtensionContext, ExtensionView } from '@kothar/extension-api'
import { createSkillsExtension, homePath } from './index.ts'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

// The library lives under home here, as the garage does for a real user.
function page() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-tidy3-skills-')))
  cleanups.push(() => rmSync(home, { recursive: true, force: true }))
  const dir = join(home, 'Library', 'Kothar', 'extensions', 'skills')
  const storage = {
    dir,
    read: (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : undefined),
    write: (name: string, text: string) => write(join(dir, name), text),
  }
  const revealed: string[] = []
  const reveal = async (path: string) => void revealed.push(path)
  const context = { host: { storage, home, refresh() {}, reveal } } as unknown as ExtensionContext
  const skills = createSkillsExtension({ home, env: {} }).settingsView!
  return { home, root: join(dir, 'skills'), revealed, render: () => skills.render(context), act: (name: string, value: string) => skills.onAction!({ name, value }, context) }
}

const viewsIn = (view: ExtensionView): ExtensionView[] => [view, ...('children' in view ? view.children.flatMap(viewsIn) : [])]

it('shows paths under the home folder as ~/…', () => {
  expect(homePath('/Users/sam/Library/Kothar/skills/a', '/Users/sam')).toBe('~/Library/Kothar/skills/a')
  expect(homePath('/Users/sam', '/Users/sam')).toBe('~')
  expect(homePath('/Users/samuel/x', '/Users/sam')).toBe('/Users/samuel/x')
  expect(homePath('/opt/skills', '/Users/sam')).toBe('/opt/skills')
})

it('shows the library and each skill folder from ~, with the full path on hover and Show in Finder by it', async () => {
  const p = page()
  write(join(p.root, 'release-notes', 'SKILL.md'), '---\nname: release-notes\ndescription: Writes release notes\n---\n\nBody\n')
  write(join(p.root, 'pdf-forms', 'README.md'), '# PDF forms')
  const texts = viewsIn(p.render()).flatMap((v) => (v.type === 'text' && v.mono ? [v] : []))
  expect(texts.map((t) => t.text)).toEqual([
    '~/Library/Kothar/extensions/skills/skills',
    '~/Library/Kothar/extensions/skills/skills/release-notes',
    '~/Library/Kothar/extensions/skills/skills/pdf-forms',
  ])
  expect(texts.map((t) => t.hint)).toEqual([p.root, join(p.root, 'release-notes'), join(p.root, 'pdf-forms')])
  expect(viewsIn(p.render()).some((v) => v.type === 'text' && v.text.includes(p.home))).toBe(false)

  await p.act('reveal', join(p.root, 'release-notes'))
  expect(p.revealed).toEqual([join(p.root, 'release-notes')])
  await expect(p.act('reveal', p.home)).rejects.toThrow("~ isn't in your skills")
})
