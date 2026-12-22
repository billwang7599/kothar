// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import { Tooltip } from 'radix-ui'
import { ExtensionViewer, Icicle } from './extension-view.tsx'

// The chart's code loads late (extension-view.tsx): in before these draw it, as the idle fetch has it in the app.
beforeAll(async () => {
  await Icicle.late.start()
})

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const view: ExtensionView = {
  type: 'icicle',
  label: 'Summary tree',
  from: 0,
  to: 8,
  action: 'pick',
  rows: [
    { label: 'Blocks of 8', cells: [{ key: '0+8', from: 0, to: 8, label: '#0–7', text: 'user: all of it' }] },
    {
      label: 'Blocks of 4',
      cells: [
        { key: '0+4', from: 0, to: 4, label: '#0–3', text: 'user: the start', tone: 'success' },
        { key: '4+4', from: 4, to: 12, label: '#4–11', text: 'talk: the end', tone: 'warning', hint: 'Not written yet' },
      ],
    },
    { label: 'Empty', cells: [] },
    { label: 'Messages', cells: [{ key: '6+1', from: 6, to: 7, label: '#6' }] },
  ],
  selected: '0+8',
  marked: ['0+4'],
  legend: [{ tone: 'success', label: 'Sent as a summary' }, { label: 'Kept for zoom' }],
  ends: ['#0', '#7'],
}

function show() {
  const acts: ExtensionAction[] = []
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer view={view} act={(a) => acts.push(a)} />
      </Tooltip.Provider>,
    ),
  )
  return acts
}

const chartCells = () => [...host.querySelectorAll<HTMLButtonElement>('[data-icicle-chart] [data-icicle-cell]')]
const cell = (label: string) => chartCells().find((c) => c.textContent!.startsWith(label))!
const key = (el: Element, k: string) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })))

test('draws each cell as wide as its share of the axis, cut at its end, with its label and text', () => {
  show()
  expect(chartCells().map((c) => c.getAttribute('aria-label'))).toEqual(['#0–7: user: all of it', '#0–3: user: the start', '#4–11: talk: the end', '#6'])
  expect(cell('#0–3').style.width).toBe('calc(50% - 2px)')
  // #4–11 runs past the axis: it's cut at #7.
  expect(cell('#4–11').style.left).toBe('calc(50% + 1px)')
  expect(cell('#4–11').style.width).toBe('calc(50% - 2px)')
  expect(cell('#6').style.width).toBe('calc(12.5% - 2px)')
  expect(cell('#0–7').getAttribute('aria-pressed')).toBe('true')
  expect(cell('#0–3').dataset.marked).toBe('true')
  expect(host.querySelector('[data-icicle-legend]')!.textContent).toBe('Sent as a summaryKept for zoom')
  expect(host.querySelector('[data-icicle-ends]')!.textContent).toBe('#0#7')
})

test('a click sends the action with the cell’s key; only the picked cell takes Tab', () => {
  const acts = show()
  act(() => cell('#4–11').click())
  expect(acts).toEqual([{ name: 'pick', value: '4+4' }])
  expect(chartCells().map((c) => c.tabIndex)).toEqual([0, -1, -1, -1])
})

test('the arrows move along a row and to the cell under the middle in the row above or below, skipping empty rows', () => {
  show()
  act(() => cell('#0–7').focus())
  key(cell('#0–7'), 'ArrowDown')
  // The middle of #0–7 is 4, inside #4–11.
  expect(document.activeElement).toBe(cell('#4–11'))
  key(cell('#4–11'), 'ArrowLeft')
  expect(document.activeElement).toBe(cell('#0–3'))
  key(cell('#0–3'), 'ArrowDown')
  // The empty row is skipped, and #6 is the nearest cell.
  expect(document.activeElement).toBe(cell('#6'))
  key(cell('#6'), 'ArrowUp')
  expect(document.activeElement).toBe(cell('#4–11'))
  key(cell('#4–11'), 'ArrowUp')
  expect(document.activeElement).toBe(cell('#0–7'))
  key(cell('#0–7'), 'ArrowUp')
  expect(document.activeElement).toBe(cell('#0–7'))
})

test('has a list for when it is narrow: each row a heading, its cells with their whole text', () => {
  const acts = show()
  const list = host.querySelector('[data-icicle-list]')!
  expect([...list.querySelectorAll('h4')].map((h) => h.textContent)).toEqual(['Blocks of 8', 'Blocks of 4', 'Messages'])
  const items = [...list.querySelectorAll<HTMLButtonElement>('[data-icicle-item]')]
  expect(items[1]!.textContent).toBe('#0–3user: the start')
  act(() => items[1]!.click())
  expect(acts).toEqual([{ name: 'pick', value: '0+4' }])
  act(() => items[0]!.focus())
  key(items[0]!, 'ArrowDown')
  expect(document.activeElement).toBe(items[1])
})

test('dragging across cells of a row sends the range action with the stretch they cover; a press and release on one cell is a click', () => {
  const acts: ExtensionAction[] = []
  const bar: ExtensionView = {
    type: 'icicle',
    label: 'Messages',
    from: 0,
    to: 64,
    action: 'zoom',
    range: 'zoom',
    rows: [{ label: 'Groups of 16', cells: [0, 16, 32, 48].map((from) => ({ key: `${from}-${from + 16}`, from, to: from + 16, label: `#${from}` })) }],
  }
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer view={bar} act={(a) => acts.push(a)} />
      </Tooltip.Provider>,
    ),
  )
  const pointer = (el: Element, type: string, related?: Element) =>
    act(() => void el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, relatedTarget: related ?? null })))
  const [a, b, c] = chartCells()
  pointer(a!, 'pointerdown')
  // React reads entering a cell from leaving the one before (pointerout, to the next).
  pointer(a!, 'pointerout', b)
  pointer(b!, 'pointerout', c)
  // The cells dragged over are marked while the button is held.
  expect(chartCells().map((cell) => cell.dataset.dragged === 'true')).toEqual([true, true, true, false])
  pointer(c!, 'pointerup')
  expect(acts).toEqual([{ name: 'zoom', value: '0-48' }])
  expect(chartCells().some((cell) => cell.dataset.dragged)).toBe(false)
  // Down and up on one cell: no range, just the click.
  pointer(b!, 'pointerdown')
  pointer(b!, 'pointerup')
  act(() => b!.click())
  expect(acts.at(-1)).toEqual({ name: 'zoom', value: '16-32' })
  expect(acts).toHaveLength(2)
})

test('row labels sit in a column as wide as the widest, never wrapped into a narrow one (ME-02)', () => {
  show()
  const labels = [...host.querySelectorAll<HTMLElement>('[data-icicle-chart] [data-icicle-row-label]')]
  expect(labels.map((l) => l.textContent)).toEqual(['Blocks of 8', 'Blocks of 4', 'Empty', 'Messages'])
  for (const label of labels) {
    expect(label.className).toContain('whitespace-nowrap')
    expect(label.className).not.toMatch(/\bw-\d+\b/)
  }
  // The chart is two columns: labels sized to their content, bars taking the rest.
  expect(host.querySelector('[data-icicle-chart]')!.className).toContain('grid-cols-[max-content_minmax(0,1fr)]')
})
