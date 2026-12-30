// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ExtensionView } from '@kothar/extension-api'
import type { ClientMessage } from '@kothar/core/shared'
import { EditorView } from '@codemirror/view'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ExtensionViewer } from './extension-view.tsx'
import { EDITOR_SAVE_MS } from './markdown-editor-view.tsx'
import { setUnsent, tellUnsent, UnsentInContext } from './unsent-text.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLDivElement
let sent: ClientMessage[]
beforeEach(() => {
  sent = []
  tellUnsent((message) => sent.push(message))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

// What the core was told, without what else was sent.
const told = () => sent.flatMap((m) => (m.type === 'extension.unsent' ? [m.unsent] : []))
const act_ = (action: unknown) => void sent.push(action as ClientMessage)
const draw = (view: ExtensionView | undefined, extension: string | undefined = 'notes') => act(() => root.render(view && <ExtensionViewer view={view} extension={extension} act={act_} />))
const form = (more: Partial<Extract<ExtensionView, { type: 'form' }>> = {}): ExtensionView => ({
  type: 'form',
  key: 'f',
  fields: [{ name: 'title', label: 'Title', value: 'Plan' }],
  submit: { label: 'Save', action: 'save' },
  ...more,
})
const type = (text: string) =>
  act(() => {
    const input = host.querySelector('input')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const submit = () => act(() => host.querySelector('form')!.requestSubmit())

test('a form says so from the first change until it’s back as it was', () => {
  draw(form())
  expect(told()).toEqual([])
  type('Plan B')
  type('Plan C')
  expect(told()).toEqual([true])
  type('Plan')
  expect(told()).toEqual([true, false])
})

test('a form’s text is the extension’s once submitted, and the user’s again if it answers with an error', () => {
  draw(form())
  type('Plan B')
  submit()
  expect(told()).toEqual([true, false])
  // Its action went first.
  expect(sent.findIndex((m) => (m as { name?: string }).name === 'save')).toBeLessThan(sent.findLastIndex((m) => m.type === 'extension.unsent'))
  draw(form({ error: 'That name is taken.' }))
  expect(told()).toEqual([true, false, true])
})

test('a form that goes away, or starts over, takes its text with it', () => {
  draw(form())
  type('Plan B')
  draw(form({ key: 'g' }))
  expect(told()).toEqual([true, false])
  type('Plan C')
  draw(undefined)
  expect(told()).toEqual([true, false, true, false])
})

test('an editor says so while the user types in it, pauses too, until they leave it and all of it is sent', async () => {
  draw({ type: 'editor', key: 'n', text: 'Hello', change: 'change' })
  await vi.waitFor(() => expect(host.querySelector('.cm-editor')).toBeTruthy())
  vi.useFakeTimers()
  const editor = EditorView.findFromDOM(host.querySelector('.cm-editor') as HTMLElement)!
  expect(told()).toEqual([])
  editor.focus()
  act(() => editor.dispatch({ changes: { from: 5, insert: ' there' } }))
  act(() => void vi.advanceTimersByTime(EDITOR_SAVE_MS))
  expect(sent).toContainEqual({ name: 'change', key: 'n', value: 'Hello there' })
  expect(told()).toEqual([true])
  act(() => editor.dispatch({ changes: { from: 11, insert: '!' } }))
  act(() => editor.contentDOM.blur())
  expect(told()).toEqual([true, false])
  expect(sent.at(-2)).toEqual({ name: 'change', key: 'n', value: 'Hello there!' })
})

test('an editor that closes sends its text first', async () => {
  draw({ type: 'editor', key: 'n', text: 'Hello', change: 'change' })
  await vi.waitFor(() => expect(host.querySelector('.cm-editor')).toBeTruthy())
  const editor = EditorView.findFromDOM(host.querySelector('.cm-editor') as HTMLElement)!
  act(() => editor.dispatch({ changes: { from: 5, insert: '!' } }))
  draw(undefined)
  expect(sent.slice(-2)).toEqual([
    { name: 'change', key: 'n', value: 'Hello!' },
    { type: 'extension.unsent', extensionId: 'notes', unsent: false },
  ])
})

test('says it once for all of an extension’s places, and all of it again once reconnected', () => {
  setUnsent('notes', 'a', true)
  setUnsent('notes', 'b', true)
  setUnsent('git', 'c', true)
  setUnsent('notes', 'a', false)
  expect(sent).toEqual([
    { type: 'extension.unsent', extensionId: 'notes', unsent: true },
    { type: 'extension.unsent', extensionId: 'git', unsent: true },
  ])
  const again: ClientMessage[] = []
  tellUnsent((message) => again.push(message))
  expect(again).toEqual(sent)
  setUnsent('notes', 'b', false)
  setUnsent('git', 'c', false)
  expect(again.slice(2)).toEqual([
    { type: 'extension.unsent', extensionId: 'notes', unsent: false },
    { type: 'extension.unsent', extensionId: 'git', unsent: false },
  ])
})

test('an extension’s part of its Settings page counts too', () => {
  act(() => root.render(<UnsentInContext value="git"><ExtensionViewer view={form()} act={act_} /></UnsentInContext>))
  type('x')
  expect(sent.at(-1)).toEqual({ type: 'extension.unsent', extensionId: 'git', unsent: true })
})
