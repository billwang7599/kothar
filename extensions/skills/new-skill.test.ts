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

const skill = { name: 'tidy', description: 'Sort', body: 'Sort them.' }

it("refuses one that can't be saved", () => {
  expect(() => plannedSkill({ ...skill, name: '!!' })).toThrow('needs a name')
  expect(() => plannedSkill({ ...skill, description: ' ' })).toThrow("can't be saved: its SKILL.md has no description")
  expect(() => plannedSkill({ ...skill, description: 'x'.repeat(1025) })).toThrow('over 1024')
})

it.each([
  ...['\u0000', '\u0007', '\u0085', '\u00AD', '\u034F', '\u115F', '\u180E', '\u200B', '\u200C', '\u200D', '\u2028', '\u2060', '\u2062', '\u2063'],
  ...['\u2800', '\u3164', '\uFE00', '\uFE0F', '\uFEFF', '\uFFA0', '\uFFF9', '\u{1D159}', '\u{E0041}', '\u{E0101}'],
])('refuses %j, which the card would not show, and says which it is', (hidden) => {
  const code = `invisible characters the user couldn’t check (U+${hidden.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')})`
  expect(() => plannedSkill({ ...skill, body: `Sort${hidden}them` })).toThrow(code)
  expect(() => plannedSkill({ ...skill, description: `Sort${hidden}them` })).toThrow(code)
})

it.each([
  ['joiners between Latin letters', 'a\u200Db'],
  ['a run of joiners in Persian', 'می\u200C\u200Cخواهم'],
  ['a mixed run of joiners in Hindi', 'क्\u200D\u200Cष'],
  ['a run of variation selectors', 'Sort\uFE00\uFE01\uFE0F'],
  ['a second selector on an emoji', '❤\uFE0F\uFE0F'],
  ['a joiner left after an emoji', '👩\u200D'],
  ['tags after a flag that has none', '🏴\u{E0061}\u{E0062}\u{E007F}'],
])('refuses %s', (_, text) => {
  expect(() => plannedSkill({ ...skill, body: text })).toThrow('invisible characters')
  expect(() => plannedSkill({ ...skill, description: text })).toThrow('invisible characters')
})

it('does not let the end of the description excuse a joiner at the start of the body', () => {
  expect(() => plannedSkill({ ...skill, description: 'می', body: '\u200Cخواهم' })).toThrow('U+200C')
})

it.each([
  ['a family', '👨\u200D👩\u200D👧\u200D👦'],
  ['a heart', '❤\uFE0F'],
  ['a keycap', '1\uFE0F\u20E3'],
  ['flags', '🇯🇵 🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}'],
  ['Persian', 'می\u200Cخواهم'],
  ['Hindi', 'क्\u200Dष'],
  ['Hebrew', 'שָׁלוֹם'],
  ['Japanese', '名前を\u3000整理する'],
  ['text-turning characters, which the card shows by their code', 'a\u202Eb\u200Ec'],
])('saves %s unchanged', (_, text) => {
  const planned = plannedSkill({ ...skill, description: `Sort ${text} well`, body: text })
  expect(planned.body).toBe(text)
  expect(planned.description).toBe(`Sort ${text} well`.replace(/\s+/g, ' '))
  expect(parseSkill(skillText(planned.id, planned.description, planned.body))).toMatchObject({ description: planned.description })
})

it('drops a byte order mark at the start', () => {
  expect(plannedSkill({ name: '\uFEFFtidy', description: '\uFEFFSort', body: '\uFEFFSort them.' })).toEqual({ id: 'tidy', description: 'Sort', body: 'Sort them.' })
})
