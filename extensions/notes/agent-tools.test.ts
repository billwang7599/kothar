import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { editedBody } from './store.ts'
import { startNotes } from './test-popup.ts'

it('swaps a passage found once and appends on a new line', () => {
  expect(editedBody('# Log\n\n- one\n', { append: '- two' })).toBe('# Log\n\n- one\n- two\n')
  expect(editedBody('', { append: 'first\n\n' })).toBe('first\n')
  expect(editedBody('a [ ] b', { old: '[ ]', new: '[x]' })).toBe('a [x] b')
  expect(() => editedBody('a b a', { old: 'a', new: 'c' })).toThrow(/more than once/)
  expect(() => editedBody('a', { old: 'z', new: 'c' })).toThrow(/isn’t in the note/)
})

it('edit_note appends to a note and changes one passage, keeping its front matter and the rest byte for byte', async () => {
  const { space, tool, notesDir, chatId } = await startNotes()
  space('log.md', '---\nname: Log\ndescription: Work log\nowner: priya\n---\n\n# Log\n\n- [ ] ship   coupons\n')
  expect((await tool('edit_note', { name: 'log', append: '- Paired with Sam' })).isError).toBe(false)
  expect((await tool('edit_note', { name: 'Log', old: '- [ ] ship', new: '- [x] ship' })).isError).toBe(false)
  expect(readFileSync(join(notesDir, 'log.md'), 'utf8')).toBe(
    `---\nname: Log\ndescription: Work log\nspaces: [${chatId}]\nowner: priya\n---\n\n# Log\n\n- [x] ship   coupons\n- Paired with Sam\n`,
  )
  const missing = await tool('edit_note', { name: 'Log', old: 'nothing like this', new: 'x' })
  expect(missing).toMatchObject({ isError: true })
  expect(missing.text).toMatch(/isn’t in the note/)
  expect((await tool('edit_note', { name: 'Log' })).text).toMatch(/Give old and new, or append/)
  expect((await tool('edit_note', { name: 'Nope', append: 'x' })).text).toMatch(/No note named "Nope"/)
})

it('list_notes and search_notes give tags and filter by tag and folder', async () => {
  const { space, global, tool } = await startNotes()
  space('refunds.md', '# Refunds\n\nCoupons round down. #checkout/coupons\n')
  space('Daily/2026-11-28.md', '# 2026-11-28\n\nRefunds review. #checkout\n')
  global('supplier.md', '---\nname: Supplier\ntags: [suppliers]\n---\n\nRefunds via the portal.\n')
  const names = (text: string) => (JSON.parse(text) as { name: string }[]).map((n) => n.name).sort()
  const all = JSON.parse((await tool('list_notes')).text) as { name: string; tags: string[] }[]
  expect(all.find((n) => n.name === 'Supplier')?.tags).toEqual(['suppliers'])
  expect(names((await tool('list_notes', { tag: '#checkout' })).text)).toEqual(['2026-11-28', 'Refunds'])
  expect(names((await tool('list_notes', { folder: 'daily/' })).text)).toEqual(['2026-11-28'])
  expect(names((await tool('search_notes', { query: 'refunds tag:checkout' })).text)).toEqual(['2026-11-28', 'Refunds'])
  expect(names((await tool('search_notes', { query: 'path:daily' })).text)).toEqual(['2026-11-28'])
})

it('write_note makes a new note in the folder asked for, and leaves an existing one where it is', async () => {
  const { space, tool, notesDir } = await startNotes()
  space('plan.md', '# Plan\n')
  expect((await tool('write_note', { name: 'Standup', body: 'Notes', folder: 'Meetings' })).isError).toBe(false)
  expect(readFileSync(join(notesDir, 'Meetings', 'standup.md'), 'utf8')).toContain('Notes')
  expect((await tool('write_note', { name: 'Plan', body: 'New plan', folder: 'Elsewhere' })).isError).toBe(false)
  expect(readFileSync(join(notesDir, 'plan.md'), 'utf8')).toContain('New plan')
  expect((await tool('write_note', { name: 'X', body: 'x', folder: '../out' })).isError).toBe(true)
})
