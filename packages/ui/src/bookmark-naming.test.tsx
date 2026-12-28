// @vitest-environment jsdom
// Naming in place: the field a message action opens after marking a message (a new bookmark's name), and a list row
// renamed where it is. Both keep their keys to themselves and never block the mark.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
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
  expect(document.querySelector('[data-message-naming]')).toBeNull()
  act(() => receiveNaming(naming))
  const field = document.querySelector<HTMLInputElement>('[data-message-naming]')!
  expect(field).not.toBeNull()
  expect(document.activeElement).toBe(field)
  expect(field.placeholder).toBe('How do I deploy?')
  expect(field.getAttribute('aria-label')).toBe('Bookmark name')
  type(field, '  Deploy steps ')
  press(field, 'Enter')
  expect(sent).toEqual([{ type: 'extension.message.name', chatId: 'c1', extension: 'bookmarks', action: 'bookmark', entry: 7, text: 'Deploy steps' }])
  expect(document.querySelector('[data-message-naming]')).toBeNull()
  // The bookmark itself stays marked: naming never takes it away.
  expect(host.querySelector('[data-marked]')).not.toBeNull()
})

test('Esc, or Enter with nothing typed, closes the field and keeps the words the row says', () => {
  const sent: ClientMessage[] = []
  drawMark(sent)
  act(() => receiveNaming(naming))
  const field = document.querySelector<HTMLInputElement>('[data-message-naming]')!
  type(field, 'half a name')
  press(field, 'Escape')
  expect(document.querySelector('[data-message-naming]')).toBeNull()
  act(() => receiveNaming(naming))
  press(document.querySelector('[data-message-naming]')!, 'Enter')
  expect(document.querySelector('[data-message-naming]')).toBeNull()
  expect(sent).toEqual([])
})

test('the field opens only beside the message it was offered for', () => {
  drawMark([])
  act(() => receiveNaming({ ...naming, entry: 8 }))
  expect(document.querySelector('[data-message-naming]')).toBeNull()
  act(() => receiveNaming({ ...naming, chatId: 'other' }))
  expect(document.querySelector('[data-message-naming]')).toBeNull()
})

test('the field floats over the window: the message row gains nothing, its button stays, and focus goes back to it', async () => {
  drawMark([])
  const before = host.innerHTML
  const button = host.querySelector('[data-message-action]')
  act(() => receiveNaming(naming))
  const field = document.querySelector<HTMLInputElement>('[data-message-naming]')!
  expect(document.activeElement).toBe(field)
  expect(host.contains(field)).toBe(false)
  expect(host.innerHTML).toBe(before)
  expect(host.querySelector('[data-message-action]')).toBe(button)
  press(field, 'Enter')
  expect(document.querySelector('[data-message-naming]')).toBeNull()
  await vi.waitFor(() => expect(document.activeElement).toBe(button))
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

test('the pencil renames without jumping to the row; Esc puts the row back unchanged and sends nothing', () => {
  const acted: ExtensionAction[] = []
  drawList(list('rename'), acted)
  const pencil = host.querySelector<HTMLButtonElement>('button[aria-label="Rename Or push a tag."]')!
  // It sits over the time, in the row's own slot, so it takes no width; hidden until the row is pointed at or focused.
  expect(pencil.closest('[data-row-pencil]')).not.toBeNull()
  expect(pencil.className).toContain('opacity-0')
  expect(pencil.className).toContain('group-hover/listrow:opacity-100')
  act(() => pencil.click())
  const field = host.querySelector<HTMLInputElement>('[data-row-rename] input')!
  expect(document.activeElement).toBe(field)
  expect(field.value).toBe('')
  type(field, 'something')
  press(field, 'Escape')
  expect(host.querySelector('[data-row-rename]')).toBeNull()
  expect(acted).toEqual([])
})

test('the pencil opens the field and Enter saves it, with no jump first', () => {
  const acted: ExtensionAction[] = []
  drawList(list('rename'), acted)
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Rename Deploy steps"]')!.click())
  const field = host.querySelector<HTMLInputElement>('[data-row-rename] input')!
  type(field, 'Ship it')
  press(field, 'Enter')
  expect(acted).toEqual([{ name: 'rename', value: { key: 'e1', text: 'Ship it' } }])
})

test('Tab goes from a row to its pencil, which keyboard focus shows; the arrows still skip it', () => {
  drawList(list('rename'), [])
  const row = rowOf('Deploy steps')
  const pencil = host.querySelector<HTMLButtonElement>('button[aria-label="Rename Deploy steps"]')!
  // Next in the tab order after its row: a plain button, not taken out of it.
  const focusable = [...host.querySelectorAll<HTMLElement>('button:not([tabindex="-1"])')]
  expect(focusable[focusable.indexOf(row) + 1]).toBe(pencil)
  expect(pencil.className).toContain('focus-visible:opacity-100')
  expect(pencil.hasAttribute('data-row')).toBe(false)
  row.focus()
  press(row, 'ArrowDown')
  expect(document.activeElement).toBe(rowOf('Or push a tag.'))
})

test('a double-click no longer renames: a click jumps, so the second would open a field after the jump', () => {
  const acted: ExtensionAction[] = []
  drawList(list('rename'), acted)
  act(() => rowOf('Deploy steps').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
  expect(host.querySelector('[data-row-rename]')).toBeNull()
})

test('a right-click on a row offers Rename, which opens its field', async () => {
  drawList(list('rename'), [])
  const li = rowOf('Deploy steps').closest('li')!
  act(() => li.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })))
  const item = [...document.querySelectorAll<HTMLElement>('[data-row-menu] [role=menuitem]')].find((el) => el.textContent === 'Rename')!
  expect(item).toBeDefined()
  act(() => item.click())
  await act(async () => {})
  expect(host.querySelector('[data-row-rename] input')).not.toBeNull()
})

test('a list without rename never opens a field, and has no pencil', () => {
  drawList(list(), [])
  expect(host.querySelector('[data-row-pencil]')).toBeNull()
  const row = rowOf('Deploy steps')
  row.focus()
  press(row, 'F2')
  act(() => row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
  expect(host.querySelector('[data-row-rename]')).toBeNull()
})

// jsdom lays nothing out, so this holds the room by its classes: 22 px at the end of the row's first line, plus the row's
// own 6, clears the pencil (24 px, 2 from the end).
test('a row keeps room for its pencil wherever no time holds it, at rest too, so it never covers the title', () => {
  const rename = { value: '' }
  const items = [
    { key: 'bare', label: 'A long title about the design of a macOS app that keeps on going', rename },
    { key: 'arabic', label: 'ملاحظات حول صفحة الدفع الجديدة في المتجر الإلكتروني', rename },
    { key: 'detail', label: 'Edited note', detail: '3m', rename },
    { key: 'line', label: 'Bookmark', detail: '3m', oneLine: true, rename },
    { key: 'since', label: 'Running', since: Date.now(), rename },
    { key: 'fixed', label: 'Not mine to name' },
  ]
  drawList({ type: 'list', label: 'Notes', rename: 'rename', items }, [])
  const room = items.map(({ key }, i) => {
    const head = host.querySelectorAll('[data-row-head]')[i]!
    return [key, head.className.split(' ').filter((name) => name.endsWith('pr-22'))]
  })
  expect(Object.fromEntries(room)).toEqual({
    bare: ['pr-22'],
    arabic: ['pr-22'],
    // Its time goes under the title in a narrow list, and takes the room with it.
    detail: ['@max-[360px]:pr-22'],
    line: [],
    since: [],
    fixed: [],
  })
  // A short time ("3m") still reaches as far in as the pencil does.
  for (const time of host.querySelectorAll('[data-detail]')) expect(time.className.split(' ')).toContain('min-w-20')
})

test("a finger's square around the pencil ends where its row does, so a list never scrolls sideways", () => {
  const rule = readFileSync(join(import.meta.dirname, 'touch.css'), 'utf8').match(/\[data-row-pencil\] \.touch-hit::after \{\s*inset: ([^;]+);/)
  // The pencil is 2 px (right-2) from the row's end; the square is still 44 px wide.
  expect(rule?.[1]).toBe('calc(50% - 22px) -2px calc(50% - 22px) calc(100% - 42px)')
  drawList(list('rename'), [])
  expect(host.querySelector('[data-row-pencil]')!.className.split(' ')).toContain('right-2')
})
