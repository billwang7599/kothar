// The part of a long chat the transcript keeps loaded: the turns within KEEP_VIEWS screens above and below the view.
// Scrolling loads pages in ahead of the view and lets go of turns more than DROP_VIEWS screens away, each replaced by
// empty space of the height it had, so the scrollbar and the view stay where they were. What's let go of leaves the
// store too (state.ts unloaded), so a chat of any length holds about the same. chat.tsx measures the rows and acts on
// what plan() says; everything here is plain arithmetic, so it's tested without a browser.

/**
 * Screens kept loaded above and below the view. A page from the core takes a round trip and a render of up to a page
 * of rows, so the loaded edge has to stay ahead of the fastest scroll. On kothar-ci (headless Chromium, CPU slowed 4×,
 * flings of ~25,000 px/s) neither 1 nor 3 showed a frame of empty space; 3 leaves room for slower machines and a busy
 * core, for about 2 × 2 more screens of rows.
 */
export const KEEP_VIEWS = 3
/**
 * Screens past which turns are let go of: more than KEEP_VIEWS, so a turn isn't let go of and loaded again at once
 * (and at least a page more, Layout.pagePx). At 5, scrolling back down after a long scroll up loaded and drew every
 * page again, each a pause of 0.1–0.2 s; at 12, a scroll there and back stays loaded, and the view still holds a
 * bounded number of rows however long the chat is.
 */
export const DROP_VIEWS = 12
/** A guess at a log entry's height, before any has been measured. */
export const ENTRY_PX = 60

/** Log entries `from` up to `to`, let go of while `px` tall on screen. */
export type Gone = { from: number; to: number; px: number }

const overlap = (r: Gone, from: number, to: number) => Math.max(0, Math.min(r.to, to) - Math.max(r.from, from))

/** The height of entries `from` up to `to` as measured when they were let go of; parts never measured count 0. */
export const pxIn = (gone: readonly Gone[], from: number, to: number) =>
  gone.reduce((px, r) => px + (r.px * overlap(r, from, to)) / Math.max(1, r.to - r.from), 0)

/** How many of entries `from` up to `to` were never measured. */
export const unmeasured = (gone: readonly Gone[], from: number, to: number) =>
  Math.max(0, to - from - gone.reduce((n, r) => n + overlap(r, from, to), 0))

/**
 * The gone ranges with a new one in, in place of any part of the old ones it covers. Touching ranges stay apart, each
 * with its own height: a part of one is counted at that range's own height an entry (pxIn), and joined, turns 50px an
 * entry let go of above the view were counted at the average with turns 10px an entry around them. The space above
 * then came out shorter than what was let go of, and letting go of turns below the view (which keeps nothing in place,
 * as nothing above it changes) shifted the average again: on a fast flick back the text jumped hundreds of pixels
 * against the flick as a window formed.
 */
export function withGone(gone: readonly Gone[], added: Gone): Gone[] {
  if (added.to <= added.from) return [...gone]
  const kept = gone.flatMap((r) => {
    const parts: Gone[] = []
    const per = r.px / Math.max(1, r.to - r.from)
    if (r.from < added.from) parts.push({ from: r.from, to: Math.min(r.to, added.from), px: per * (Math.min(r.to, added.from) - r.from) })
    if (r.to > added.to) parts.push({ from: Math.max(r.from, added.to), to: r.to, px: per * (r.to - Math.max(r.from, added.to)) })
    return parts
  })
  return [...kept, { ...added, px: Math.max(0, added.px) }].sort((a, b) => a.from - b.from)
}

/**
 * A row as plan() sees it: where it is (its top, bottom and margin box's top, in the list's scrolled content). The
 * rows are in order down the page, and chat.tsx reads each one's place only when asked (a getter): plan() asks for the
 * loaded edges and a few rows found by halving, never every loaded row, so a step costs the same however much is loaded.
 */
export type RowBox = {
  // The log entry it starts, for a row that starts a turn (a message or a report); loaded parts start and end at these.
  turn?: number
  part: 'window' | 'tail'
  top: number
  bottom: number
  boxTop: number
}

export type Layout = {
  // The view: the list's scroll position and height.
  top: number
  view: number
  rows: RowBox[]
  // The empty space above the rows and the one between the window and the latest part, where shown: its top and
  // height.
  above?: { top: number; px: number; from: number }
  gap?: { top: number; px: number }
  // True while the view follows the bottom: nothing older loads then (the latest output is what's read).
  following: boolean
  // Pages asked for and not in yet, by where they start or end, so plan() moves on to something else meanwhile.
  asked?: { before?: number; after?: number }
  // How tall a page from the core turned out, about: what's let go of is more than a page past KEEP_VIEWS screens, so
  // a page just loaded isn't let go of again at once.
  pagePx?: number
  rowGap: number
  // The loaded parts: the window's start and end, and where the latest part starts and the log ends.
  window?: { from: number; to: number }
  tailFrom: number
  end: number
  // Entries the latest part keeps however far the view is from it.
  tailKeep: number
}

export type Move =
  | { kind: 'older'; before: number }
  | { kind: 'newer'; after: number }
  // Let go of entries `from` to `to`, `px` tall, above the view (into the space above) or below it (into the gap).
  | { kind: 'unload'; from: number; to: number; px: number; where: 'above' | 'gap' }
  // The view is all empty space: load the page about where it is instead.
  | { kind: 'jump'; after: number }

/** The index of the first of rows (in order down the page) where past(row) holds, or rows.length: in a few reads. */
function firstWhere(rows: RowBox[], past: (row: RowBox) => boolean) {
  let lo = 0
  let hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (past(rows[mid]!)) hi = mid
    else lo = mid + 1
  }
  return lo
}
/** The first row from index `at` on that starts a turn after `after`. */
function turnFrom(rows: RowBox[], at: number, after: number) {
  for (let i = at; i < rows.length; i++) {
    const r = rows[i]!
    if (r.turn !== undefined && r.turn > after) return r
  }
  return undefined
}

/** What the transcript should do next to keep KEEP_VIEWS screens loaded around the view and let go of the rest. */
export function plan(l: Layout): Move | undefined {
  const keep = KEEP_VIEWS * l.view
  const drop = Math.max(DROP_VIEWS * l.view, keep + (l.pagePx ?? 0) + l.view)
  const bottom = l.top + l.view
  const first = l.rows[0]
  const last = l.rows.at(-1)
  if (!first || !last) return undefined
  const firstFrom = l.window?.from ?? l.tailFrom

  // In empty space with no row in view (a scrollbar dragged far): load where the view is instead of everything between.
  // Not while following the bottom: the view is on its way there (the jump button let go of a window far back).
  const inside = (s: { top: number; px: number } | undefined) =>
    !l.following && s && s.px > l.view && l.top >= s.top && bottom <= s.top + s.px
  if (l.window && inside(l.gap)) {
    const share = (l.top - l.gap!.top) / l.gap!.px
    return { kind: 'jump', after: Math.floor(l.window.to + share * (l.tailFrom - l.window.to)) }
  }
  if (inside(l.above)) {
    const share = (l.top - l.above!.top) / l.above!.px
    return { kind: 'jump', after: Math.floor(l.above!.from + share * (firstFrom - l.above!.from)) }
  }

  // Load ahead of the view first: above, then the window's end.
  if (!l.following && firstFrom > 0 && first.top > l.top - keep && l.asked?.before !== firstFrom) return { kind: 'older', before: firstFrom }
  if (l.window) {
    const windowLast = l.rows.filter((r) => r.part === 'window').at(-1)
    if ((!windowLast || windowLast.bottom < bottom + keep) && l.asked?.after !== l.window.to) return { kind: 'newer', after: l.window.to }
  }

  // Let go of what's far above: up to the last turn more than KEEP_VIEWS screens up, once there's DROP_VIEWS' worth.
  const firstPart = l.window ? 'window' : 'tail'
  if (first.top < l.top - drop) {
    // The last turn in the first part ending above the view's kept screens: back from the first row that doesn't.
    let cut: RowBox | undefined
    for (let i = firstWhere(l.rows, (r) => r.bottom >= l.top - keep) - 1; i >= 0 && !cut; i--) {
      const r = l.rows[i]!
      if (r.part === firstPart && r.turn !== undefined && r.turn > firstFrom) cut = r
    }
    if (cut) {
      const start = l.above ? l.above.top : first.boxTop
      const px = cut.boxTop - l.rowGap - start - (l.above?.px ?? 0)
      return { kind: 'unload', from: firstFrom, to: cut.turn!, px, where: 'above' }
    }
  }

  // Let go of what's far below: the window's end, or the middle of the latest part (it keeps its last page).
  if (l.window) {
    const windowRows = l.rows.filter((r) => r.part === 'window')
    const windowLast = windowRows.at(-1)!
    const cut = turnFrom(windowRows, firstWhere(windowRows, (r) => r.top > bottom + keep), l.window.from)
    if (cut && l.gap && windowLast.bottom > bottom + drop) {
      return { kind: 'unload', from: cut.turn!, to: l.window.to, px: l.gap.top - cut.boxTop, where: 'gap' }
    }
    return undefined
  }
  if (last.bottom > bottom + drop) {
    const cut = turnFrom(l.rows, firstWhere(l.rows, (r) => r.top > bottom + keep), l.tailFrom)
    const kept = l.rows.find((r) => r.turn !== undefined && r.turn >= l.end - l.tailKeep)
    if (cut && kept && kept.turn! > cut.turn!) {
      return { kind: 'unload', from: cut.turn!, to: kept.turn!, px: kept.boxTop - cut.boxTop - l.rowGap, where: 'gap' }
    }
  }
  return undefined
}
