// One way to word a time, everywhere in Kothar: the UI imports these from shared.ts, and extensions get the same
// functions as host.time (TimeWords in @kothar/extension-api). Words are English, as the rest of the UI is; clock times,
// weekdays and dates follow the user's own locale and time zone (the system's), never a fixed one.
//
// The forms, for one kind of fact each:
//   ago          how long ago, in a list row:          just now · 5m · 3h · 2d · Dec 3 · Dec 3, 2025
//   agoSentence  the same inside a sentence:           just now · 5m ago · 3h ago · 2d ago · on Dec 3
//   moment       when something happened, by the day:  3:40 PM · Yesterday · Dec 3 (withTime: Yesterday 3:40 PM)
//   ahead        when something ahead happens:         6:00 PM · tomorrow at 9:30 AM · Monday at 6:00 PM · Dec 14 at …
//   reset        the same, ending a sentence:          at 6:00 PM · tomorrow at 9:30 AM · on Monday at 6:00 PM
//   span         how long, short:                      40s · 5m · 1h 30m · 2h · 3d (no seconds: under a minute)
//   full         everything, for a hint:               Saturday, November 28, 2026 at 10:30:00 PM EST
import type { TimeWords, TimeWordsWhen } from '@kothar/extension-api'

export type { TimeWords, TimeWordsWhen } from '@kothar/extension-api'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const dateOf = (at: TimeWordsWhen) => (at instanceof Date ? at : new Date(at))
const msOf = (now: TimeWordsWhen | undefined) => (now === undefined ? Date.now() : dateOf(now).getTime())
const valid = (d: Date) => !Number.isNaN(d.getTime())
const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
// Whole calendar days from now's day to at's: 0 today, 1 tomorrow, -1 yesterday.
const daysFrom = (at: Date, now: number) => Math.round((midnight(at) - midnight(new Date(now))) / DAY)

/** A clock time in the user's locale: "3:40 PM" (or "15:40"). */
export const clockWords = (at: TimeWordsWhen, seconds = false) =>
  dateOf(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', ...(seconds && { second: '2-digit' }) })

// toLocaleDateString with options builds a new Intl.DateTimeFormat on every call, which is most of a list's cost when
// every row has a day (⌘O: ~15 ms per open). So each form's formatter is built once, and again only when the time zone
// moves (keyed by the current UTC offset, which is cheap to read), so a changed zone still shows.
const dayFormats = new Map<string, Intl.DateTimeFormat>()
const dayFormat = (withYear: boolean) => {
  const key = `${new Date().getTimezoneOffset()}|${withYear}`
  let format = dayFormats.get(key)
  if (!format) {
    if (dayFormats.size > 8) dayFormats.clear()
    format = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', ...(withYear && { year: 'numeric' }) })
    dayFormats.set(key, format)
  }
  return format
}

/** A day in the user's locale: "Dec 3", with the year only when it isn't now's: "Dec 3, 2025". */
export function dayWords(at: TimeWordsWhen, now?: TimeWordsWhen): string {
  const date = dateOf(at)
  const thisYear = date.getFullYear() === new Date(msOf(now)).getFullYear()
  // A time that doesn't parse reads as toLocaleDateString has it ("Invalid Date"); a formatter would throw.
  if (!valid(date)) return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  return dayFormat(!thisYear).format(date)
}

/** How long, short: "40s", "5m", "1h 30m", "2h", "3d". seconds false: anything under a minute is "under a minute". */
export function spanWords(ms: number, options: { seconds?: boolean } = {}): string {
  const span = Math.max(0, ms)
  if (span < MINUTE) return options.seconds ? `${Math.max(1, Math.round(span / 1000))}s` : 'under a minute'
  if (span < HOUR) return `${Math.floor(span / MINUTE)}m`
  if (span < DAY) {
    const hours = Math.floor(span / HOUR)
    const minutes = Math.floor((span % HOUR) / MINUTE)
    return minutes && hours < 2 ? `${hours}h ${minutes}m` : `${hours}h`
  }
  return `${Math.floor(span / DAY)}d`
}

/** How long ago, for a list row: "just now", "5m", "3h", "2d", then the day ("Dec 3"). '' for a time that doesn't parse. */
export function agoWords(at: TimeWordsWhen, now?: TimeWordsWhen): string {
  const date = dateOf(at)
  if (!valid(date)) return ''
  const past = Math.max(0, msOf(now) - date.getTime())
  if (past < MINUTE) return 'just now'
  if (past < 7 * DAY) return spanWords(past).replace(/^(\d+h) \d+m$/, '$1')
  return dayWords(date, now)
}

/** The same inside a sentence ("Edited 3h ago"): "just now", "5m ago", "3h ago", "2d ago", "on Dec 3". */
export function agoSentence(at: TimeWordsWhen, now?: TimeWordsWhen): string {
  const short = agoWords(at, now)
  if (!short || short === 'just now') return short
  return /^\d/.test(short) ? `${short} ago` : `on ${short}`
}

/**
 * When something happened, short: the time today ("3:40 PM"), "Yesterday", else the day ("Dec 3"). withTime: the time
 * on every day ("Yesterday 3:40 PM", "Dec 3 3:40 PM"); today: "Today 3:40 PM" rather than the time alone; seconds: the
 * time to the second. '' for a time that doesn't parse.
 */
export function momentWords(
  at: TimeWordsWhen,
  options: { now?: TimeWordsWhen; withTime?: boolean; today?: boolean; seconds?: boolean } = {},
): string {
  const date = dateOf(at)
  if (!valid(date)) return ''
  const days = daysFrom(date, msOf(options.now))
  const time = clockWords(date, options.seconds)
  if (days === 0) return options.today ? `Today ${time}` : time
  const day = days === -1 ? 'Yesterday' : days === 1 ? 'Tomorrow' : dayWords(date, options.now)
  return options.withTime ? `${day} ${time}` : day
}

/** When something ahead happens: "6:00 PM", "tomorrow at 9:30 AM", "Monday at 6:00 PM", "Dec 14 at 6:00 PM". */
export function aheadWords(at: TimeWordsWhen, now?: TimeWordsWhen): string {
  const date = dateOf(at)
  if (!valid(date)) return ''
  const days = daysFrom(date, msOf(now))
  const time = clockWords(date)
  if (days <= 0) return time
  if (days === 1) return `tomorrow at ${time}`
  if (days < 7) return `${date.toLocaleDateString(undefined, { weekday: 'long' })} at ${time}`
  return `${dayWords(date, now)} at ${time}`
}

/** The same, ending a sentence ("It resets …"): "at 6:00 PM", "tomorrow at 9:30 AM", "on Monday at 6:00 PM". */
export function resetWords(at: TimeWordsWhen, now?: TimeWordsWhen): string {
  const ahead = aheadWords(at, now)
  if (!ahead) return ''
  return /^\d/.test(ahead) ? `at ${ahead}` : ahead.startsWith('tomorrow') ? ahead : `on ${ahead}`
}

/** Everything about a moment, for a hint: weekday, date, time to the second and time zone. */
export function fullWords(at: TimeWordsWhen): string {
  const date = dateOf(at)
  return valid(date) ? date.toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'long' }) : ''
}

/** All of the above as one object: what extensions get as host.time, with now on the core's clock by default. */
export function timeWords(clock: () => Date = () => new Date()): TimeWords {
  return {
    ago: (at, now = clock()) => agoWords(at, now),
    agoSentence: (at, now = clock()) => agoSentence(at, now),
    moment: (at, options = {}) => momentWords(at, { ...options, now: options.now ?? clock() }),
    ahead: (at, now = clock()) => aheadWords(at, now),
    reset: (at, now = clock()) => resetWords(at, now),
    span: (ms, options) => spanWords(ms, options),
    full: (at) => fullWords(at),
  }
}
