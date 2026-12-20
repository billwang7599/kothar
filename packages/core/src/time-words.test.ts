import { afterEach, beforeEach, expect, test } from 'vitest'
import { agoSentence, agoWords, aheadWords, dayWords, fullWords, momentWords, resetWords, spanWords, timeWords } from './time-words.ts'

// Pinned so the test reads the same anywhere: Toronto, five hours behind UTC in winter.
let zone: string | undefined
beforeEach(() => {
  zone = process.env.TZ
  process.env.TZ = 'America/Toronto'
})
afterEach(() => {
  if (zone === undefined) delete process.env.TZ
  else process.env.TZ = zone
})

// Wednesday, Dec 9 2026, 12:00 PM in Toronto. Built in beforeEach, once TZ is set: built at load it would read the
// machine's own zone (UTC on CI), five hours off the days built in each test.
let now: Date
beforeEach(() => {
  now = new Date(2026, 11, 9, 12, 0)
})
const minutes = (n: number) => new Date(now.getTime() - n * 60_000)
const day = (days: number, hour = 12, minute = 0) => new Date(2026, 11, 9 + days, hour, minute)

test('how long ago, in a list row: counts for a week, then the day, with the year only another year', () => {
  expect(agoWords(minutes(0.5), now)).toBe('just now')
  expect(agoWords(minutes(5), now)).toBe('5m')
  expect(agoWords(minutes(90), now)).toBe('1h')
  expect(agoWords(minutes(3 * 60), now)).toBe('3h')
  expect(agoWords(day(-2), now)).toBe('2d')
  expect(agoWords(day(-6), now)).toBe('6d')
  expect(agoWords(day(-8), now)).toBe('Dec 1')
  expect(agoWords(new Date(2025, 11, 1), now)).toBe('Dec 1, 2025')
  // ISO strings, epoch ms and a future time (clock skew) all work; one that doesn't parse gives nothing.
  expect(agoWords(minutes(5).toISOString(), now.getTime())).toBe('5m')
  expect(agoWords(day(1), now)).toBe('just now')
  expect(agoWords('nope', now)).toBe('')
})

test('the same inside a sentence: counts say ago, days say on', () => {
  expect(agoSentence(minutes(0.5), now)).toBe('just now')
  expect(agoSentence(minutes(3 * 60), now)).toBe('3h ago')
  expect(agoSentence(day(-2), now)).toBe('2d ago')
  expect(agoSentence(day(-30), now)).toBe('on Nov 9')
})

test('a moment by the day: the time today, Yesterday, else the day; with the time when asked', () => {
  expect(momentWords(day(0, 9, 5), { now })).toMatch(/^9:05\sAM$/)
  expect(momentWords(day(0, 9, 5), { now, today: true })).toMatch(/^Today 9:05\sAM$/)
  expect(momentWords(day(-1, 22, 30), { now })).toBe('Yesterday')
  expect(momentWords(day(-1, 22, 30), { now, withTime: true })).toMatch(/^Yesterday 10:30\sPM$/)
  expect(momentWords(day(-1, 22, 30), { now, withTime: true, seconds: true })).toMatch(/^Yesterday 10:30:00\sPM$/)
  expect(momentWords(day(-9), { now })).toBe('Nov 30')
  expect(momentWords(new Date(2025, 10, 20, 9, 5), { now, withTime: true })).toMatch(/^Nov 20, 2025 9:05\sAM$/)
  expect(momentWords('nope', { now })).toBe('')
})

test('something ahead, bare and ending a sentence', () => {
  expect(aheadWords(day(0, 18), now)).toMatch(/^6:00\sPM$/)
  expect(aheadWords(day(1, 9, 30), now)).toMatch(/^tomorrow at 9:30\sAM$/)
  expect(aheadWords(day(3, 18), now)).toMatch(/^Saturday at 6:00\sPM$/)
  expect(aheadWords(day(10, 18), now)).toMatch(/^Dec 19 at 6:00\sPM$/)
  expect(resetWords(day(0, 18), now)).toMatch(/^at 6:00\sPM$/)
  expect(resetWords(day(1, 9, 30), now)).toMatch(/^tomorrow at 9:30\sAM$/)
  expect(resetWords(day(3, 18), now)).toMatch(/^on Saturday at 6:00\sPM$/)
  expect(resetWords(day(40, 18), now)).toMatch(/^on Jan 18, 2027 at 6:00\sPM$/)
})

test('a span, short, in the same units as ago', () => {
  expect(spanWords(20_000)).toBe('under a minute')
  expect(spanWords(20_000, { seconds: true })).toBe('20s')
  expect(spanWords(200, { seconds: true })).toBe('1s')
  expect(spanWords(5 * 60_000)).toBe('5m')
  expect(spanWords(90 * 60_000)).toBe('1h 30m')
  expect(spanWords(150 * 60_000)).toBe('2h')
  expect(spanWords(3 * 86_400_000)).toBe('3d')
  expect(spanWords(-5)).toBe('under a minute')
})

test('days and full forms follow the locale, never a fixed one', () => {
  expect(dayWords(day(-9), now)).toBe(day(-9).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))
  expect(fullWords(day(-1, 22, 30))).toMatch(/Tuesday, December 8, 2026.*10:30:00\sPM\sEST/)
  expect(fullWords('nope')).toBe('')
})

test('timeWords, as extensions get it, defaults now to the clock it was given', () => {
  const time = timeWords(() => now)
  expect(time.ago(minutes(5))).toBe('5m')
  expect(time.agoSentence(minutes(5))).toBe('5m ago')
  expect(time.moment(day(-1))).toBe('Yesterday')
  expect(time.reset(day(1, 9, 30))).toMatch(/^tomorrow at 9:30\sAM$/)
  expect(time.span(60_000)).toBe('1m')
  // A now given wins over the clock.
  expect(time.ago(minutes(5), minutes(4))).toBe('1m')
})

test('days read the same as toLocaleDateString, from a formatter kept between calls, and follow a moved time zone', () => {
  const plain = (d: Date, year: boolean) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(year && { year: 'numeric' }) })
  for (let i = -400; i <= 0; i += 7) expect(dayWords(day(i), now)).toBe(plain(day(i), day(i).getFullYear() !== 2026))
  expect(dayWords('nope', now)).toBe(new Date('nope').toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))
  // 1 AM UTC on Dec 10 is still Dec 9 in Toronto, and Dec 10 in Tokyo.
  const late = Date.UTC(2026, 11, 10, 1)
  expect(dayWords(late, late)).toBe(plain(new Date(late), false))
  process.env.TZ = 'Asia/Tokyo'
  expect(dayWords(late, late)).toBe(plain(new Date(late), false))
  expect(dayWords(late, late)).toMatch(/10/)
})
