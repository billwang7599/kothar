// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import { Tooltip } from 'radix-ui'
import { ExtensionViewer } from './extension-view.tsx'
import { diffLines, foldRuns, newLineAt } from './diff-view.tsx'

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

const draw = (view: ExtensionView, acted: ExtensionAction[] = []) =>
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer view={view} act={(a) => acted.push(a)} extension="git" />
      </Tooltip.Provider>,
    ),
  )

// A change at line 2 and one at line 60 of a 70-line file, with 25 lines of context: lines 6-56 fold, and 64-70.
const LONG = [
  'diff --git a/long.ts b/long.ts',
  '--- a/long.ts',
  '+++ b/long.ts',
  '@@ -1,70 +1,70 @@',
  ' line 1',
  '-line 2',
  '+LINE 2',
  ...Array.from({ length: 57 }, (_, k) => ` line ${k + 3}`),
  '-line 60',
  '+LINE 60',
  ...Array.from({ length: 10 }, (_, k) => ` line ${k + 61}`),
].join('\n')
const long = (over: Partial<Extract<ExtensionView, { type: 'diff' }>> = {}): ExtensionView => ({
  type: 'diff',
  key: 'long',
  text: LONG,
  comment: 'comment',
  open: 'edit',
  ...over,
})

const folds = () => [...host.querySelectorAll<HTMLButtonElement>('[data-fold]')]
const lineWith = (text: string) => [...host.querySelectorAll<HTMLElement>('[data-line]')].find((l) => l.textContent?.includes(text))
const press = (el: Element, key: string) =>
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })

test('long unchanged runs fold to one row, keeping three lines beside each change', () => {
  const lines = diffLines(LONG)
  const runs = foldRuns(lines, lines.length)
  expect([...runs].map(([from, to]) => [lines[from]!.new, lines[to]!.new])).toEqual([
    [6, 56],
    [64, 70],
  ])
  draw(long())
  expect(folds().map((f) => f.textContent)).toEqual(['⋯51 unchanged lines', '⋯7 unchanged lines'])
  expect(folds()[0]!.getAttribute('aria-label')).toBe('Show 51 unchanged lines, lines 6–56')
  expect(lineWith('line 5')).toBeDefined()
  expect(lineWith('line 30')).toBeUndefined()
  expect(lineWith('line 57')).toBeDefined()
})

test('a fold opens on click, and on Enter from the keyboard path', () => {
  draw(long())
  act(() => folds()[0]!.click())
  expect(lineWith('line 30')).toBeDefined()
  expect(folds()).toHaveLength(1)
  // ↓ from the last line before the second fold lands on it; Enter is the button's own click.
  const before = lineWith('line 63')!
  before.focus()
  press(before, 'ArrowDown')
  expect(document.activeElement).toBe(folds()[0])
  act(() => folds()[0]!.click())
  expect(folds()).toHaveLength(0)
  expect(lineWith('line 70')).toBeDefined()
})

test('a run holding a comment stays open', () => {
  const lines = diffLines(LONG)
  const at = lines.findIndex((l) => l.text === ' line 30')
  draw(long({ comments: [{ id: 'c1', text: 'Why?', start: at, end: at }] }))
  expect(folds()).toHaveLength(1)
  expect(lineWith('line 30')).toBeDefined()
})

test('a line number opens that line in the editor, as O does on the line', () => {
  const acted: ExtensionAction[] = []
  draw(long(), acted)
  const added = lineWith('LINE 60')!
  const number = added.querySelector<HTMLButtonElement>('[data-open-line]')!
  expect(number.getAttribute('aria-label')).toBe('Open line 60 in your editor (O)')
  act(() => number.click())
  expect(acted).toEqual([{ name: 'edit', value: { line: 60 } }])
  // A removed line opens where it was in the new file.
  const removed = lineWith('line 2')!
  removed.focus()
  press(removed, 'o')
  expect(acted.at(-1)).toEqual({ name: 'edit', value: { line: 2 } })
  // Clicking the number doesn't start a comment.
  expect(host.querySelector('[data-comment-box]')).toBeNull()
})

test('without open, numbers stay plain text', () => {
  draw(long({ open: undefined }))
  expect(host.querySelector('[data-open-line]')).toBeNull()
})

test('the comment + has its own column, so it never covers the line numbers', () => {
  draw(long())
  const row = lineWith('LINE 60')!
  const gutter = row.querySelector('[data-comment-gutter]')!
  expect(gutter.querySelector('[data-comment-plus]')).not.toBeNull()
  expect(gutter.nextElementSibling?.textContent).toBe('60')
  draw(long({ comment: undefined }))
  expect(host.querySelector('[data-comment-gutter]')).toBeNull()
})

test('newLineAt maps a removed line to the line after it', () => {
  const lines = diffLines(LONG)
  expect(newLineAt(lines, lines.findIndex((l) => l.text === '-line 60'))).toBe(60)
  expect(newLineAt(lines, lines.findIndex((l) => l.text === ' line 61'))).toBe(61)
})
