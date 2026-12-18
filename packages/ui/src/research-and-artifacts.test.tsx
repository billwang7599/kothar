// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import { Tooltip } from 'radix-ui'
import { ExtensionViewer } from './extension-view.tsx'
import { NoteView } from './chat/note-view.tsx'
import { rememberExtensionIcons } from './panel-icons.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
const sent: ExtensionAction[] = []
beforeEach(() => {
  host = document.createElement('div')
  host.style.overflowY = 'auto'
  document.body.append(host)
  root = createRoot(host)
  sent.length = 0
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const show = (view: ExtensionView, extension = 'deep-research') =>
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer view={view} extension={extension} act={(action) => sent.push(action)} />
      </Tooltip.Provider>,
    ),
  )
// Makes an element read as cut short, as a narrow row would.
const cut = (el: Element) => {
  Object.defineProperty(el, 'scrollWidth', { configurable: true, value: 400 })
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: 120 })
  Object.defineProperty(el, 'offsetParent', { configurable: true, value: document.body })
}

// Focus from the keyboard, as Tab gives it: a hint opens on keyboard focus.
const tabTo = (el: HTMLElement) =>
  act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
    el.focus()
  })

const TITLE = 'Which payment providers let us refund part of an order through their API?'
const rows: ExtensionView = {
  type: 'list',
  items: [{ key: 'r', label: TITLE, detail: 'Done · storefront · 2:06 PM', action: { name: 'read' }, hint: 'Read its report' }],
}

test('a row with a hint shows its cut title and detail whole in that hint, and its metadata in faint sans', () => {
  show(rows)
  const row = host.querySelector<HTMLButtonElement>('button[data-row]')!
  const detail = host.querySelector('[data-detail]')!
  expect(detail.className).toContain('text-faint')
  expect(detail.className).not.toContain('font-mono')
  expect(host.querySelector('[data-detail-under]')!.className).toContain('text-faint')
  cut(row.querySelector('[data-row-label]')!)
  cut(row.querySelector('[data-detail-under]')!)
  tabTo(row)
  const tip = document.querySelector('[role="tooltip"]')
  expect(tip?.textContent).toContain(TITLE)
  expect(tip?.textContent).toContain('Done · storefront · 2:06 PM')
  expect(tip?.textContent).toContain('Read its report')
})

test('a row whose label fits keeps its hint alone', () => {
  show(rows)
  const row = host.querySelector<HTMLButtonElement>('button[data-row]')!
  tabTo(row)
  const tip = document.querySelector('[role="tooltip"]')
  expect(tip?.textContent).toBe('Read its report')
})

test('a button of symbols only is named by its hint and takes a 24 px square', () => {
  show({
    type: 'row',
    children: [
      { type: 'button', label: '‹', variant: 'ghost', action: { name: 'version', value: 1 }, hint: 'Earlier version' },
      { type: 'button', label: '›', variant: 'ghost', action: { name: 'version', value: 3 }, hint: 'Later version' },
      { type: 'button', label: '← This space', variant: 'ghost', action: { name: 'list' }, hint: 'Back to this space’s artifacts' },
    ],
  })
  const [earlier, later, back] = [...host.querySelectorAll('button')]
  expect(earlier!.getAttribute('aria-label')).toBe('Earlier version')
  expect(later!.getAttribute('aria-label')).toBe('Later version')
  expect(earlier!.className).toContain('min-w-24')
  expect(earlier!.className).toContain('h-24')
  // A label with words is its own name.
  expect(back!.hasAttribute('aria-label')).toBe(false)
  expect(back!.textContent).toBe('← This space')
})

const report = (text: string): ExtensionView => ({
  type: 'split',
  open: true,
  back: { name: 'back' },
  side: { type: 'stack', children: [{ type: 'heading', text: 'All research' }, { type: 'list', items: [{ key: 'a', label: 'A', action: { name: 'read' } }] }] },
  main: { type: 'markdown', text },
})

test('a split’s Back is named for the list it goes back to', () => {
  show(report('# A report'))
  const back = host.querySelector<HTMLButtonElement>('[data-split-back]')!
  expect(back.textContent).toBe('‹ All research')
  expect(back.getAttribute('aria-label')).toBe('Back to All research')
})

test('a report opened again comes back where it was read to; another report starts at its top', () => {
  show(report('# First'))
  act(() => {
    host.scrollTop = 640
    host.dispatchEvent(new Event('scroll'))
  })
  // An update to the same view keeps it, as the page itself does.
  show(report('# First'))
  expect(host.scrollTop).toBe(640)
  // The popup closed, then opened on it again.
  act(() => root.render(<div />))
  host.scrollTop = 0
  show(report('# First'))
  expect(host.scrollTop).toBe(640)
  // Another report: nothing kept for it, so nothing moves it.
  act(() => root.render(<div />))
  host.scrollTop = 0
  show(report('# Second'))
  expect(host.scrollTop).toBe(0)
})

test('a live card in the chat wears its extension’s icon, as a static card does', () => {
  rememberExtensionIcons([{ extension: 'deep-research', id: 'history', title: 'Research', icon: 'search', placement: 'popup', launcher: true } as never])
  act(() =>
    root.render(
      <Tooltip.Provider>
        <NoteView
          chatId="c"
          extension="deep-research"
          view={{ id: 'run', key: 'r1' }}
          text="Deep research: Greek letters?"
          offered={[{ extension: 'deep-research', id: 'run' }]}
          views={{}}
          connected={false}
          send={() => {}}
        />
      </Tooltip.Provider>,
    ),
  )
  const icon = host.querySelector('[data-note-view] [data-card-icon]')
  expect(icon?.getAttribute('data-card-icon')).toBe('search')
  expect(icon?.getAttribute('aria-hidden')).toBe('true')
})

test('a live card takes the column’s width and left edge, its body not indented past its icon', () => {
  rememberExtensionIcons([{ extension: 'deep-research', id: 'history', title: 'Research', icon: 'search', placement: 'popup', launcher: true } as never])
  act(() =>
    root.render(
      <Tooltip.Provider>
        <NoteView
          chatId="c"
          extension="deep-research"
          view={{ id: 'run', key: 'r1' }}
          text="Deep research: Greek letters?"
          offered={[{ extension: 'deep-research', id: 'run' }]}
          views={{}}
          connected={false}
          send={() => {}}
        />
      </Tooltip.Provider>,
    ),
  )
  const card = host.querySelector('[data-note-view]')!
  // No cap narrower than the column, as the tool rows above have none.
  expect(card.className).not.toMatch(/max-w-/)
  // The icon is out of the flow, in the corner; the body is the card's first box in it, at its left padding.
  expect(card.querySelector('[data-card-icon]')?.className).toMatch(/\babsolute\b/)
  expect(card.className).not.toMatch(/\bflex\b/)
  expect(card.querySelector('.note-view-body')?.className).not.toMatch(/\bflex-1\b/)
})
