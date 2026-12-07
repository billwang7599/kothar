// @vitest-environment jsdom
// Naming in place: the field a message action opens after marking a message (a new bookmark's name), and a list row
// renamed where it is. Both keep their keys to themselves and never block the mark.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import type { ClientMessage, MessageActionInfo } from '@kothar/core/shared'
import { Tooltip } from 'radix-ui'
import { MessageActions, receiveNaming } from './chat/message-actions.tsx'
import { ExtensionViewer } from './extension-view.tsx'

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

const press = (el: Element, key: string, init: KeyboardEventInit = {}) =>
  act(() => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })))
const type = (input: HTMLInputElement, text: string) => {
  input.value = text
}

const marked: MessageActionInfo = { extension: 'bookmarks', id: 'bookmark', label: 'Bookmark', activeLabel: 'Remove bookmark', icon: 'bookmark', kinds: ['user', 'work', 'talk'], marked: [7] }
const naming = { type: 'extension.message.naming' as const, chatId: 'c1', extension: 'bookmarks', action: 'bookmark', entry: 7, label: 'Bookmark name', placeholder: 'How do I deploy?' }

function drawMark(sent: ClientMessage[]) {
  act(() =>
    root.render(
      <Tooltip.Provider>
        <MessageActions actions={[marked]} chatId="c1" entry={7} kind="talk" connected send={(m) => sent.push(m)} only="marked" />
      </Tooltip.Provider>,
    ),
  )
}

test('bookmarking opens a focused name field with the words the row says greyed in it; Enter saves what was typed', () => {
  const sent: ClientMessage[] = []
  drawMark(sent)
  expect(host.querySelector('[data-message-naming]')).toBeNull()
  act(() => receiveNaming(naming))
  const field = host.querySelector<HTMLInputElement>('[data-message-naming]')!
  expect(field).not.toBeNull()
  expect(document.activeElement).toBe(field)
  expect(field.placeholder).toBe('How do I deploy?')
  expect(field.getAttribute('aria-label')).toBe('Bookmark name')
  type(field, '  Deploy steps ')
  press(field, 'Enter')
  expect(sent).toEqual([{ type: 'extension.message.name', chatId: 'c1', extension: 'bookmarks', action: 'bookmark', entry: 7, text: 'Deploy steps' }])
  expect(host.querySelector('[data-message-naming]')).toBeNull()
  // The bookmark itself stays marked: naming never takes it away.
  expect(host.querySelector('[data-marked]')).not.toBeNull()
})

test('Esc, or Enter with nothing typed, closes the field and keeps the words the row says', () => {
  const sent: ClientMessage[] = []
  drawMark(sent)
  act(() => receiveNaming(naming))
  const field = host.querySelector<HTMLInputElement>('[data-message-naming]')!
  type(field, 'half a name')
  press(field, 'Escape')
  expect(host.querySelector('[data-message-naming]')).toBeNull()
  act(() => receiveNaming(naming))
  press(host.querySelector('[data-message-naming]')!, 'Enter')
  expect(host.querySelector('[data-message-naming]')).toBeNull()
  expect(sent).toEqual([])
})

test('the field opens only beside the message it was offered for', () => {
  drawMark([])
  act(() => receiveNaming({ ...naming, entry: 8 }))
  expect(host.querySelector('[data-message-naming]')).toBeNull()
  act(() => receiveNaming({ ...naming, chatId: 'other' }))
  expect(host.querySelector('[data-message-naming]')).toBeNull()
})

const list = (rename?: string): ExtensionView => ({
  type: 'list',
  label: 'Bookmarks',
  reorder: 'reorder',
  ...(rename && { rename }),
  items: [
    { key: 'e1', label: 'Deploy steps', detail: '3:12 PM', oneLine: true, action: { name: 'go', value: 1 }, rename: { value: 'Deploy steps', placeholder: 'How do I deploy?' } },
    { key: 'e2', label: 'Or push a tag.', detail: '3:20 PM', oneLine: true, action: { name: 'go', value: 2 }, rename: { value: '', placeholder: 'Or push a tag.' } },
  ],
})

function drawList(view: ExtensionView, acted: ExtensionAction[]) {
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer view={view} act={(a) => acted.push(a)} />
      </Tooltip.Provider>,
    ),
  )
}
const rowOf = (text: string) => [...host.querySelectorAll<HTMLButtonElement>('button[data-row]')].find((b) => b.textContent?.includes(text))!

test('F2 on a row renames it in place; Enter sends the new name, and its keys never move or open the row', () => {
  const acted: ExtensionAction[] = []
  drawList(list('rename'), acted)
  const row = rowOf('Deploy steps')
  row.focus()
  press(row, 'F2')
  const field = host.querySelector<HTMLInputElement>('[data-row-rename] input')!
  expect(document.activeElement).toBe(field)
  expect(field.value).toBe('Deploy steps')
  expect(field.placeholder).toBe('How do I deploy?')
  // The time stays on the right while renaming.
  expect(host.querySelector('[data-row-rename] [data-detail]')!.textContent).toBe('3:12 PM')
  press(field, 'ArrowDown', { altKey: true })
  press(field, 'ArrowUp')
  type(field, 'Shipping ')
  press(field, 'Enter')
  expect(acted).toEqual([{ name: 'rename', value: { key: 'e1', text: 'Shipping' } }])
  expect(host.querySelector('[data-row-rename]')).toBeNull()
  expect(document.activeElement).toBe(rowOf('Deploy steps'))
})

test('a double-click renames too; Esc puts the row back unchanged and sends nothing', () => {
  const acted: ExtensionAction[] = []
  drawList(list('rename'), acted)
  act(() => rowOf('Or push a tag.').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
  const field = host.querySelector<HTMLInputElement>('[data-row-rename] input')!
  expect(field.value).toBe('')
  type(field, 'something')
  press(field, 'Escape')
  expect(host.querySelector('[data-row-rename]')).toBeNull()
  expect(acted).toEqual([])
})

test('a list without rename never opens a field', () => {
  drawList(list(), [])
  const row = rowOf('Deploy steps')
  row.focus()
  press(row, 'F2')
  act(() => row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
  expect(host.querySelector('[data-row-rename]')).toBeNull()
})
