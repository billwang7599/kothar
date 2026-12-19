// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import { Tooltip } from 'radix-ui'
import { ExtensionViewer, Marked } from './extension-view.tsx'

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

test('marked text highlights its ranges, and odd ranges never lose or reorder text', () => {
  expect(renderToStaticMarkup(<Marked text="Groceries" marks={[[0, 3]]} />)).toBe('<mark class="rounded-sm bg-accent/25 text-inherit">Gro</mark>ceries')
  // Unsorted, overlapping, out of range and not numbers.
  const odd = [[5, 99], [1, 3], [2, 6], [-4, 0], ['x', 2]] as unknown as [number, number][]
  const html = renderToStaticMarkup(<Marked text="abcdefgh" marks={odd} />)
  expect(html.replace(/<[^>]+>/g, '')).toBe('abcdefgh')
  expect([...html.matchAll(/<mark[^>]*>([^<]*)<\/mark>/g)].map((m) => m[1])).toEqual(['bc', 'def', 'gh'])
})

test('a list row shows its excerpt with marks and its extra button, which the arrows skip', () => {
  const acted: ExtensionAction[] = []
  const view: ExtensionView = {
    type: 'stack',
    children: [
      { type: 'search', action: 'search', placeholder: 'Search' },
      {
        type: 'list',
        label: 'Notes',
        items: [
          {
            key: 'a',
            label: 'Groceries',
            marks: [[0, 3]],
            excerpt: { text: '…buy milk today', marks: [[5, 9]] },
            action: { name: 'open', value: 'a' },
            button: { label: 'Link', action: { name: 'link', value: 'a' } },
          },
          { key: 'b', label: 'Plans', action: { name: 'open', value: 'b' } },
        ],
      },
    ],
  }
  act(() => root.render(<Tooltip.Provider><ExtensionViewer view={view} act={(a) => acted.push(a)} /></Tooltip.Provider>))
  expect(host.querySelector('[data-excerpt]')!.innerHTML).toContain('<mark class="rounded-sm bg-accent/25 text-inherit">milk</mark>')
  expect([...host.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['Gro', 'milk'])
  const link = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Link')!
  act(() => link.click())
  expect(acted).toEqual([{ name: 'link', value: 'a' }])
  // ArrowDown from the search box goes to the first row, then the next row, never the Link button.
  const press = (el: Element, key: string) => act(() => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
  press(host.querySelector('input[type=search]')!, 'ArrowDown')
  expect(document.activeElement!.textContent).toContain('Groceries')
  press(document.activeElement!, 'ArrowDown')
  expect(document.activeElement!.textContent).toBe('Plans')
})

test('a catalog row keeps label and badges, its description and its actions apart, so long text never runs over them', () => {
  const long = 'Read and write issues, pull requests, code search and Actions in your repositories. '.repeat(6)
  const view: ExtensionView = {
    type: 'list',
    label: 'Catalog',
    items: [
      {
        key: 'github',
        label: 'GitHub',
        description: long,
        detail: 'a very long status that should be cut short rather than push the row wider than the panel',
        badges: [{ text: 'GitHub', tone: 'muted' }, { text: 'Remote', tone: 'faint' }, { text: 'Sign-in', tone: 'faint' }],
        button: { label: 'Add', action: { name: 'pick', value: 'github' } },
        link: { text: 'Docs', url: 'https://example.com/docs' },
      },
    ],
  }
  act(() => root.render(<Tooltip.Provider><ExtensionViewer view={view} act={() => {}} /></Tooltip.Provider>))
  const li = host.querySelector('li')!
  const head = li.querySelector('[data-row-head]')!
  const badges = li.querySelector('[data-badges]')!
  const description = li.querySelector('[data-description]')!
  const actions = li.querySelector('[data-row-actions]')!
  // Badges sit beside the label on the first line; the description and the actions are separate boxes.
  expect(head.contains(badges)).toBe(true)
  expect([...badges.children].map((b) => b.textContent)).toEqual(['GitHub', 'Remote', 'Sign-in'])
  expect(description.contains(badges) || badges.contains(description)).toBe(false)
  expect(actions.contains(description) || description.contains(actions) || actions.contains(badges)).toBe(false)
  expect(actions.textContent).toBe('AddDocs')
  // The description is ordinary text, clamped to two lines, whole in the row's tooltip while cut.
  expect(description.className).toContain('line-clamp-2')
  expect(description.className).not.toContain('font-mono')
  expect(description.hasAttribute('title')).toBe(false)
  expect(description.textContent).toBe(long)
  // Nothing that holds text refuses to shrink: only the actions keep their width, and the badges wrap.
  for (const el of [head, description, li.querySelector('[data-detail]')!]) expect(el.className).not.toMatch(/\bshrink-0\b/)
  expect(badges.className).toContain('flex-wrap')
  expect(li.querySelector('[data-detail]')!.className).toContain('truncate')
  expect(actions.className).toContain('shrink-0')
  expect(li.lastElementChild).toBe(actions)
})

test('a prose row puts its button under the text in a narrow list; a one-line row keeps it beside', () => {
  const view: ExtensionView = {
    type: 'list',
    label: 'Pinned',
    items: [
      { key: 'rule', label: 'Always run the tests before a PR. '.repeat(4), wrap: true, button: { label: '#12', action: { name: 'go' } } },
      { key: 'pin', label: 'Ship it today …', button: { label: '#40', action: { name: 'go' } } },
    ],
  }
  act(() => root.render(<Tooltip.Provider><ExtensionViewer view={view} act={() => {}} /></Tooltip.Provider>))
  const [rule, pin] = [...host.querySelectorAll('li')]
  expect(rule!.className).toContain('@max-[360px]:flex-col')
  expect(pin!.className).not.toContain('flex-col')
  expect(rule!.lastElementChild!.textContent).toBe('#12')
})

test('a prose row with a switch keeps the switch at its end in a narrow list, not on a line of its own', () => {
  const view: ExtensionView = {
    type: 'list',
    label: 'Steps',
    items: [
      {
        key: '0',
        label: '1. Lazy-load the comparison table below the fold',
        wrap: true,
        button: { label: 'Approve step 1', action: { name: 'toggleStep', value: 0 }, switch: true, pressed: true },
      },
    ],
  }
  act(() => root.render(<Tooltip.Provider><ExtensionViewer view={view} act={() => {}} /></Tooltip.Provider>))
  const li = host.querySelector('li')!
  expect(li.className).not.toContain('flex-col')
  expect(li.lastElementChild!.hasAttribute('data-row-actions')).toBe(true)
  expect(li.querySelector('[data-row-actions] [role="switch"]')).not.toBeNull()
})

test('a one-line row cuts its label after its last whole word and keeps its detail whole beside it, at any width', () => {
  const view: ExtensionView = {
    type: 'list',
    items: [{ key: 'a', label: 'should we make a podcast extension', detail: '3:35 PM', oneLine: true, action: { name: 'go', value: 1 } }],
  }
  act(() => root.render(<Tooltip.Provider><ExtensionViewer view={view} act={() => {}} /></Tooltip.Provider>))
  expect(host.querySelector('[data-row-label]')!.className).toContain('whitespace-nowrap')
  expect(host.querySelector('[data-row-head]')!.className).not.toContain('flex-wrap')
  const details = host.querySelectorAll('[data-detail], [data-detail-under]')
  expect(details).toHaveLength(1)
  expect(details[0]!.className).toContain('shrink-0')
  expect(details[0]!.className).not.toMatch(/hidden|truncate/)
})

test('a reorderable list shows a grip on every row, and ⌥↓ moves the focused row, keeps focus on it and says where it went', () => {
  const acted: ExtensionAction[] = []
  const view: ExtensionView = {
    type: 'list',
    label: 'Bookmarks',
    reorder: 'reorder',
    items: ['a', 'b', 'c'].map((key) => ({ key, label: `Row ${key}`, oneLine: true, action: { name: 'go', value: key } })),
  }
  act(() => root.render(<Tooltip.Provider><ExtensionViewer view={view} act={(a) => acted.push(a)} /></Tooltip.Provider>))
  const grips = [...host.querySelectorAll('[data-grip]')]
  expect(grips.map((g) => g.getAttribute('aria-label'))).toEqual(['Move Row a', 'Move Row b', 'Move Row c'])
  const rows = () => [...host.querySelectorAll<HTMLButtonElement>('button[data-row]')]
  const first = rows()[0]!
  act(() => first.focus())
  act(() => first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true, cancelable: true })))
  expect(acted).toEqual([{ name: 'reorder', value: ['b', 'a', 'c'] }])
  expect(rows().map((r) => r.textContent)).toEqual(['Row b', 'Row a', 'Row c'])
  expect(document.activeElement).toBe(first)
  expect(host.querySelector('[data-reorder-said]')!.textContent).toBe('Moved to 2 of 3')
  // At the top already, ⌥↑ on the first row does nothing; a plain ↓ still just moves focus.
  act(() => rows()[0]!.focus())
  act(() => rows()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true })))
  expect(acted).toHaveLength(1)
  act(() => rows()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
  expect(document.activeElement!.textContent).toBe('Row a')
  expect(acted).toHaveLength(1)
})

test('a list without reorder has no grips', () => {
  const view: ExtensionView = { type: 'list', items: [{ key: 'a', label: 'A', action: { name: 'go' } }] }
  act(() => root.render(<Tooltip.Provider><ExtensionViewer view={view} act={() => {}} /></Tooltip.Provider>))
  expect(host.querySelector('[data-grip]')).toBeNull()
})
