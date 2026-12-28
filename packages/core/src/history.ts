import type { ChatEntry } from './shared.ts'

// A page of a chat's history, as the UI gets it: about this many entries, or fewer once their JSON passes the char
// budget (a few large tool outputs can be most of a log).
export const PAGE_ENTRIES = 100
export const PAGE_CHARS = 200_000

// A message the turn ran again with (again) shows nothing: the turn started at the one it copies.
const startsTurn = (entry: ChatEntry) => (entry.type === 'user.message' || (entry.type === 'worker.report' && entry.quiet !== true)) && !entry.again

// Where the page that ends just before `before` starts: back a page's worth, then on back to the start of that turn
// so a turn isn't cut in two, unless its start is more than another page's worth back. `to`: start no later than this
// entry (and its turn), however far back it is. Messages a queue logged together at a turn's start stay on one page.
export function pageStart(entries: readonly ChatEntry[], before: number, to?: number): number {
  const end = Math.max(0, Math.min(before, entries.length))
  let start = end
  let chars = 0
  const back = () => {
    start--
    chars += JSON.stringify(entries[start]).length
  }
  while (start > 0 && start > end - PAGE_ENTRIES && chars < PAGE_CHARS) back()
  if (to !== undefined && to >= 0) while (start > to) back()
  const limit = { entries: start - PAGE_ENTRIES, chars: chars + PAGE_CHARS }
  let snapped = start
  let snapChars = chars
  while (snapped > 0 && !startsTurn(entries[snapped]!) && snapped > limit.entries && snapChars < limit.chars) {
    snapped--
    snapChars += JSON.stringify(entries[snapped]).length
  }
  if (snapped > 0 && !startsTurn(entries[snapped]!)) return start
  while (snapped > 0 && startsTurn(entries[snapped - 1]!) && entries[snapped - 1]!.at === entries[snapped]!.at) snapped--
  return snapped
}

// The page of entries that ends just before `before` (the whole log's end by default), and where it starts.
export function pageOf(entries: readonly ChatEntry[], before = entries.length, to?: number) {
  const end = Math.max(0, Math.min(before, entries.length))
  const from = pageStart(entries, end, to)
  return { from, entries: entries.slice(from, end) }
}

// The page that starts at entry `after` (moved back to the start of its turn, unless that's more than a page back),
// for a view that scrolled down past what it holds: about a page's worth of entries, then on to just before the next
// turn's start, unless that's more than another page's worth on. A page ends with the log.
export function pageAfter(entries: readonly ChatEntry[], after: number) {
  const total = entries.length
  let start = Math.max(0, Math.min(after, total))
  let back = start
  while (back > 0 && back < total && !startsTurn(entries[back]!) && back > start - PAGE_ENTRIES) back--
  if (back === 0 || (back < total && startsTurn(entries[back]!))) start = back
  // Messages a queue logged together at a turn's start stay on one page.
  const together = (i: number) => i > 0 && i < total && startsTurn(entries[i]!) && startsTurn(entries[i - 1]!) && entries[i - 1]!.at === entries[i]!.at
  while (together(start)) start--
  let end = start
  let chars = 0
  while (end < total && end < start + PAGE_ENTRIES && chars < PAGE_CHARS) chars += JSON.stringify(entries[end++]).length
  const limit = { entries: end + PAGE_ENTRIES, chars: chars + PAGE_CHARS }
  let snapped = end
  while (snapped < total && !startsTurn(entries[snapped]!) && snapped < limit.entries && chars < limit.chars)
    chars += JSON.stringify(entries[snapped++]).length
  if (snapped === total || startsTurn(entries[snapped]!)) {
    while (snapped > end && together(snapped)) snapped--
    if (!together(snapped)) end = snapped
  }
  return { from: start, entries: entries.slice(start, end) }
}
