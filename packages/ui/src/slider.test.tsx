// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import { Tooltip } from 'radix-ui'
import { ExtensionViewer } from './extension-view.tsx'
import { nearestStop, stopsOf, thumbAt, warningFor } from './slider.tsx'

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

const STEPS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 15, 20, 25, 30, 40, 50, 60, 70, 80, 90, 100]
const node = (value: number): Extract<ExtensionView, { type: 'slider' }> => ({
  type: 'slider',
  label: 'Messages in full',
  hint: 'Fewer: a more forgetful agent. More: every message costs more.',
  value,
  min: 2,
  max: 100,
  steps: STEPS,
  action: 'full-set',
  under: [{ type: 'text', small: true, tone: 'muted', text: 'Default' }],
  warn: [
    { upTo: 2, text: 'Too few: the agent may lose track of what was just said.' },
    { from: 15, text: 'Every message here sends about 30% more memory than with 4.' },
  ],
})
const sent: ExtensionAction[] = []
const show = (view: ExtensionView) => {
  sent.length = 0
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer view={view} act={(action) => sent.push(action)} />
      </Tooltip.Provider>,
    ),
  )
}
const thumb = () => host.querySelector<HTMLElement>('[role="slider"]')!
const key = (k: string) => act(() => thumb().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })))
const warning = () => host.querySelector('[data-slider-warning]')?.textContent

test('stops: the steps inside the range, or every whole number; the nearest stop of a value', () => {
  expect(stopsOf(2, 10, [1, 2, 4, 8, 16])).toEqual([2, 4, 8])
  expect(stopsOf(2, 5)).toEqual([2, 3, 4, 5])
  expect(nearestStop(STEPS, 12)).toBe(STEPS.indexOf(10))
  expect(nearestStop(STEPS, 13)).toBe(STEPS.indexOf(15))
  expect(warningFor([{ upTo: 2, text: 'low' }, { from: 15, text: 'high' }], 4)).toBeUndefined()
})

test('a slider row: its name and ⓘ, what is under it, and the number, with an accessible slider', () => {
  show(node(4))
  expect(host.textContent).toContain('Messages in full')
  expect(host.textContent).toContain('Default')
  expect(host.querySelector('[aria-label="More about this"]')).not.toBeNull()
  expect(thumb().getAttribute('aria-label')).toBe('Messages in full')
  expect(thumb().getAttribute('aria-valuenow')).toBe('4')
  expect(thumb().getAttribute('aria-valuemin')).toBe('2')
  expect(thumb().getAttribute('aria-valuemax')).toBe('100')
  expect(thumb().tabIndex).toBe(0)
  expect(host.querySelector('[data-slider] span')?.textContent).toBe('4')
  expect(warning()).toBeUndefined()
})

test('keys move by stop and send the number: arrows one, Page Up/Down a fifth, Home and End the ends', () => {
  show(node(4))
  key('ArrowRight')
  expect(sent.at(-1)).toEqual({ name: 'full-set', value: 5 })
  show(node(10))
  key('ArrowUp')
  expect(sent.at(-1)).toEqual({ name: 'full-set', value: 15 })
  show(node(15))
  key('ArrowLeft')
  expect(sent.at(-1)).toEqual({ name: 'full-set', value: 10 })
  show(node(4))
  key('PageUp')
  expect(sent.at(-1)).toEqual({ name: 'full-set', value: 8 })
  key('End')
  expect(sent.at(-1)).toEqual({ name: 'full-set', value: 100 })
  show(node(40))
  key('Home')
  expect(sent.at(-1)).toEqual({ name: 'full-set', value: 2 })
  // At an end, a key past it sends nothing.
  show(node(2))
  key('ArrowDown')
  expect(sent).toEqual([])
})

test('the warning follows the value it shows, at both ends, before the saved value catches up', () => {
  show(node(4))
  key('Home')
  // Shown at once, though the extension hasn't drawn the new value yet.
  expect(thumb().getAttribute('aria-valuenow')).toBe('2')
  expect(warning()).toBe('Too few: the agent may lose track of what was just said.')
  show(node(2))
  key('End')
  expect(warning()).toBe('Every message here sends about 30% more memory than with 4.')
  show(node(4))
  expect(warning()).toBeUndefined()
})

test('a disabled slider takes no keys and no tab stop', () => {
  show({ ...node(4), disabled: true })
  expect(thumb().tabIndex).toBe(-1)
  key('ArrowRight')
  expect(sent).toEqual([])
})

test('at either end the thumb stays on the track, inset by its radius, so it never runs into the number', () => {
  show(node(100))
  // The old thumb sat at left: 100%, half of it past the track's end and against "100".
  const at = (percent: number) => {
    // The same value as the browser keeps it, which may simplify the calc().
    const probe = document.createElement('div')
    probe.style.left = thumbAt(percent)
    return probe.style.left
  }
  expect(thumb().style.left).toBe(at(100))
  expect(thumb().style.left).not.toBe('100%')
  expect(host.querySelector<HTMLElement>('[data-slider] .bg-accent')!.style.width).toBe(thumb().style.left)
  const number = host.querySelector<HTMLElement>('[data-slider] > span')!
  expect(number.textContent).toBe('100')
  expect(number.style.width).toBe('3ch')
  expect(number.className).toMatch(/tabular-nums/)
  act(() => root.unmount())
  root = createRoot(host)
  show(node(2))
  expect(thumb().style.left).toBe(at(0))
  expect(thumb().style.left).not.toBe('0%')
})
