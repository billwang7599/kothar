// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { reloadCollapsed } from './collapsed-groups.ts'
import { ChatNav } from './sidebar.tsx'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement

beforeEach(() => {
  localStorage.clear()
  reloadCollapsed()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const chat = (change: Partial<ChatView>): ChatView => ({
  id: 'c1',
  name: 'demo',
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
  ...change,
})

const SPACE = chat({ id: 's', name: 'Space', group: 'g1' })
// Another engine: rows still show no engine tag.
const WORKER = chat({ id: 'w', name: 'Subagent', parentId: 's', worker: true, engine: 'other' })

function render() {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <ChatNav
              chats={[SPACE, WORKER]}
              selectedId=""
              connected
              send={() => {}}
              select={() => {}}
              askName={() => {}}
              groups={[{ id: 'g1', name: 'Work' }]}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

// A class that takes an element out of the layout, or puts it back, on hover, focus or an open menu: any of these
// would make the row's other parts move when the pointer comes in.
const DISPLAY = /(^|:)(hidden|block|flex|inline|inline-block|inline-flex|contents)$/
const shiftingClasses = (row: Element) =>
  [row, ...row.querySelectorAll('*')].flatMap((el) =>
    [...el.classList].filter((c) => c.includes(':') && DISPLAY.test(c) && /hover|focus|state=open/.test(c)),
  )

test('a space row with subagents keeps its ⋯ laid out, so the subagents chevron never moves on hover', () => {
  render()
  const row = container.querySelector('button[data-chat-id="s"]')!.parentElement!
  const fold = row.querySelector('[aria-label="Hide subagents"]')!
  const more = row.querySelector('[data-row-action]')!
  expect(more.contains(row.querySelector('[aria-label="More for Space"]'))).toBe(true)
  // Laid out while the row isn't hovered: hidden by opacity only, and still clickable (see the test below).
  expect(more.classList).not.toContain('hidden')
  expect(more.classList).toContain('opacity-0')
  // Still shown for the keyboard and while its menu is open.
  expect(more.classList).toContain('group-has-[:focus-visible]/row:opacity-100')
  expect(more.classList).toContain('has-data-[state=open]:opacity-100')
  // The ⋯ comes after the chevron, and nothing in the row changes its layout on hover.
  expect(fold.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(shiftingClasses(row)).toEqual([])
})

test('a row stays put on hover and shows no engine tag, and a group row’s ⋯ stays put', () => {
  render()
  const row = container.querySelector('button[data-chat-id="w"]')!.parentElement!
  expect(row.textContent).not.toContain('other')
  expect(shiftingClasses(row)).toEqual([])
  const group = container.querySelector('button[data-group-id="g1"]')!.parentElement!
  expect(group.querySelector('[data-row-action]')!.classList).not.toContain('hidden')
  expect(shiftingClasses(group)).toEqual([])
  // The New group button on the Spaces label too.
  expect(shiftingClasses(container.querySelector('#spaces-label')!.parentElement!)).toEqual([])
})

test('a mouse click leaves no row’s ⋯ shown: only keyboard focus, hover or an open menu reveal it', () => {
  render()
  const actions = [...container.querySelectorAll('[data-row-action]')]
  // The group row's ⋯ and the space row's.
  expect(container.querySelector('button[data-group-id="g1"]')!.parentElement!.querySelector('[data-row-action]')).not.toBeNull()
  expect(actions.length).toBeGreaterThanOrEqual(2)
  for (const action of actions) {
    const reveals = [...action.classList].filter((c) => c.endsWith(':opacity-100'))
    // A click focuses the row's button (and closing the menu hands focus back to the ⋯), so any plain focus variant
    // would keep the ⋯ up after the pointer leaves.
    expect(reveals.filter((c) => /focus(-within)?[/:\]]/.test(c) && !c.includes('focus-visible'))).toEqual([])
    expect(reveals).toContain('group-has-[:focus-visible]/row:opacity-100')
  }
})

// The browser doesn't always have :hover when a click lands: the first click into the window, after a menu closes under
// a still pointer, a tap. A ⋯ or + that turned click-through until hovered let that click fall to the row underneath
// (Bill: "sometimes I can't click"). jsdom doesn't hit-test, so this checks that nothing from the button up to the
// sidebar is click-through at rest, and that touch screens, which never hover, always show them.
const clickThrough = (el: Element) => {
  const through: string[] = []
  for (let at: Element | null = el; at && at !== container; at = at.parentElement)
    if (at.classList.contains('pointer-events-none')) through.push(at.tagName)
  return through
}

test('a row’s ⋯ and the Spaces label’s New group take a click without a hover first, and show on touch screens', () => {
  render()
  const more = container.querySelector<HTMLElement>('[aria-label="More for Space"]')!
  const group = container.querySelector<HTMLElement>('button[aria-label="New group"]')!
  for (const button of [more, group, container.querySelector('button[data-group-id="g1"]')!.parentElement!.querySelector('[data-row-action] button')!]) {
    expect(clickThrough(button)).toEqual([])
  }
  expect(more.closest('[data-row-action]')!.classList).toContain('[@media(hover:none)]:opacity-100')
  expect(group.classList).toContain('[@media(hover:none)]:opacity-100')
  expect(group.classList).toContain('focus-visible:opacity-100')
  // With no hover at all, a click on New group opens its name field rather than falling to the label.
  act(() => group.click())
  expect(container.querySelector('input[aria-label="New group name"]')).not.toBeNull()
})

// The fold chevron's › is CSS content, which counts toward its button's name: a group read as "› Work".
test('fold chevrons are hidden from screen readers, so a group is named by its name alone', () => {
  render()
  const group = container.querySelector('button[data-group-id="g1"]')!
  const chevrons = [...container.querySelectorAll('[data-fold-chevron]')]
  expect(chevrons.length).toBeGreaterThanOrEqual(2)
  for (const c of chevrons) expect(c.getAttribute('aria-hidden')).toBe('true')
  expect(group.querySelector('[data-fold-chevron]')).not.toBeNull()
  expect([...group.querySelectorAll('span')].filter((s) => s.className.includes("content-['›']") && !s.closest('[aria-hidden="true"]'))).toEqual([])
})
