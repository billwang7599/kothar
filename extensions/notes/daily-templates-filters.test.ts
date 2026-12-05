import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { dayName, fillTemplate, parseQuery, passesFilters, type Note } from './index.ts'
import { buttonsIn, editorIn, rowsOf, startNotes, viewsIn } from './test-popup.ts'

const NOON = new Date(2026, 10, 29, 12, 5).getTime()
const menuLabels = (view: Parameters<typeof viewsIn>[0]) =>
  viewsIn(view).flatMap((v) => (v.type === 'actions' && v.label === 'Note actions' ? v.items.map((i) => ('label' in i ? i.label : '—')) : []))

it('reads tag: and path: filters, and a lone #tag, out of a search', () => {
  expect(parseQuery('refund tag:Checkout path:Daily/ #ops')).toEqual({ text: 'refund', tags: ['checkout', 'ops'], paths: ['daily/'] })
  expect(parseQuery('issue #12')).toEqual({ text: 'issue #12', tags: [], paths: [] })
  const note = { file: 'Daily/2026-11-29.md' } as Note
  expect(passesFilters(note, ['work/ops'], parseQuery('tag:work'))).toBe(true)
  expect(passesFilters(note, ['work'], parseQuery('tag:work/ops'))).toBe(false)
  expect(passesFilters(note, [], parseQuery('path:daily'))).toBe(true)
})

it('fills a template’s title, date and time', () => {
  expect(dayName(NOON)).toBe('2026-11-29')
  expect(fillTemplate('# {{title}}\n{{ date }} {{TIME}} {{other}}', 'Sync', NOON)).toBe('# Sync\n2026-11-29 12:05 {{other}}')
})

it('filters the list by tag: and path:, and never makes a note from a filtered search', async () => {
  const { space, panel, act, notesDir } = await startNotes()
  space('refunds.md', '# Refunds\n\nCoupons round down. #checkout\n')
  space('Daily/2026-11-28.md', '# 2026-11-28\n\nRefunds review. #checkout\n')
  space('supplier.md', '# Supplier\n\nRefunds via the portal. #suppliers\n')
  await panel({ opened: true })
  let view = await act('search', 'refunds tag:checkout')
  expect(rowsOf(view, 'This space').map((r) => r.label)).toEqual(['Refunds', '2026-11-28'])
  expect(buttonsIn(view).some((b) => b.label.startsWith('New note “'))).toBe(false)
  view = await act('search', 'path:daily')
  expect(rowsOf(view, 'This space').map((r) => r.label)).toEqual(['2026-11-28'])
  view = await act('go', 'tag:nothing')
  expect(rowsOf(view, 'This space')).toEqual([])
  expect(() => readFileSync(join(notesDir, 'tag-nothing.md'))).toThrow()
})

it('opens today’s note, making it in Daily/ from Templates/Daily once', async () => {
  const { space, panel, act, notesDir, chatId } = await startNotes({ now: () => NOON })
  space('Templates/Daily.md', '# {{date}}\n\n## Done\n\n## Next\n')
  await panel({ opened: true })
  let view = await act('today')
  expect(readFileSync(join(notesDir, 'Daily', '2026-11-29.md'), 'utf8')).toBe(`---\nname: 2026-11-29\ndescription: \nspaces: [${chatId}]\n---\n\n# 2026-11-29\n\n## Done\n\n## Next\n`)
  expect(editorIn(view)).toMatchObject({ type: 'editor', label: '2026-11-29' })
  await act('open', rowsOf(view, 'This space').find((r) => r.label === 'Daily')!.key)
  view = await act('today')
  expect(editorIn(view)).toMatchObject({ label: '2026-11-29' })
  expect(rowsOf(view, 'This space').filter((r) => r.label === '2026-11-29')).toHaveLength(1)
})

it('lists templates in ⋯ and makes a note from one with its fields filled in', async () => {
  const { global, panel, act, notesDir } = await startNotes({ now: () => NOON })
  global('Templates/meeting.md', '# {{title}}\n\n## Agenda\n')
  let view = await panel({ opened: true })
  expect(menuLabels(view)).toContain('New from “meeting”')
  view = await act('template', 'global:Templates/meeting.md')
  expect(editorIn(view)).toMatchObject({ label: 'meeting 2026-11-29' })
  expect(readFileSync(join(notesDir, 'meeting-2026-11-29.md'), 'utf8')).toContain('# meeting 2026-11-29\n\n## Agenda\n')
})
