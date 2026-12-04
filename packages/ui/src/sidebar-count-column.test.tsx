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

// jsdom lays nothing out, so this checks what puts a group row's count at one x on every row: the count column is the
// last thing laid out in the row, with a fixed width, the dot sits before it, and the ⋯ is laid over it (taken out of
// the row's flow) rather than beside it. The x itself is measured in a real browser by the screenshot script.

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

/** Everything in the row that takes up width after the count column, in layout order: should be nothing. */
function laidOutAfter(row: HTMLElement, slot: Element) {
  const button = row.querySelector('button[aria-expanded]')!
  const inButton = [...button.children].slice([...button.children].indexOf(slot) + 1)
  const inRow = [...row.children].filter((el) => !el.contains(button) && !classes(el).includes('absolute'))
  return [...inButton, ...inRow]
}

test('every group row keeps its count in one column, with or without a dot, hovered or not', () => {
  for (const id of ['g1', 'g2', 'g3']) act(() => collapseGroup(id, true))
  render()
  const rows = ['learning', 'games', 'random projects'].map(groupRow)
  // games has a running dot; random projects has "2" unread beside its dot; learning has neither.
  expect(rows[0]!.querySelector('[data-group-dot]')).toBeNull()
  expect(rows[1]!.querySelector('[data-group-dot]')?.getAttribute('data-status')).toBe('running')
  expect(rows[2]!.querySelector('[data-group-needing]')?.textContent).toBe('2')

  for (const row of rows) {
    const slot = row.querySelector('[data-count-slot]')!
    // The same fixed width on every row, right-aligned in tabular figures.
    expect(classes(slot)).toEqual(expect.arrayContaining(['w-24', 'shrink-0', 'text-right', 'tabular-nums']))
    // Nothing after it takes width: the dot comes before it and the ⋯ is laid over it.
    expect(laidOutAfter(row, slot)).toEqual([])
    const dot = row.querySelector('[data-group-dot]')
    if (dot) expect(dot.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const more = row.querySelector('[data-row-action]')!
    expect(classes(more)).toEqual(expect.arrayContaining(['absolute', 'right-0']))
    // Hovered or focused, the ⋯ fades in where the count was and the count fades out: neither changes width.
    expect(classes(more)).toEqual(expect.arrayContaining(['opacity-0', 'group-hover/row:opacity-100', 'group-focus-within/row:opacity-100']))
    expect(classes(slot)).toEqual(
      expect.arrayContaining(['group-hover/row:opacity-0', 'group-focus-within/row:opacity-0', 'group-has-[[data-state=open]]/row:opacity-0']),
    )
    // A short crossfade, instant under reduced motion.
    for (const el of [more, slot]) expect(classes(el)).toEqual(expect.arrayContaining(['transition-opacity', 'duration-120', 'motion-reduce:transition-none']))
    // Still a Tab stop with its name.
    expect(more.querySelector('button')?.getAttribute('aria-label')).toMatch(/^More for /)
  }
  expect(rows.map((r) => r.querySelector('[data-count]')?.textContent)).toEqual(['1', '2', '3'])
})

test('an unfolded group keeps the count column empty, so its ⋯ sits where folded rows show their count', () => {
  act(() => collapseGroup('g1', true))
  render()
  const open = groupRow('games')
  expect(open.querySelector('[data-count]')).toBeNull()
  expect(open.querySelector('[data-count-slot]')).not.toBeNull()
  expect(groupRow('learning').querySelector('[data-count]')?.textContent).toBe('1')
})
