// A moment in the user's own locale and time zone: short, with "Today" (unless today is false), "Yesterday" or the date
// before it, and in full (weekday, date, time and zone) for a hint. An ISO string that doesn't parse comes back as is.
export function localTime(at: string, options: { now?: number; seconds?: boolean; today?: boolean } = {}): { short: string; full: string } {
  const { now = Date.now(), seconds = false, today = true } = options
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return { short: at, full: at }
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', ...(seconds && { second: '2-digit' }) })
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const daysAgo = Math.round((day(new Date(now)) - day(date)) / 86_400_000)
  const when =
    daysAgo === 0
      ? today
        ? 'Today'
        : ''
      : daysAgo === 1
        ? 'Yesterday'
        : date.toLocaleDateString([], { month: 'short', day: 'numeric', ...(date.getFullYear() !== new Date(now).getFullYear() && { year: 'numeric' }) })
  const full = date.toLocaleString([], { dateStyle: 'full', timeStyle: 'long' })
  return { short: when ? `${when} ${time}` : time, full }
}
