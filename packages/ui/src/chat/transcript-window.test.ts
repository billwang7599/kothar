import { describe, expect, test } from 'vitest'
import { DROP_VIEWS, KEEP_VIEWS, plan, pxIn, unmeasured, withGone, type Layout, type RowBox } from './transcript-window.ts'

describe('what was let go of', () => {
  test('counts the part of a range asked about, and nothing never measured', () => {
    const gone = [{ from: 100, to: 200, px: 1000 }]
    expect(pxIn(gone, 0, 150)).toBe(500)
    expect(pxIn(gone, 200, 300)).toBe(0)
    expect(unmeasured(gone, 50, 250)).toBe(100)
  })

  test('a range let go of again replaces what was kept for it, and touching ranges join', () => {
    let gone = withGone([], { from: 100, to: 200, px: 1000 })
    gone = withGone(gone, { from: 150, to: 250, px: 300 })
    expect(gone).toEqual([{ from: 100, to: 250, px: 800 }])
    expect(withGone(gone, { from: 300, to: 400, px: 10 })).toHaveLength(2)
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
