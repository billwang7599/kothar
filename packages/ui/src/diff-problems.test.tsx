// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import { Tooltip } from 'radix-ui'
import { setToastSink, type ToastRequest } from './controls.tsx'
import { resetDiffViewForTests } from './diff-view.tsx'
import { ExtensionViewer } from './extension-view.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
let toasts: ToastRequest[]
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  toasts = []
  setToastSink((t) => toasts.push(t))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setToastSink(undefined)
  resetDiffViewForTests()
})

const draw = (view: ExtensionView, acted: ExtensionAction[] = []) =>
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer view={view} act={(a) => acted.push(a)} extension="git" />
      </Tooltip.Provider>,
    ),
  )

// A change at line 2 and one at line 60 of a 70-line file: lines 6-56 fold, and 64-70.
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

type Annotation = NonNullable<Extract<ExtensionView, { type: 'diff' }>['annotations']>[number]
const annotations: Annotation[] = [
  { line: 2, column: 1, severity: 'error', message: 'Type mismatch', source: 'tsc', rule: 'TS2322', id: '0' },
  { line: 30, severity: 'warning', message: 'Unused value', source: 'ESLint', rule: 'no-unused-vars', id: '1' },
  { line: 60, severity: 'info', message: 'Could be const', source: 'Biome', id: '2' },
  { line: 200, severity: 'error', message: 'Far away', source: 'tsc', id: '3' },
]
const diff = (over: Partial<Extract<ExtensionView, { type: 'diff' }>> = {}): ExtensionView => ({
  type: 'diff',
  key: 'long',
  text: LONG,
  comment: 'comment',
  remove: 'uncomment',
  open: 'edit',
  annotations,
  annotationButton: { label: 'Comment', action: 'problem-comment' },
  jump: 'jump',
  ...over,
})

const problems = () => [...host.querySelectorAll<HTMLElement>('[data-problem]')]
const press = (el: Element, key: string, shiftKey = false) =>
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }))
  })

test('a problem on a shown line sits under it, with its severity as an icon and a word, the tool and the rule', () => {
  draw(diff())
  const first = problems().find((p) => p.dataset.problem === '0')!
  expect(first.previousElementSibling?.textContent).toContain('LINE 2')
  expect(first.textContent).toContain('⊗')
  expect(first.textContent).toContain('Error')
  expect(first.textContent).toContain('Type mismatch')
  expect(first.textContent).toContain('tsc · TS2322')
  expect(first.getAttribute('aria-label')).toBe('Error: Type mismatch (tsc TS2322)')
  const info = problems().find((p) => p.dataset.problem === '2')!
  expect(info.textContent).toContain('Info')
})

test('a fold counts the problems inside it, and a problem off the diff is listed under it by line', () => {
  draw(diff())
  const fold = host.querySelector<HTMLButtonElement>('[data-fold]')!
  expect(fold.textContent).toContain('unchanged lines · 1 problem')
  expect(fold.getAttribute('aria-label')).toMatch(/· 1 problem$/)
  expect(problems().some((p) => p.dataset.problem === '1')).toBe(false)
  const list = host.querySelector('[data-problems-elsewhere]')!
  expect(list.textContent).toContain('On other lines of this file')
  expect(list.textContent).toContain('Line 200')
  expect(list.textContent).toContain('Far away')
})

test('a problem’s line button opens the file there, and its Comment sends its id', () => {
  const acted: ExtensionAction[] = []
  draw(diff(), acted)
  const far = host.querySelector('[data-problems-elsewhere] [data-problem="3"]')!
  act(() => [...far.querySelectorAll('button')].find((b) => b.textContent === 'Line 200')!.click())
  expect(acted.at(-1)).toEqual({ name: 'edit', value: { line: 200 } })
  act(() => [...far.querySelectorAll('button')].find((b) => b.textContent === 'Comment')!.click())
  expect(acted.at(-1)).toEqual({ name: 'problem-comment', value: '3' })
})

test('N moves to the next problem, opening a fold on the way; Shift+N goes back; past the last it asks for the next file', () => {
  const acted: ExtensionAction[] = []
  draw(diff(), acted)
  const box = host.querySelector('[data-diff]')!
  press(box, 'n')
  expect(document.activeElement?.getAttribute('data-problem')).toBe('0')
  press(document.activeElement!, 'n')
  expect(document.activeElement?.getAttribute('data-problem')).toBe('1')
  expect(host.querySelector('[data-fold]')?.textContent ?? '').not.toContain('1 problem')
  press(document.activeElement!, 'n')
  expect(document.activeElement?.getAttribute('data-problem')).toBe('2')
  press(document.activeElement!, 'N', true)
  expect(document.activeElement?.getAttribute('data-problem')).toBe('1')
  press(document.activeElement!, 'n')
  press(document.activeElement!, 'n')
  expect(document.activeElement?.getAttribute('data-problem')).toBe('3')
  press(document.activeElement!, 'n')
  expect(acted.at(-1)).toEqual({ name: 'jump', value: { by: 1 } })
})

test('the next file’s diff starts on its first problem after N ran past the last', () => {
  const acted: ExtensionAction[] = []
  draw(diff({ annotations: [annotations[0]!] }), acted)
  press(host.querySelector('[data-diff]')!, 'n')
  press(document.activeElement!, 'n')
  expect(acted.at(-1)).toEqual({ name: 'jump', value: { by: 1 } })
  draw(diff({ key: 'other', annotations: [annotations[2]!, annotations[3]!] }), acted)
  expect(document.activeElement?.getAttribute('data-problem')).toBe('0')
})

test('N doesn’t move while typing a comment', () => {
  draw(diff())
  const line = [...host.querySelectorAll<HTMLElement>('[data-line]')].find((l) => l.textContent?.includes('LINE 2'))!
  act(() => line.click())
  const box = host.querySelector('textarea')!
  press(box, 'n')
  expect(document.activeElement).toBe(box)
})

test('deleting a comment offers Undo, which sends it back as an edit of its id', () => {
  const acted: ExtensionAction[] = []
  draw(diff({ annotations: [], comments: [{ id: 'c1', text: 'Rename this', start: 6, end: 6 }] }), acted)
  const del = [...host.querySelectorAll('[data-comment="c1"] button')].find((b) => b.textContent === 'Delete')!
  act(() => (del as HTMLButtonElement).click())
  expect(acted.at(-1)).toEqual({ name: 'uncomment', value: 'c1' })
  expect(toasts.at(-1)?.message).toBe('Comment deleted')
  act(() => toasts.at(-1)!.action!.run())
  expect(acted.at(-1)).toEqual({ name: 'comment', value: { id: 'c1', text: 'Rename this' } })
})
