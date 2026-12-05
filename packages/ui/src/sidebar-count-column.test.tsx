// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { SpaceGroup } from '@kothar/core/shared'
import { collapseGroup, reloadCollapsed } from './collapsed-groups.ts'
import { ChatNav } from './sidebar.tsx'
import type { ChatView } from './state.ts'

// jsdom lays nothing out, so this checks what puts each of a group row's three slots (count, dot, ⋯) at one x on
// every row, at rest and hovered: each has a fixed width, they come in that order last in the row, nothing appears or
// goes between them, and hovering only changes the ⋯'s opacity. The x positions themselves were measured in a real
// browser (headless Chromium): count right edge, dot centre and ⋯ centre matched on every row, at rest and hovered.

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

const GROUPS: SpaceGroup[] = [
  { id: 'g1', name: 'learning' },
  { id: 'g2', name: 'games' },
  { id: 'g3', name: 'random projects' },
]
const done = { doneAt: '2026-02-01T00:00:00.000Z' }
const CHATS = [
  chat({ id: 'a', name: 'Alpha', group: 'g1' }),
  chat({ id: 'b', name: 'Beta', group: 'g2', status: 'running' }),
  chat({ id: 'c', name: 'Gamma', group: 'g2' }),
  chat({ id: 'd', name: 'Delta', group: 'g3', ...done }),
  chat({ id: 'e', name: 'Epsilon', group: 'g3', ...done }),
  chat({ id: 'f', name: 'Zeta', group: 'g3' }),
]

function render() {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <ChatNav chats={CHATS} selectedId="" connected send={() => {}} select={() => {}} askName={() => {}} groups={GROUPS} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const groupRow = (name: string) =>
  container.querySelector(`[role="group"][aria-label="${name}"] button[aria-expanded]`)!.parentElement as HTMLElement
const classes = (el: Element | null) => [...(el?.classList ?? [])]

/** The row's laid-out slots after its name, in order: the count, the dot and the ⋯. */
function slotsOf(row: HTMLElement) {
  const slots = row.querySelector('[data-slots]')!
  return {
    slots,
    count: slots.querySelector('[data-count-slot]')!,
    dot: slots.querySelector('[data-dot-slot]')!,
    more: row.querySelector('[data-row-action]')!,
  }
}

test('every group row keeps its count, dot and ⋯ each in one column, with or without a dot, hovered or not', () => {
  for (const id of ['g1', 'g2', 'g3']) act(() => collapseGroup(id, true))
  render()
  const rows = ['learning', 'games', 'random projects'].map(groupRow)
  // games has a running dot; random projects has two unread (said on its dot); learning has neither.
  expect(rows[0]!.querySelector('[data-group-dot]')).toBeNull()
  expect(rows[1]!.querySelector('[data-group-dot]')?.getAttribute('data-status')).toBe('running')
  expect(rows[2]!.querySelector('[data-group-dot]')?.getAttribute('aria-label')).toBe('2 unread')

  const widths = new Set<string>()
  for (const row of rows) {
    const { slots, count, dot, more } = slotsOf(row)
    // The slots come last in the button, after the name, in order: nothing else takes width there.
    const button = row.querySelector('button[aria-expanded]')!
    expect(button.lastElementChild).toBe(slots)
    expect([...slots.children]).toEqual([count, dot])
    // Fixed widths: the count right-aligned in tabular figures, the dot centred in its slot (empty without a dot).
    expect(classes(count)).toEqual(expect.arrayContaining(['shrink-0', 'text-right', 'tabular-nums']))
    expect(classes(dot)).toEqual(expect.arrayContaining(['shrink-0', 'justify-center']))
    widths.add([...classes(count), ...classes(dot)].filter((c) => c.startsWith('w-')).join(' '))
    // The ⋯ is the row's last thing, in the flow (its place kept at rest), not laid over anything.
    expect(row.lastElementChild === more || row.lastElementChild?.contains(more)).toBe(true)
    expect(classes(more)).not.toContain('absolute')
    // Only one number on the row: the count, never hidden on hover; the dot's number is in its name.
    expect(row.querySelector('[data-group-needing]')).toBeNull()
    expect(classes(count).some((c) => c.includes('opacity'))).toBe(false)
    // Hovered or focused, only the ⋯'s opacity changes, with a short fade, instant under reduced motion.
    expect(classes(more)).toEqual(
      expect.arrayContaining(['opacity-0', 'group-hover/row:opacity-100', 'group-has-[:focus-visible]/row:opacity-100', 'shrink-0']),
    )
    expect(classes(more)).toEqual(expect.arrayContaining(['transition-opacity', 'duration-120', 'motion-reduce:transition-none']))
    // Still a Tab stop with its name.
    expect(more.querySelector('button')?.getAttribute('aria-label')).toMatch(/^More for /)
  }
  // The same widths on every row, so each slot starts at the same x.
  expect(widths.size).toBe(1)
  expect(rows.map((r) => r.querySelector('[data-count]')?.textContent)).toEqual(['1', '2', '3'])
})

test('an unfolded group keeps its slots, empty, so its ⋯ sits where folded rows have theirs', () => {
  act(() => collapseGroup('g1', true))
  render()
  const open = groupRow('games')
  expect(open.querySelector('[data-count]')).toBeNull()
  expect(open.querySelector('[data-group-dot]')).toBeNull()
  expect(open.querySelector('[data-count-slot]')).not.toBeNull()
  expect(open.querySelector('[data-dot-slot]')).not.toBeNull()
  expect(groupRow('learning').querySelector('[data-count]')?.textContent).toBe('1')
})
