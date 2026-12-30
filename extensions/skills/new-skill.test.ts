import { expect, it } from 'vitest'
import { plannedSkill, skillAsk } from './new-skill.ts'
import { parseSkill, skillText } from './skill-md.ts'

it('shows a skill as agents will read it, and saving what was shown gives the same skill', () => {
  for (const [description, body] of [
    ['Sort\n  imports: "all" # of them', '\n\n  Sort them.\n\n---\nname: other\n---\n\n'],
    ['A path, C:\\new\\temp', 'Line one\r\nLine\ttwo'],
    ['Tidy 👩‍💻 名前 שלום', ''],
  ] as const) {
    const planned = plannedSkill({ name: ' Tidy Imports! ', description, body })
    expect(planned.id).toBe('tidy-imports')
    expect(planned.description).toBe(description.replace(/\s+/g, ' '))
    expect(planned.body).toBe(body.trim())
    const saved = parseSkill(skillText(planned.id, planned.description, planned.body))
    expect(saved).toMatchObject({ name: planned.id, description: planned.description })
    expect('body' in saved && saved.body.trim()).toBe(planned.body)
    const { summary } = skillAsk(planned)
    expect(summary).toContain(planned.description)
    expect(summary.endsWith(planned.body || 'No instructions.')).toBe(true)
  }
})

it("refuses one that can't be saved, or has characters the user couldn't see", () => {
  const skill = { name: 'tidy', description: 'Sort', body: 'Sort them.' }
  expect(() => plannedSkill({ ...skill, name: '!!' })).toThrow('needs a name')
  expect(() => plannedSkill({ ...skill, description: ' ' })).toThrow("can't be saved: its SKILL.md has no description")
  expect(() => plannedSkill({ ...skill, description: 'x'.repeat(1025) })).toThrow('over 1024')
  for (const hidden of ['\u0007', '\u0000', '\u{E0041}', '\u{E0101}']) {
    expect(() => plannedSkill({ ...skill, body: `Sort${hidden}` })).toThrow('invisible characters')
    expect(() => plannedSkill({ ...skill, description: `Sort${hidden}` })).toThrow('invisible characters')
  }
})
