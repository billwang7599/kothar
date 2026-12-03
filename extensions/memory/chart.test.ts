import type { MemoryMessage } from '@kothar/extension-api'
import { describe, expect, it } from 'vitest'
import { frameFor, latestFrame, LATEST_SPAN, MAX_CELLS, outerFrame, partsOf, sessionRow, treeChart } from './chart.ts'
import { keyOf, ZOOMABLE } from './map.ts'
import { openSummaries, viewItems, type Summary } from './tree.ts'

// Fixtures only: summaries are written by hand, never by a model.
const at = (id: number) => new Date(Date.UTC(2026, 10, 6) + id * 60_000).toISOString()
const chat = (count: number, chars = 2_000): MemoryMessage[] =>
  Array.from({ length: count }, (_, id) => ({ id, kind: id % 2 ? 'talk' : 'user', at: at(id), text: `message ${id} `.padEnd(chars, '.') }))
const tree = (messages: MemoryMessage[], skip: (id: number, n: number) => boolean = () => false) => {
  const records: Summary[] = []
  for (let n = 1; n <= messages.length; n *= 2) {
    for (let id = 0; id + n <= messages.length; id += n) {
      if (!skip(id, n)) records.push({ id, n, text: `user: summary of ${id}+${n}`, at: messages[id + n - 1]!.at })
    }
  }
  let text = records.map((record) => JSON.stringify(record) + '\n').join('')
  return openSummaries({ read: () => text, append: (more) => void (text += more), write: (all) => void (text = all) })
}

describe('treeChart', () => {
  it('draws the whole of a 600-message chat as readable rows, largest blocks first, the next session last', () => {
    const messages = chat(600)
    const chart = treeChart(messages, tree(messages), undefined)
    expect(chart).toMatchObject({ from: 0, to: 600 })
    const levels = chart.rows.slice(0, -1)
    expect(levels.map((row) => row.label)).toEqual(['Blocks of 512', 'Blocks of 256', 'Blocks of 128', 'Blocks of 64', 'Blocks of 32'])
    for (const row of levels) expect(row.cells.length).toBeLessThanOrEqual(MAX_CELLS)
    expect(levels[0]!.cells[0]).toMatchObject({ key: '0+512', label: '#0–511', text: 'user: summary of 0+512' })
    // The bottom row is the view, oldest first, ending with the run sent in full.
    const session = chart.rows.at(-1)!
    expect(session.label).toBe('Next session')
    expect(session.cells.at(-1)).toMatchObject({ tone: 'accent', to: 600 })
    expect(session.cells.at(-1)!.key).toMatch(/^full:\d+-600$/)
    const lines = viewItems(messages, tree(messages), { zoom: ZOOMABLE }).filter((item) => !item.full)
    for (const line of lines) expect(session.cells.some((cell) => cell.key === keyOf(line.id, line.n) && cell.tone === 'success')).toBe(true)
  })

  it('colours a view line sent, a block above the lines kept, and one with no summary unwritten or pending', () => {
    const messages = chat(600)
    const chart = treeChart(messages, tree(messages, (id, n) => id >= 64 && id + n <= 96), undefined)
    const cell = (key: string) => chart.rows.flatMap((row) => row.cells).find((c) => c.key === key)!
    expect(cell('0+512').tone).toBeUndefined()
    expect(cell('0+512').state).toBe('kept')
    expect(cell('64+32').state).toBe('unwritten')
    expect(cell('64+32').text).toBe('Not summarized yet')
  })

  it('frames a block with its parents above it, down to rows with a few cells each', () => {
    const messages = chat(600)
    const chart = treeChart(messages, tree(messages), { id: 128, n: 64 })
    expect(chart).toMatchObject({ from: 128, to: 192 })
    expect(chart.rows.slice(0, 3).map((row) => row.cells.map((c) => c.key))).toEqual([['0+256'], ['128+128'], ['128+64']])
    expect(chart.rows.at(-2)!.label).toBe('Blocks of 4')
  })

  it('stays quick on a 10,000-message chat', () => {
    const messages = chat(10_000, 300)
    const summaries = tree(messages)
    const started = performance.now()
    const chart = treeChart(messages, summaries, undefined)
    expect(chart.rows.length).toBeLessThan(10)
    expect(performance.now() - started).toBeLessThan(2_000)
  })

  it('marks the picked block’s parts', () => {
    const messages = chat(600)
    const chart = treeChart(messages, tree(messages), undefined)
    const parts = partsOf(chart, '0+256')
    expect(parts).toContain('0+128')
    expect(parts).toContain('128+128')
    expect(parts).not.toContain('256+256')
    expect(parts).not.toContain('0+512')
  })
})

describe('frames', () => {
  it('frames the latest messages, and steps out to the whole chat', () => {
    const latest = latestFrame(600)!
    expect(latest.id).toBeLessThanOrEqual(600 - LATEST_SPAN)
    expect(latest.id + latest.n).toBeGreaterThanOrEqual(600)
    expect(latestFrame(20)).toBeUndefined()
    expect(outerFrame(600, { id: 512, n: 128 })).toEqual({ id: 512, n: 256 })
    expect(outerFrame(600, { id: 0, n: 512 })).toBeUndefined()
  })

  it('moves the chart to show a picked block it doesn’t', () => {
    const messages = chat(600)
    const summaries = tree(messages)
    expect(frameFor(messages, summaries, undefined, '0+64')).toBeUndefined()
    const frame = frameFor(messages, summaries, undefined, '40+1')!
    expect(treeChart(messages, summaries, frame).rows.some((row) => row.cells.some((c) => c.key === '40+1'))).toBe(true)
  })

  it('groups the messages sent in full into one run', () => {
    const messages = chat(600)
    const runs = sessionRow(messages, viewItems(messages, tree(messages), { zoom: ZOOMABLE }))
    expect(runs.filter((run) => run.key.startsWith('full:'))).toHaveLength(1)
  })
})
