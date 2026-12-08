import type { TimeWords } from '@kothar/extension-api'

// A moment as Kothar words one (host.time), for the Inspector: short, with the time on every day ("Today 3:40 PM"
// unless today is false, "Yesterday 3:40 PM", "Nov 20 3:40 PM"), and in full (weekday, date, time and zone) for a hint.
// An ISO string that doesn't parse comes back as is.
export function localTime(time: TimeWords, at: string, options: { seconds?: boolean; today?: boolean } = {}): { short: string; full: string } {
  const short = time.moment(at, { withTime: true, today: options.today ?? true, seconds: options.seconds })
  return short ? { short, full: time.full(at) } : { short: at, full: at }
}
