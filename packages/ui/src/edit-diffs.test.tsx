// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import type { ChatEntry, EditDiff } from '@kothar/core/shared'
import { ItemView } from './chat/transcript-items.tsx'
import { DIFF_DRAW_LINES, DIFF_PREVIEW_LINES } from './chat/edit-diff.tsx'
import { loadColours } from './code-colours.ts'
import { initialState, reduce, type ChatView, type Item } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const at = '2026-01-01T00:00:00.000Z'
const small: EditDiff = {
  path: '/p/src/pager.ts',
  hunks: [{ oldStart: 40, newStart: 40, lines: [' function next() {', '-  return page + 1', '+  return Math.min(page + 1, last)', ' }'] }],
  added: 1,
  removed: 1,
}
const lines = (n: number) => Array.from({ length: n }, (_, i) => `+line ${i + 1}`)
const added = (path: string, n: number, omitted = 0): EditDiff => ({
  path,
  change: 'add',
  hunks: [{ oldStart: 1, newStart: 1, lines: lines(n) }],
  added: n + omitted,
  removed: 0,
  ...(omitted && { omitted }),
})

test('a step keeps the diff its start carried, and takes the result\'s in its place', () => {
  const numbered = { ...small, hunks: [{ ...small.hunks[0]!, oldStart: 7, newStart: 7 }] }
  const entries: ChatEntry[] = [
    { at, type: 'tool.started', toolId: 't1', name: 'Edit', kind: 'edit', summary: '/p/src/pager.ts', input: {}, diffs: [{ ...small, hunks: [{ lines: small.hunks[0]!.lines }] }] },
  ]
  const snapshot = (more: ChatEntry[]) =>
    reduce(initialState, {
      type: 'snapshot',
      chats: [{ id: 'c1', name: 'demo', folders: [], files: [], engine: 'fake', archived: false, createdAt: at, status: 'idle', entries: [...entries, ...more], draft: '', queue: [] }],
    } as never).chats[0]!.items.find((i) => i.kind === 'tool')
  expect(snapshot([])).toMatchObject({ diffs: [{ hunks: [{ lines: small.hunks[0]!.lines }] }] })
  expect(snapshot([{ at, type: 'tool.completed', toolId: 't1', output: 'ok', isError: false, diffs: [numbered] }])).toMatchObject({ diffs: [numbered] })
  // A result without diffs keeps the start's.
  expect(snapshot([{ at, type: 'tool.completed', toolId: 't1', output: 'ok', isError: false }])).toMatchObject({ diffs: [{ path: small.path }] })
})

describe("an edit step's diff", () => {
  let root: Root
  let container: HTMLElement
  beforeEach(() => {
    container = document.body.appendChild(document.createElement('div'))
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const chat = { id: 'c1', name: 'demo', items: [] } as unknown as ChatView
  const render = (item: Item) =>
    act(() =>
      root.render(
        <LazyMotion features={domAnimation}>
          <MotionConfig reducedMotion="always">
            <Tooltip.Provider>
              <ItemView item={item} chat={chat} connected send={() => {}} chatName={(id) => id} />
            </Tooltip.Provider>
          </MotionConfig>
        </LazyMotion>,
      ),
    )
  let n = 0
  const edit = (diffs: EditDiff[], state: Extract<Item, { kind: 'tool' }>['state'] = 'done'): Item => ({
    kind: 'tool',
    toolId: `e${++n}`,
    name: 'Edit',
    toolKind: 'edit',
    summary: diffs[0]!.path,
    path: diffs[0]!.path,
    input: {},
    state,
    output: 'The file has been updated.',
    diffs,
  })
  const shownLines = () => [...container.querySelectorAll('[data-edit-diff] [role="listitem"]')]
  const foldButton = () => container.querySelector<HTMLButtonElement>('[data-diff-fold]')

  test('shows the removed and added lines under the row, numbered, with +N −M in the row', () => {
    render(edit([small]))
    const row = container.querySelector('button[aria-expanded]')!
    expect(row.querySelector('[data-diff-counts]')?.textContent).toContain('+1 −1')
    expect(shownLines().map((l) => [l.getAttribute('data-kind'), l.textContent])).toEqual([
      ['context', '40 function next() {'],
      ['del', '41−Removed:   return page + 1'],
      ['add', '41+Added:   return Math.min(page + 1, last)'],
      ['context', '42 }'],
    ])
    // One file, named by the row already: no second path over the diff, and no Show all for four lines.
    expect(container.querySelector('[data-edit-diff] .font-mono.text-faint')).toBeNull()
    expect(foldButton()).toBeNull()
  })

  test('scrolls sideways inside its own well and never wraps a line', () => {
    render(edit([small]))
    expect(container.querySelector('[data-diff-lines]')?.className).toContain('overflow-x-auto')
    expect(container.querySelector('[data-diff-body]')?.className).toContain('whitespace-pre')
  })

  test(`folds past ${DIFF_PREVIEW_LINES} lines, with Show all N lines, and opens and closes`, () => {
    render(edit([added('/p/a.md', 20)]))
    expect(shownLines()).toHaveLength(DIFF_PREVIEW_LINES)
    expect(foldButton()?.textContent).toBe('Show all 20 lines')
    expect(foldButton()?.getAttribute('aria-expanded')).toBe('false')
    act(() => foldButton()!.click())
    expect(shownLines()).toHaveLength(20)
    expect(foldButton()?.textContent).toBe('Show less')
    act(() => foldButton()!.click())
    expect(shownLines()).toHaveLength(DIFF_PREVIEW_LINES)
  })

  test('shows a diff only a line or two past the fold whole, as hiding them saves nothing', () => {
    render(edit([added('/p/a.md', DIFF_PREVIEW_LINES + 2)]))
    expect(shownLines()).toHaveLength(DIFF_PREVIEW_LINES + 2)
    expect(foldButton()).toBeNull()
  })

  test(`draws at most ${DIFF_DRAW_LINES} lines of a huge edit, opened, and counts the rest`, () => {
    render(edit([added('/p/big.json', 1000, 4000)]))
    expect(container.querySelector('[data-diff-counts]')?.textContent).toContain('+5000')
    expect(foldButton()?.textContent).toBe(`Show first ${DIFF_DRAW_LINES} of 5,000 lines`)
    act(() => foldButton()!.click())
    expect(shownLines()).toHaveLength(DIFF_DRAW_LINES)
    expect(container.querySelector('[data-diff-unshown]')?.textContent).toBe('4,600 more lines not shown')
  })

  test('names each file with its counts when a step changed several', () => {
    render(edit([small, added('/p/src/new.ts', 2)]))
    const files = [...container.querySelectorAll('[data-edit-diff]')]
    expect(files.map((f) => f.getAttribute('data-edit-diff'))).toEqual(['/p/src/pager.ts', '/p/src/new.ts'])
    expect(files[1]!.textContent).toContain('New file')
    expect(container.querySelector('button[aria-expanded] [data-diff-counts]')?.textContent).toContain('+3 −1')
  })

  test('shows none for an edit that failed, was denied or was stopped: it changed nothing', () => {
    for (const state of ['error', 'stopped'] as const) {
      render(edit([small], state))
      expect(container.querySelector('[data-edit-diffs]')).toBeNull()
      expect(container.querySelector('[data-diff-counts]')).toBeNull()
    }
    // Still waiting for a yes, it shows what it would change.
    render(edit([small], 'waiting'))
    expect(container.querySelector('[data-edit-diffs]')).not.toBeNull()
  })

  test("draws plain until the syntax colours load, then colours the code, marking the words that changed", async () => {
    render(edit([small]))
    const added = () => shownLines()[2]!
    expect(added().querySelector('[class*="tok-"]')).toBeNull()
    await act(() => loadColours())
    render(edit([small]))
    expect(added().querySelector('[class*="tok-"]')).not.toBeNull()
    const changed = [...added().querySelectorAll('[data-changed]')].map((piece) => piece.textContent).join('')
    expect(changed).toContain('Math.min(')
    expect(changed).toContain(', last)')
  })
})
