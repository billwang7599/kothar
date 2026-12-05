import { cpSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { until } from '@kothar/core/test-wait'
import { parseNote } from './index.ts'
import { buttonsIn, editorIn, rowsOf, startNotes } from './test-popup.ts'

// One folder holds every note; a note's spaces line says where it shows.

it('reads and writes the spaces line: all (or none), a list, a block list, or no spaces', () => {
  expect(parseNote('---\nname: A\n---\n\nx', 'a.md').spaces).toBeUndefined()
  expect(parseNote('---\nname: A\nspaces: all\n---\n\nx', 'a.md').spaces).toBeUndefined()
  expect(parseNote('---\nname: A\nspaces: [s1, "s2"]\n---\n\nx', 'a.md').spaces).toEqual(['s1', 's2'])
  expect(parseNote('---\nname: A\nspaces:\n  - s1\n  - s2\ntags: [x]\n---\n\nx', 'a.md')).toMatchObject({ spaces: ['s1', 's2'], extra: ['tags: [x]'] })
  expect(parseNote('---\nname: A\nspaces: []\n---\n\nx', 'a.md').spaces).toEqual([])
})

it('moves a space’s notes from before sharing into the one folder: clashes, pictures, a backup, and safe to run again', async () => {
  const { garage, chatId, global, space, panel, notesDir } = await startNotes()
  global('plan.md', '---\nname: Plan\n---\n\nFor every space\n')
  global('attachments/a.png', 'global picture')
  space('plan.md', '# Plan\n\nThe space’s plan ![](attachments/a.png) ![](attachments/b.png)\n')
  space('attachments/a.png', 'space picture')
  space('attachments/b.png', 'only here')
  space('Daily/2026-11-28.md', '---\nname: 2026-11-28\npinned: true\ntags: [ops]\n---\n\nStandup\n')
  await panel({ opened: true })

  // The note for every space is untouched; the space's takes a free file and keeps its name, shared with the space.
  expect(readFileSync(join(notesDir, 'plan.md'), 'utf8')).toBe('---\nname: Plan\n---\n\nFor every space\n')
  expect(readFileSync(join(notesDir, 'plan 2.md'), 'utf8')).toBe(
    `---\nname: Plan\nspaces: [${chatId}]\n---\n\n# Plan\n\nThe space’s plan ![](attachments/a-2.png) ![](attachments/b.png)\n`,
  )
  // Its pictures come too: one with a taken name gets a free one, and the note's link follows it.
  expect(readFileSync(join(notesDir, 'attachments', 'a.png'), 'utf8')).toBe('global picture')
  expect(readFileSync(join(notesDir, 'attachments', 'a-2.png'), 'utf8')).toBe('space picture')
  expect(readFileSync(join(notesDir, 'attachments', 'b.png'), 'utf8')).toBe('only here')
  // Front matter it had stays.
  expect(readFileSync(join(notesDir, 'Daily', '2026-11-28.md'), 'utf8')).toBe(
    `---\nname: 2026-11-28\npinned: true\nspaces: [${chatId}]\ntags: [ops]\n---\n\nStandup\n`,
  )
  // The space's old folder is kept as it was, renamed, as a backup.
  const chat = join(garage, 'chats', chatId)
  const backup = join(chat, 'notes (before sharing)')
  expect(existsSync(join(chat, 'notes'))).toBe(false)
  expect(readFileSync(join(backup, 'plan.md'), 'utf8')).toBe('# Plan\n\nThe space’s plan ![](attachments/a.png) ![](attachments/b.png)\n')

  // Run again over the same files (as if it stopped before renaming the folder): nothing is copied twice.
  cpSync(backup, join(chat, 'notes'), { recursive: true })
  await panel()
  expect(readdirSync(notesDir).filter((f) => f.endsWith('.md')).sort()).toEqual(['plan 2.md', 'plan.md'])
  expect(readdirSync(join(notesDir, 'attachments')).sort()).toEqual(['a-2.png', 'a.png', 'b.png'])
  expect(existsSync(join(chat, 'notes (before sharing) 2'))).toBe(true)
})

it('shows a note in the spaces it’s shared with, and every note in Home', async () => {
  const { chatId, create, tool, global, notesDir } = await startNotes()
  const other = create('Other')
  global('everyone.md', '---\nname: Everyone\n---\n\nx\n')
  global('both.md', `---\nname: Both\nspaces: [${chatId}, ${other}]\n---\n\nx\n`)
  global('nobody.md', '---\nname: Nobody\nspaces: []\n---\n\nx\n')
  const names = async () => (JSON.parse((await tool('list_notes')).text) as { name: string }[]).map((n) => n.name).sort()
  expect(await names()).toEqual(['Both', 'Everyone'])
  expect(existsSync(join(notesDir, 'nobody.md'))).toBe(true)
})

it('leaves a deleted space’s notes unshared, and takes it out of the notes it shared', async () => {
  const { chatId, create, handle, act, notesDir, panel } = await startNotes()
  const other = create('Other')
  await panel()
  await act('create', { name: 'Mine', scope: 'space' })
  const both = join(notesDir, 'both.md')
  const { writeFileSync } = await import('node:fs')
  writeFileSync(both, `---\nname: Both\nspaces: [${chatId}, ${other}]\n---\n\nx\n`)
  handle({ type: 'chat.delete', chatId })
  await until(() => readFileSync(join(notesDir, 'mine.md'), 'utf8').includes('spaces: []'))
  expect(readFileSync(both, 'utf8')).toContain(`spaces: [${other}]`)
})

it('shares a note from its Shared with list, in place of its text, and keeps an unshared one in Not shared', async () => {
  const { chatId, create, act, panel, notesDir } = await startNotes()
  const other = create('Other')
  await panel({ opened: true })
  let view = await act('create', { name: 'Plan', scope: 'space' })
  // A new note in a space is that space's alone; the button beside its name says so.
  expect(buttonsIn(view).map((b) => b.label)).toContain('This space')
  view = await act('sharing', 'global:plan.md')
  expect(editorIn(view)).toBeUndefined()
  const switches = () => rowsOf(view, 'Shared with').map((r) => `${r.label}: ${r.button?.pressed ? 'on' : 'off'}`)
  expect(switches()).toEqual(['All spaces: off', 'Shop: on', 'Other: off'])
  // Home isn't in the list: it sees every note.
  expect(switches().join()).not.toContain('Home')
  view = await act('share', other)
  expect(switches()).toEqual(['All spaces: off', 'Shop: on', 'Other: on'])
  expect(readFileSync(join(notesDir, 'plan.md'), 'utf8')).toContain(`spaces: [${chatId}, ${other}]`)
  // All spaces on: every switch is on; one off then leaves every other space.
  view = await act('share', 'all')
  expect(switches()).toEqual(['All spaces: on', 'Shop: on', 'Other: on'])
  view = await act('share', other)
  expect(switches()).toEqual(['All spaces: off', 'Shop: on', 'Other: off'])
  // Off with the last space: shared with none, and the list stays open.
  view = await act('share', chatId)
  expect(switches()).toEqual(['All spaces: off', 'Shop: off', 'Other: off'])
  expect(readFileSync(join(notesDir, 'plan.md'), 'utf8')).toContain('spaces: []')
  // Done: the note goes where it is now, Not shared, which shows at All as a folder of its own.
  view = await act('shared')
  expect(editorIn(view)).toMatchObject({ label: 'Plan' })
  expect(buttonsIn(view).map((b) => b.label)).toContain('Not shared')
  view = await act('place', 'all')
  expect(rowsOf(view, 'Folders').map((f) => f.label)).toEqual(['All spaces', 'Shop', 'Other', 'Not shared'])
  view = await act('place', 'unshared')
  expect(rowsOf(view, 'Not shared').map((r) => r.label)).toEqual(['Plan'])
  // A new note made there is shared with no space.
  await act('create', { name: 'Loose', scope: 'global' })
  expect(readFileSync(join(notesDir, 'loose.md'), 'utf8')).toContain('spaces: []')
})

it('says on each row where a note is shared beyond its folder', async () => {
  const { chatId, create, global, panel } = await startNotes()
  const other = create('Other')
  global('both.md', `---\nname: Both\nspaces: [${chatId}, ${other}]\n---\n\nx\n`)
  global('mine.md', `---\nname: Mine\nspaces: [${chatId}]\n---\n\nx\n`)
  const view = await panel({ opened: true })
  const details = rowsOf(view, 'This space').map((r) => `${r.label}: ${r.detail?.split(' · ')[0]}`)
  expect(details.sort()).toEqual(['Both: Shared with 2 spaces', expect.stringMatching(/^Mine: (just now|\d+m)$/)])
})
