import { describe, expect, test } from 'vitest'
import { DROP_VIEWS, KEEP_VIEWS, plan, pxIn, unmeasured, withGone, type Layout, type RowBox } from './transcript-window.ts'

describe('what was let go of', () => {
  test('counts the part of a range asked about, and nothing never measured', () => {
    const gone = [{ from: 100, to: 200, px: 1000 }]
    expect(pxIn(gone, 0, 150)).toBe(500)
    expect(pxIn(gone, 200, 300)).toBe(0)
    expect(unmeasured(gone, 50, 250)).toBe(100)
  })

  test('a range let go of again replaces what was kept for it, and touching ranges keep their own heights', () => {
    let gone = withGone([], { from: 100, to: 200, px: 1000 })
    gone = withGone(gone, { from: 150, to: 250, px: 300 })
    expect(gone).toEqual([
      { from: 100, to: 150, px: 500 },
      { from: 150, to: 250, px: 300 },
    ])
    expect(pxIn(gone, 100, 250)).toBe(800)
    expect(withGone(gone, { from: 300, to: 400, px: 10 })).toHaveLength(3)
  })

  // The space above the view is pxIn(gone, 0, firstFrom). Letting go of turns above the view must grow it by exactly
  // what they measured (the view is kept on its row, but the scrollbar shouldn't lie), and letting go of turns below
  // the view must not change it at all: nothing keeps the view in place for that, so any change moves the text.
  test('the space above grows by what was let go of above, however tall the turns around it were', () => {
    // A long scroll back over turns of 10px an entry, then turns of 50px an entry let go of above the view.
    let gone = withGone([], { from: 0, to: 200, px: 2000 })
    gone = withGone(gone, { from: 50, to: 100, px: 2500 })
    expect(pxIn(gone, 0, 100)).toBe(500 + 2500)
  })

  test('letting go of turns below the view leaves the space above as it was', () => {
    let gone = withGone([], { from: 0, to: 200, px: 2000 })
    gone = withGone(gone, { from: 50, to: 100, px: 2500 })
    const above = pxIn(gone, 0, 100)
    gone = withGone(gone, { from: 150, to: 160, px: 300 })
    expect(pxIn(gone, 0, 100)).toBe(above)
  })

  test('a page swap on a fast flick back (measured on a long chat) keeps the space above to what was let go of', () => {
    // As recorded in the Mac copy of a 30,000-entry chat: one range left from letting go of the tail's front at the
    // bottom; a page in front comes back, the front of it is let go of again at once (14,320px measured), then the
    // middle of the latest part below the view (6,081px), which made the window. The space above shrank 530px on that
    // last step, with nothing keeping the view in place, and the text jumped 530px against the flick.
    let gone = [{ from: 30548, to: 30830, px: 37079 }]
    const before = pxIn(gone, 0, 30597)
    gone = withGone(gone, { from: 30597, to: 30652, px: 14320 })
    expect(pxIn(gone, 0, 30652)).toBeCloseTo(before + 14320, 6)
    const above = pxIn(gone, 0, 30652)
    gone = withGone(gone, { from: 30782, to: 30830, px: 6081 })
    expect(pxIn(gone, 0, 30652)).toBeCloseTo(above, 6)
  })
})

const VIEW = 500
// Rows of 100px, one turn every two rows, from y=0; entries 10 a turn.
const rowsOf = (count: number, part: RowBox['part'] = 'tail', y = 0, firstEntry = 0): RowBox[] =>
  Array.from({ length: count }, (_, i) => ({
    ...(i % 2 === 0 && { turn: firstEntry + (i / 2) * 10 }),
    part,
    top: y + i * 100,
    bottom: y + i * 100 + 100,
    boxTop: y + i * 100,
  }))
const base = (rows: RowBox[], top: number, extra: Partial<Layout> = {}): Layout => ({
  top,
  view: VIEW,
  rows,
  rowGap: 0,
  following: false,
  tailFrom: 0,
  end: rows.length * 5,
  tailKeep: 100,
  ...extra,
})

describe('the plan', () => {
  test('loads older pages within KEEP_VIEWS screens of the top, but not while following the bottom', () => {
    const rows = rowsOf(40)
    expect(plan(base(rows, KEEP_VIEWS * VIEW - 1, { tailFrom: 50 }))).toEqual({ kind: 'older', before: 50 })
    expect(plan(base(rows, KEEP_VIEWS * VIEW - 1, { tailFrom: 50, following: true }))?.kind).not.toBe('older')
    expect(plan(base(rows, KEEP_VIEWS * VIEW + 1, { tailFrom: 50 }))).toBeUndefined()
  })

  test('lets go of what is more than DROP_VIEWS screens above, up to a turn KEEP_VIEWS screens up', () => {
    const rows = rowsOf(200)
    const top = DROP_VIEWS * VIEW + 1000
    const move = plan(base(rows, top))
    expect(move).toMatchObject({ kind: 'unload', from: 0, where: 'above' })
    const cutRow = rows.find((r) => r.turn === (move as { to: number }).to)!
    expect(cutRow.bottom).toBeLessThan(top - KEEP_VIEWS * VIEW)
    expect((move as { px: number }).px).toBe(cutRow.boxTop)
  })

  test('with no window, lets go of the middle of the latest part far below, keeping its last page', () => {
    const rows = rowsOf(200)
    const move = plan(base(rows, 0))
    expect(move).toMatchObject({ kind: 'unload', where: 'gap', to: 1000 - 100 })
  })

  test('a view inside the empty space between the window and the latest part loads the page about it', () => {
    const windowRows = rowsOf(10, 'window', 0, 0)
    const tailRows = rowsOf(10, 'tail', 11_000, 900)
    const move = plan(
      base([...windowRows, ...tailRows], 6000, { window: { from: 0, to: 50 }, gap: { top: 1000, px: 10_000 }, tailFrom: 900, end: 950 }),
    )
    expect(move).toEqual({ kind: 'jump', after: 50 + Math.floor(0.5 * 850) })
  })
})

/** Rows that count how often their place is read, as chat.tsx's read the page only when asked. */
function counted(rows: RowBox[]) {
  const reads = { n: 0 }
  const lazy = rows.map((r): RowBox => ({
    ...(r.turn !== undefined && { turn: r.turn }),
    part: r.part,
    get top() {
      reads.n++
      return r.top
    },
    get bottom() {
      reads.n++
      return r.bottom
    },
    get boxTop() {
      reads.n++
      return r.boxTop
    },
  }))
  return { lazy, reads }
}
/** Rows of uneven heights (40-400px), a turn at some, as a long chat's are. */
function uneven(count: number, part: RowBox['part'], y: number, firstEntry: number, seed: number): RowBox[] {
  let at = y
  let entry = firstEntry
  let s = seed
  const next = () => (s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31
  return Array.from({ length: count }, () => {
    const height = 40 + Math.round(next() * 360)
    const turn = next() < 0.4 ? (entry += 1 + Math.floor(next() * 6)) : undefined
    const row: RowBox = { ...(turn !== undefined && { turn }), part, top: at, bottom: at + height, boxTop: at - 8 }
    at += height + 10
    return row
  })
}

describe('the plan on a long loaded chat', () => {
  test('reads the places of a few rows each step, not every loaded row', () => {
    const rows = uneven(3000, 'tail', 0, 0, 7)
    const end = rows.at(-1)!.bottom
    for (const top of [0, end / 3, end / 2, end - VIEW]) {
      const { lazy, reads } = counted(rows)
      const move = plan(base(lazy, top, { end: 20_000, tailKeep: 40 }))
      expect(move).toEqual(plan(base(rows, top, { end: 20_000, tailKeep: 40 })))
      expect(reads.n).toBeLessThan(60)
    }
    const windowRows = uneven(1500, 'window', 0, 0, 3)
    const tailRows = uneven(200, 'tail', windowRows.at(-1)!.bottom + 5000, 9000, 5)
    const both = [...windowRows, ...tailRows]
    const layout = (r: RowBox[], top: number) =>
      base(r, top, { window: { from: 0, to: windowRows.at(-1)!.turn ?? 8000 }, gap: { top: windowRows.at(-1)!.bottom + 10, px: 4990 }, tailFrom: 9000, end: 9800 })
    for (const top of [windowRows[700]!.top, windowRows[100]!.top]) {
      const { lazy, reads } = counted(both)
      expect(plan(layout(lazy, top))).toEqual(plan(layout(both, top)))
      expect(reads.n).toBeLessThan(60)
    }
  })

  test('finds the same rows to let go of as going through every row would', () => {
    for (let seed = 1; seed < 40; seed++) {
      const rows = uneven(400, 'tail', 0, 0, seed)
      const end = rows.at(-1)!.bottom
      for (const top of [end * 0.3, end * 0.6, end * 0.9]) {
        const keep = KEEP_VIEWS * VIEW
        const drop = Math.max(DROP_VIEWS * VIEW, keep + VIEW)
        const move = plan(base(rows, top, { end: 10_000, tailKeep: 40 }))
        // Every row looked at, as plan() did before it halved.
        const above = rows.filter((r) => r.turn !== undefined && r.turn > 0 && r.bottom < top - keep).at(-1)
        const below = rows.find((r) => r.turn !== undefined && r.turn > 0 && r.top > top + VIEW + keep)
        if (rows[0]!.top < top - drop && above) expect(move).toMatchObject({ kind: 'unload', where: 'above', to: above.turn })
        else if (move?.kind === 'unload') expect(move).toMatchObject({ where: 'gap', from: below!.turn })
      }
    }
  })
})
