// @vitest-environment jsdom
// The model menus' search box and capped height: Select's `search`, which the composer's Model chip and Settings'
// Add model menu both use.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, EngineInfo } from '@kothar/core/shared'
import { optionMatches, Select, SEARCH_AFTER, type SelectOption } from './controls.tsx'
import { ModelListsSection } from './settings/models.tsx'
import { MODEL_SEARCH } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const CLAUDE = ['Opus 5.5', 'Sonnet 5.5', 'Haiku 5.5', 'Fable 5.1', 'Opus 5', 'Sonnet 5', 'Haiku 5', 'Opus 4.7', 'Sonnet 4.6']
const LONG: SelectOption[] = [
  ...CLAUDE.map((m) => ({ value: `cc\n${m}`, label: `${m} · Claude Code`, group: 'Claude Code' })),
  { value: 'agy\ngemini-4-hydrogen', label: 'gemini-4-hydrogen · Antigravity CLI', group: 'Antigravity CLI' },
]

function renderSelect(options = LONG, value = 'cc\nOpus 5.5') {
  const picked: string[] = []
  act(() =>
    root.render(
      <Tooltip.Provider>
        <Select label="Model" value={value} options={options} search={MODEL_SEARCH} onChange={(v) => picked.push(v)} />
      </Tooltip.Provider>,
    ),
  )
  return picked
}

const trigger = () => container.querySelector<HTMLButtonElement>('button[aria-label="Model"]')!
const openMenu = () => act(() => trigger().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
const box = () => document.querySelector<HTMLInputElement>('input[aria-label="Search models"]')
const rows = () => [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent!.replace('✓', ''))
const groups = () => [...document.querySelectorAll('[role="group"]')].map((g) => g.firstElementChild?.textContent)
const key = (el: Element, k: string) =>
  act(() => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })))

// React reads an input's value through its own setter, so tests type the way a browser does.
function type(text: string) {
  const input = box()!
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    set.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

test('matching is by every word, anywhere in the model or its engine, in any case', () => {
  const opus = LONG[0]!
  expect(optionMatches(opus, 'opus')).toBe(true)
  expect(optionMatches(opus, 'PUS 5.5')).toBe(true)
  expect(optionMatches(opus, 'claude opus')).toBe(true)
  expect(optionMatches(opus, 'gemini')).toBe(false)
})

test('a long model list opens with the search box on top, focused, and its rows in a capped scrolling menu', async () => {
  renderSelect()
  openMenu()
  await act(() => new Promise((r) => setTimeout(r, 20)))
  expect(box()).not.toBeNull()
  expect(document.activeElement).toBe(box())
  expect(rows()).toHaveLength(LONG.length)
  const content = document.querySelector('[role="listbox"]')!
  expect(content.className).toContain('max-h-[min(360px,var(--radix-select-content-available-height))]')
  // The box sits above the viewport that scrolls, so it stays put while the rows scroll.
  const viewport = content.querySelector('[data-radix-select-viewport]')!
  expect(viewport.contains(box())).toBe(false)
  expect(box()!.compareDocumentPosition(viewport) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(getComputedStyle(viewport).overflowY).toBe('auto')
  // The menu itself clips instead of hiding its overflow, so nothing can scroll it and push the box off the top.
  expect(content.className).toContain('overflow-clip')
  expect(content.className).not.toContain('overflow-hidden')
  // The checked model was scrolled into view as the menu opened.
  expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
})

test('engine headings stay put over the scrolling rows on a solid background, and a focused row lands below them', async () => {
  renderSelect()
  openMenu()
  await act(() => new Promise((r) => setTimeout(r, 20)))
  // bg-panel would let the rows show through in Glass, whose panel colour is see-through.
  const headings = [...document.querySelectorAll('[role="group"] > :first-child')]
  expect(headings).toHaveLength(2)
  for (const h of headings) expect(h.className).toMatch(/\bsticky top-0 z-1 bg-panel-solid\b/)
  const viewport = document.querySelector('[data-radix-select-viewport]')!
  expect(viewport.className).toContain('scroll-pt-22')
})

test('typing filters by model name and by engine, hiding engines with nothing left', async () => {
  renderSelect()
  openMenu()
  await act(() => new Promise((r) => setTimeout(r, 20)))
  expect(document.activeElement).toBe(box())
  type('opus')
  expect(rows()).toEqual(['Opus 5.5 · Claude Code', 'Opus 5 · Claude Code', 'Opus 4.7 · Claude Code'])
  expect(groups()).toEqual(['Claude Code'])
  type('antigravity')
  expect(rows()).toEqual(['gemini-4-hydrogen · Antigravity CLI'])
  expect(groups()).toEqual(['Antigravity CLI'])
  // Hiding the checked row doesn't take focus out of the box (Radix would move it to the menu).
  expect(document.activeElement).toBe(box())
  // The trigger keeps showing the checked model while a search hides its row.
  expect(trigger().textContent).toBe('Opus 5.5 · Claude Code')
})

test('nothing matching says so in the menu', () => {
  renderSelect()
  openMenu()
  type('gpt')
  expect(rows()).toEqual([])
  expect(groups()).toEqual([])
  expect(document.querySelector('[role="listbox"]')!.textContent).toContain('No models match')
})

test('Enter in the box picks the first match; arrows move through the matches and Enter picks one', async () => {
  let picked = renderSelect()
  openMenu()
  type('sonnet')
  key(box()!, 'Enter')
  expect(picked).toEqual(['cc\nSonnet 5.5'])
  expect(box()).toBeNull()

  picked = renderSelect()
  openMenu()
  type('haiku')
  key(box()!, 'ArrowDown')
  await act(() => new Promise((r) => setTimeout(r, 0)))
  expect(document.activeElement?.textContent).toContain('Haiku 5.5')
  key(document.activeElement!, 'ArrowDown')
  await act(() => new Promise((r) => setTimeout(r, 0)))
  expect(document.activeElement?.textContent).toContain('Haiku 5 · ')
  key(document.activeElement!, 'Enter')
  expect(picked).toEqual(['cc\nHaiku 5'])
})

test("letters typed on a row go to the search instead of the menu's jump-to-letter, and up from the first row returns to the box", async () => {
  renderSelect()
  openMenu()
  key(box()!, 'ArrowDown')
  await act(() => new Promise((r) => setTimeout(r, 0)))
  expect(document.activeElement?.getAttribute('role')).toBe('option')
  key(document.activeElement!, 'h')
  expect(box()!.value).toBe('h')
  expect(document.activeElement).toBe(box())
  key(box()!, 'ArrowDown')
  await act(() => new Promise((r) => setTimeout(r, 0)))
  key(document.activeElement!, 'ArrowUp')
  expect(document.activeElement).toBe(box())
})

test('Escape clears the search first, then closes the menu', () => {
  renderSelect()
  openMenu()
  type('opus')
  key(box()!, 'Escape')
  expect(box()!.value).toBe('')
  expect(rows()).toHaveLength(LONG.length)
  key(box()!, 'Escape')
  expect(document.querySelector('[role="listbox"]')).toBeNull()
})

test("rows under an engine heading drop the engine from their name; the trigger and the search keep it", async () => {
  const short = LONG.map((o) => ({ ...o, rowLabel: o.label.split(' · ')[0] }))
  const picked = renderSelect(short)
  expect(trigger().textContent).toBe('Opus 5.5 · Claude Code')
  openMenu()
  await act(() => new Promise((r) => setTimeout(r, 20)))
  expect(rows().slice(0, 3)).toEqual(['Opus 5.5', 'Sonnet 5.5', 'Haiku 5.5'])
  expect(groups()).toEqual(['Claude Code', 'Antigravity CLI'])
  // A search still matches the engine, though the row no longer says it.
  type('antigravity')
  expect(rows()).toEqual(['gemini-4-hydrogen'])
  key(box()!, 'Enter')
  expect(picked).toEqual(['agy\ngemini-4-hydrogen'])
})

test("an option outside any group keeps its full label", () => {
  renderSelect([{ value: 'x', label: 'Cheapest available (Haiku 5.5 · Claude Code)', rowLabel: 'Cheapest' }, ...LONG], 'x')
  openMenu()
  expect(rows()[0]).toBe('Cheapest available (Haiku 5.5 · Claude Code)')
})

test('a short list has no search box and stays as it was', () => {
  renderSelect(LONG.slice(0, SEARCH_AFTER))
  openMenu()
  expect(rows()).toHaveLength(SEARCH_AFTER)
  expect(box()).toBeNull()
})

test("Settings' Add model menu uses the same search", () => {
  const sent: ClientMessage[] = []
  const engines: EngineInfo[] = [
    { id: 'cc', name: 'Claude Code', enabled: true, installed: true, signedIn: true, models: CLAUDE.map((m) => ({ id: m, label: m })) },
    { id: 'agy', name: 'Antigravity CLI', enabled: true, installed: true, signedIn: true, models: [{ id: 'g', label: 'gemini-4-hydrogen' }] },
  ]
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ModelListsSection engines={engines} lists={{ chat: [], workers: [] }} connected send={(m) => sent.push(m)} roles={['chat']} />
      </Tooltip.Provider>,
    ),
  )
  const add = container.querySelector<HTMLButtonElement>('button[aria-label="Add a Chat model"]')!
  act(() => add.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  type('gemini')
  key(box()!, 'Enter')
  expect(sent.at(-1)).toEqual({ type: 'models.setList', role: 'chat', models: [{ engine: 'agy', model: 'g' }] })
})

test("Settings' Add model rows say only the model under its engine's heading", () => {
  const engines: EngineInfo[] = [
    { id: 'cc', name: 'Claude Code', enabled: true, installed: true, signedIn: true, models: CLAUDE.map((m) => ({ id: m, label: m })) },
    { id: 'agy', name: 'Antigravity CLI', enabled: true, installed: true, signedIn: true, models: [{ id: 'g', label: 'gemini-4-hydrogen' }] },
  ]
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ModelListsSection engines={engines} lists={{ chat: [], workers: [] }} connected send={() => {}} roles={['chat']} />
      </Tooltip.Provider>,
    ),
  )
  const add = container.querySelector<HTMLButtonElement>('button[aria-label="Add a Chat model"]')!
  act(() => add.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(rows()).toEqual([...CLAUDE, 'gemini-4-hydrogen'])
  expect(groups()).toEqual(['Claude Code', 'Antigravity CLI'])
})
