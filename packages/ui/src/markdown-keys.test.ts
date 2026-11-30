// @vitest-environment jsdom
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, expect, test } from 'vitest'
import { insertLink, toggleMark, toggleTaskLines } from './markdown-keys.ts'

const views: EditorView[] = []
afterEach(() => views.splice(0).forEach((v) => v.destroy()))

// An editor holding text, with [from, to) selected (a cursor when to is left out).
function editor(text: string, from: number, to = from) {
  const view = new EditorView({ state: EditorState.create({ doc: text, selection: EditorSelection.single(from, to), extensions: EditorState.allowMultipleSelections.of(true) }) })
  views.push(view)
  return view
}
const result = (view: EditorView) => ({ text: view.state.doc.toString(), from: view.state.selection.main.from, to: view.state.selection.main.to })

test('⌘B wraps the selection in ** and takes it off again, from around or inside', () => {
  const v = editor('ship it', 0, 4)
  toggleMark(v, '**')
  expect(result(v)).toEqual({ text: '**ship** it', from: 2, to: 6 })
  toggleMark(v, '**')
  expect(result(v)).toEqual({ text: 'ship it', from: 0, to: 4 })
  const inside = editor('**ship** it', 0, 8)
  toggleMark(inside, '**')
  expect(result(inside)).toEqual({ text: 'ship it', from: 0, to: 4 })
})

test('⌘B on nothing selected puts the cursor between a new pair', () => {
  const v = editor('a ', 2)
  toggleMark(v, '**')
  expect(result(v)).toEqual({ text: 'a ****', from: 4, to: 4 })
})

test('⌘I inside bold adds italics rather than taking a * off the bold', () => {
  const v = editor('**ship**', 2, 6)
  toggleMark(v, '*')
  expect(result(v).text).toBe('***ship***')
  toggleMark(v, '*')
  expect(result(v).text).toBe('**ship**')
})

test('⌘E wraps in backticks and formats every selection at once', () => {
  const v = editor('npm test and npm ci', 0, 8)
  v.dispatch({ selection: EditorSelection.create([EditorSelection.range(0, 8), EditorSelection.range(13, 19)]) })
  toggleMark(v, '`')
  expect(result(v).text).toBe('`npm test` and `npm ci`')
})

test('⌘K makes words a link with the cursor in the URL, and a URL a link with the cursor in the text', () => {
  const words = editor('see the docs', 4, 12)
  insertLink(words)
  expect(result(words)).toEqual({ text: 'see [the docs]()', from: 15, to: 15 })
  const url = editor('https://kothar.sh', 0, 17)
  insertLink(url)
  expect(result(url)).toEqual({ text: '[](https://kothar.sh)', from: 1, to: 1 })
  const empty = editor('', 0)
  insertLink(empty)
  expect(result(empty)).toEqual({ text: '[]()', from: 1, to: 1 })
})

test('⌘↩ ticks and unticks a task, makes a list item or a line a task, keeping its indent', () => {
  const tick = (text: string, at = 0) => {
    const v = editor(text, at)
    toggleTaskLines(v)
    return v.state.doc.toString()
  }
  expect(tick('- [ ] coupons')).toBe('- [x] coupons')
  expect(tick('  - [x] coupons')).toBe('  - [ ] coupons')
  expect(tick('* coupons')).toBe('* [ ] coupons')
  expect(tick('3. coupons')).toBe('- [ ] coupons')
  expect(tick('  coupons')).toBe('  - [ ] coupons')
  expect(tick('')).toBe('- [ ] ')
})

test('⌘↩ over several lines toggles each and skips blank ones', () => {
  const v = editor('- [ ] one\n\ntwo', 0, 14)
  toggleTaskLines(v)
  expect(v.state.doc.toString()).toBe('- [x] one\n\n- [ ] two')
})
