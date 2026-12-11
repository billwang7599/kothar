import { afterEach, beforeEach, expect, it } from 'vitest'
import { activityView, type StoredEvent } from './activity.ts'
import { timeWords } from '@kothar/core/shared'
import { localTime } from './time.ts'

// Pinned so the test reads the same anywhere: Toronto, five hours behind UTC in November.
let zone: string | undefined
beforeEach(() => {
  zone = process.env.TZ
  process.env.TZ = 'America/Toronto'
})
afterEach(() => {
  if (zone === undefined) delete process.env.TZ
  else process.env.TZ = zone
})

const now = Date.parse('2026-11-29T15:00:00Z') // 10:00 AM in Toronto
const time = timeWords(() => new Date(now))

it('says a moment in local time, Today, Yesterday or the date, and in full with the zone', () => {
  // 03:30 UTC on the 29th is still the 28th in Toronto.
  expect(localTime(time, '2026-11-29T03:30:00Z').short).toMatch(/^Yesterday 10:30\sPM$/)
  expect(localTime(time, '2026-11-29T14:05:09Z').short).toMatch(/^Today 9:05\sAM$/)
  expect(localTime(time, '2026-11-29T14:05:09Z', { seconds: true, today: false }).short).toMatch(/^9:05:09\sAM$/)
  expect(localTime(time, '2026-11-20T14:05:00Z').short).toMatch(/^Nov 20 9:05\sAM$/)
  expect(localTime(time, '2025-11-20T14:05:00Z').short).toMatch(/^Nov 20, 2025 9:05\sAM$/)
  expect(localTime(time, '2026-11-29T03:30:00Z').full).toMatch(/Saturday, November 28, 2026.*10:30:00\sPM\sEST/)
  expect(localTime(time, 'not a date')).toEqual({ short: 'not a date', full: 'not a date' })
})

it('Activity draws no heading of its own, and shows local times with the full date in a hint', () => {
  const event: StoredEvent = { id: 'e', at: '2026-11-29T03:30:00Z', kind: 'model', by: { name: 'Kothar' }, title: 'Summarised' }
  const view = activityView([{ event, text: () => '' }], 'chat', 'all', time)
  const json = JSON.stringify(view)
  expect(json).not.toContain('"type":"heading"')
  expect(json).not.toContain('2026-11-29T03:30:00Z')
  expect(json).not.toContain('03:30:00')
  const card = (view as { children: { type: string; badges?: { text: string; tone?: string; hint?: string }[] }[] }).children.find((c) => c.type === 'card')!
  const badge = card.badges!.at(-1)!
  expect(badge).toMatchObject({ tone: 'faint', text: expect.stringMatching(/^Yesterday 10:30:00\sPM$/), hint: expect.stringContaining('November 28, 2026') })
})
