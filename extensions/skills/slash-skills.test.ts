import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { MAX_READ, withPickedSkill } from './index.ts'
import type { Skill } from './library.ts'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

// A library of one skill folder, on or off.
function libraryWith(name: string, md: string, on = true) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-slash-')))
  dirs.push(dir)
  mkdirSync(join(dir, name))
  writeFileSync(join(dir, name, 'SKILL.md'), md)
  const skill = { id: name, dir: join(dir, name), on, description: '', source: 'Added by hand' } as Skill
  return { get: (id: string) => (id === name ? skill : undefined), dir: skill.dir }
}

const MD = '---\nname: release-notes\ndescription: Notes\n---\n\n# Release notes\n\nGroup by area.\n'

it('puts the picked skill’s SKILL.md in place of its /name, then the rest of the message', () => {
  const library = libraryWith('release-notes', MD)
  const sent = withPickedSkill('/release-notes for v0.4, user-facing only', library)
  expect(sent).toBe(
    [
      `[The user picked the skill "release-notes" for this message. Follow it. Its SKILL.md, from ${library.dir}, is below; read_skill_file reads a file it mentions.]`,
      MD.trim(),
      '[End of the skill "release-notes". The user\'s message follows.]',
      'for v0.4, user-facing only',
    ].join('\n\n'),
  )
  expect(withPickedSkill('/release-notes', library).endsWith('The user\'s message follows.]')).toBe(true)
})

it('finds it after a mode’s prefix, which comes before the user’s own text', () => {
  const library = libraryWith('release-notes', MD)
  const sent = withPickedSkill('Research this deeply.\n\n/release-notes go', library)
  expect(sent.startsWith('Research this deeply.\n\n[The user picked the skill "release-notes"')).toBe(true)
  expect(sent.endsWith('\n\ngo')).toBe(true)
})

it('leaves ordinary text, unknown names and skills that are off as typed', () => {
  const library = libraryWith('release-notes', MD)
  for (const text of ['/usr/bin/env node', '/nothing here', 'see /release-notes', 'mid\n/release-notes', '/release-notesX']) {
    expect(withPickedSkill(text, library), text).toBe(text)
  }
  expect(withPickedSkill('/release-notes go', libraryWith('release-notes', MD, false))).toBe('/release-notes go')
})

it('cuts a huge SKILL.md, as read_skill_file does', () => {
  const library = libraryWith('big', `---\nname: big\ndescription: x\n---\n\n${'a'.repeat(MAX_READ + 10)}`)
  const sent = withPickedSkill('/big', library)
  expect(sent).toContain(`[cut at ${MAX_READ} characters; read_skill reads it all]`)
  expect(sent.length).toBeLessThan(MAX_READ + 1000)
})
