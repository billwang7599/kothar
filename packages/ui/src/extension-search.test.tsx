// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import { Tooltip } from 'radix-ui'
import { ExtensionViewer } from './extension-view.tsx'
import { chipOf, SEARCH_VIEW_MS, splitSearch, suggestionsAt } from './extension-search.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
beforeEach(() => {
  vi.useFakeTimers()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

const suggest = [
  {
    prefix: '#',
    options: [
      { value: 'ops', count: 3 },
      { value: 'writing', count: 2 },
      { value: 'oncall', count: 1 },
    ],
  },
  {
    prefix: 'in:',
    options: [
      { value: 'all', label: 'All spaces', count: 4 },
      { value: 'my-site', label: 'My site', count: 2 },
    ],
  },
]

test('reads whole filters out of a search as chips, and finds the options for the word being typed', () => {
  expect(chipOf('#OPS', suggest)?.option.value).toBe('ops')
  expect(chipOf('#op', suggest)).toBeUndefined()
  expect(chipOf('in:my-site', suggest)?.option.label).toBe('My site')
  expect(splitSearch('refund #ops in:my-site #nope #ops', suggest)).toEqual({ chips: ['#ops', 'in:my-site'], text: 'refund #nope #ops' })
  expect(splitSearch('plain words')).toEqual({ chips: [], text: 'plain words' })
  // Options starting with what's typed come first, then those holding it.
  expect(suggestionsAt('#o', 2, suggest)?.options.map((o) => o.value)).toEqual(['ops', 'oncall'])
  expect(suggestionsAt('#t', 2, suggest)?.options.map((o) => o.value)).toEqual(['writing'])
  // The prefix alone offers every option; a space's name finds it as well as its value.
  expect(suggestionsAt('refund in:', 10, suggest)).toMatchObject({ word: 'in:', prefix: 'in:', at: 7 })
  expect(suggestionsAt('in:site', 7, suggest)?.options.map((o) => o.value)).toEqual(['my-site'])
  // Nothing for a plain word, a word that matches no option, or after a space.
  expect(suggestionsAt('refund', 6, suggest)).toBeUndefined()
  expect(suggestionsAt('#zzz', 4, suggest)).toBeUndefined()
  expect(suggestionsAt('#ops ', 5, suggest)).toBeUndefined()
})

const view = (value = '', key = 'k'): ExtensionView => ({ type: 'search', key, value, placeholder: 'Search, #tag, in:space', action: 'search', submit: 'go', suggest })

function draw(node: ExtensionView, sent: ExtensionAction[]) {
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer view={node} act={(a) => sent.push(a)} />
      </Tooltip.Provider>,
    ),
  )
  return host.querySelector('input[type="search"]') as HTMLInputElement
}
const type = (input: HTMLInputElement, text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const key = (input: HTMLInputElement, k: string) => act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })))
const options = () => [...host.querySelectorAll('[data-suggest] [role="option"]')].map((o) => `${o.textContent}${o.getAttribute('aria-selected') === 'true' ? ' *' : ''}`)
const chips = () => [...host.querySelectorAll('[data-chip]')].map((c) => c.textContent)

test('typing # opens the tags with counts; the arrows move, Enter puts one in as a chip and searches at once', () => {
  const sent: ExtensionAction[] = []
  const input = draw(view(), sent)
  type(input, 'refund #')
  expect(input.getAttribute('aria-expanded')).toBe('true')
  expect(options()).toEqual(['#ops3 *', '#writing2', '#oncall1'])
  // The word being picked isn't searched for while its list is open.
  act(() => vi.advanceTimersByTime(SEARCH_VIEW_MS))
  expect(sent).toEqual([{ name: 'search', value: 'refund' }])
  sent.length = 0
  key(input, 'ArrowDown')
  expect(options()).toEqual(['#ops3', '#writing2 *', '#oncall1'])
  key(input, 'ArrowUp')
  key(input, 'ArrowUp')
  expect(options()[2]).toBe('#oncall1 *')
  key(input, 'Enter')
  expect(chips()).toEqual(['#oncall'])
  expect(input.value).toBe('refund')
  expect(options()).toEqual([])
  // Sent at once, without the pause, and not as Enter's submit.
  expect(sent).toEqual([{ name: 'search', value: '#oncall refund' }])
})

test('Tab completes too, a filter typed out with a space becomes a chip, and Backspace at the start takes the last off', () => {
  const sent: ExtensionAction[] = []
  const input = draw(view(), sent)
  type(input, 'in:my')
  expect(options()).toEqual(['My site2 *'])
  key(input, 'Tab')
  expect(chips()).toEqual(['in: My site'])
  type(input, '#ops ')
  expect(chips()).toEqual(['in: My site', '#ops'])
  expect(input.value).toBe('')
  expect(sent.at(-1)).toEqual({ name: 'search', value: 'in:my-site #ops' })
  input.setSelectionRange(0, 0)
  key(input, 'Backspace')
  expect(chips()).toEqual(['in: My site'])
  expect(sent.at(-1)).toEqual({ name: 'search', value: 'in:my-site' })
  // A chip's × takes it off as well.
  act(() => (host.querySelector('[data-chip] button') as HTMLButtonElement).click())
  expect(chips()).toEqual([])
  expect(sent.at(-1)).toEqual({ name: 'search', value: '' })
})

test('a value from the extension shows its whole filters as chips; Enter without a list sends the whole search', () => {
  const sent: ExtensionAction[] = []
  const input = draw(view('#ops deploy', 'a'), sent)
  expect(chips()).toEqual(['#ops'])
  expect(input.value).toBe('deploy')
  expect(input.placeholder).toBe('')
  key(input, 'Enter')
  expect(sent).toEqual([{ name: 'go', value: '#ops deploy' }])
  // A new key starts over at the new value.
  draw(view('#writing', 'b'), sent)
  expect(chips()).toEqual(['#writing'])
})

test('a long tag reads whole, in the list and as a chip: it wraps, never cut, and the box grows with it', () => {
  const long = 'quarterly-planning-and-budget-review-2027'
  const node = { ...view(), suggest: [{ prefix: '#', options: [{ value: long, count: 3 }] }] } as ExtensionView
  const input = draw(node, [])
  type(input, '#')
  // Text's "name" kind wraps and is never cut (text-row.tsx).
  expect(host.querySelector('[data-suggest] [data-text="name"]')?.textContent).toBe(`#${long}`)
  key(input, 'Enter')
  expect(host.querySelector('[data-chip] [data-text="name"]')?.textContent).toBe(`#${long}`)
  // The chips and the typing field share as many lines as they need.
  expect(input.parentElement!.className).toMatch(/(^| )flex-wrap( |$)/)
  expect(host.querySelector('[data-search] .truncate')).toBeNull()
})

test('Esc closes the list first, then clears the box', () => {
  const sent: ExtensionAction[] = []
  const input = draw(view(), sent)
  act(() => input.focus())
  type(input, 'notes #w')
  expect(options()).toEqual(['#writing2 *'])
  key(input, 'Escape')
  act(() => vi.runOnlyPendingTimers())
  expect(options()).toEqual([])
  expect(input.value).toBe('notes #w')
  key(input, 'Escape')
  act(() => vi.runOnlyPendingTimers())
  expect(input.value).toBe('')
  expect(sent.at(-1)).toEqual({ name: 'search', value: '' })
})

test('plain typing still waits for a pause before it sends', () => {
  const sent: ExtensionAction[] = []
  const input = draw(view(), sent)
  type(input, 'de')
  type(input, 'dep')
  expect(sent).toEqual([])
  act(() => vi.advanceTimersByTime(SEARCH_VIEW_MS))
  expect(sent).toEqual([{ name: 'search', value: 'dep' }])
})
