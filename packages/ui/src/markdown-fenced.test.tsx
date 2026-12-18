// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { EditorSelection, Text } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { selectAll } from '@codemirror/commands'
import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import { Tooltip } from 'radix-ui'
import { ExtensionViewer } from './extension-view.tsx'
import { MarkdownEditor } from './markdown-editor.tsx'
import { fencedBody } from './markdown-editor-view.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
// The editor loads late (markdown-editor.tsx); these tests draw it with its code already in.
beforeAll(async () => void (await MarkdownEditor.late.start()))

// An editor in fenced mode holds one code block, as a Pseudocode sheet does, and keeps the cursor and the user's typing
// between its fences.

let root: Root
let host: HTMLDivElement
const sent: ExtensionAction[] = []
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  sent.length = 0
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const SHEET = '```python\ndef f():\n    pass\n```'

function mount(text: string, fenced = true) {
  const view: ExtensionView = { type: 'editor', key: 's1', text, change: 'save', fenced }
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer view={view} act={(action) => sent.push(action)} />
      </Tooltip.Provider>,
    ),
  )
  return EditorView.findFromDOM(host.querySelector('.cm-editor') as HTMLElement)!
}

// What a click below the text does: the pointer lands at the end of the document.
const clickBelow = (editor: EditorView) =>
  act(() => editor.dispatch({ selection: { anchor: editor.state.doc.length }, userEvent: 'select.pointer' }))
const type = (editor: EditorView, insert: string) =>
  act(() => editor.dispatch(editor.state.replaceSelection(insert), { userEvent: 'input.type' }))

test('the code between the fences: closed, unclosed, and none', () => {
  const at = (text: string) => {
    const body = fencedBody(Text.of(text.split('\n')))
    return body && text.slice(body.from, body.to)
  }
  expect(at(SHEET)).toBe('def f():\n    pass')
  expect(at('```js\n\n```')).toBe('')
  expect(at('~~~\nx\n~~~')).toBe('x')
  // Not closed yet: the code runs to the end.
  expect(at('```js\nlet a\n')).toBe('let a\n')
  // A ``` inside a ~~~ block doesn't close it.
  expect(at('~~~\nx\n```')).toBe('x\n```')
  expect(at('just text')).toBeNull()
  expect(at('```js\n```')).toBeNull()
})

test('clicking below a blank sheet puts the cursor inside the fence, and typing lands in the code', () => {
  const editor = mount('```js\n\n```')
  clickBelow(editor)
  expect(editor.state.selection.main.head).toBe('```js\n'.length)
  type(editor, 'let a = 1')
  expect(editor.state.doc.toString()).toBe('```js\nlet a = 1\n```')
})

test('clicking below a short sheet puts the cursor at the end of the code', () => {
  const editor = mount(SHEET)
  clickBelow(editor)
  expect(editor.state.selection.main.head).toBe(SHEET.length - '\n```'.length)
  type(editor, '\n    return 1')
  expect(editor.state.doc.toString()).toBe('```python\ndef f():\n    pass\n    return 1\n```')
})

test('Select all takes the code only, and typing over it keeps the fences', () => {
  const editor = mount(SHEET)
  act(() => void selectAll(editor))
  const range = editor.state.selection.main
  expect(editor.state.sliceDoc(range.from, range.to)).toBe('def f():\n    pass')
  type(editor, 'x')
  expect(editor.state.doc.toString()).toBe('```python\nx\n```')
})

test('typing that would reach a fence does nothing', () => {
  const editor = mount('```js\n\n```')
  const start = '```js\n'.length
  // Backspace at the code's start would join it to the opening fence; Delete at its end, to the closing one.
  act(() => editor.dispatch({ changes: { from: start - 1, to: start }, userEvent: 'delete.backward' }))
  act(() => editor.dispatch({ changes: { from: start, to: start + 1 }, userEvent: 'delete.forward' }))
  expect(editor.state.doc.toString()).toBe('```js\n\n```')
  // Text from outside (the extension's) still goes in as it is.
  act(() => editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: 'plain' } }))
  expect(editor.state.doc.toString()).toBe('plain')
})

test('a cursor set on a fence line moves into the code', () => {
  const editor = mount(SHEET)
  act(() => editor.dispatch({ selection: EditorSelection.single(0, 3) }))
  expect(editor.state.selection.main.from).toBe('```python\n'.length)
  expect(editor.state.selection.main.empty).toBe(true)
})

test('without fenced, or with a text that opens with no fence, the editor edits as usual', () => {
  let editor = mount('```js\n\n```', false)
  clickBelow(editor)
  expect(editor.state.selection.main.head).toBe(editor.state.doc.length)
  act(() => root.unmount())
  root = createRoot(host)
  editor = mount('some words')
  clickBelow(editor)
  expect(editor.state.selection.main.head).toBe('some words'.length)
})
