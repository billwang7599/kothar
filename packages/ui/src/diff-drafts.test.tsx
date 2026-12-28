// @vitest-environment jsdom
// What's typed in a review comment is never lost by accident: Esc closes the box and keeps the words on their line,
// Cancel drops them with an Undo, and neither ever sends anything.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ExtensionAction, ExtensionDiffComment, ExtensionView } from '@kothar/extension-api'
import { Tooltip } from 'radix-ui'
import { setToastSink, type ToastRequest } from './controls.tsx'
import { resetDiffViewForTests } from './diff-view.tsx'
import { ExtensionViewer } from './extension-view.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
let acted: ExtensionAction[]
let toasts: ToastRequest[]
beforeEach(() => {
  resetDiffViewForTests()
  acted = []
  toasts = []
  setToastSink((toast) => void toasts.push(toast))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setToastSink()
})

// Lines 0-3 are headers, 4 the hunk; 5-8 take comments.
const DIFF = ['diff --git a/a.txt b/a.txt', 'index 1..2 100644', '--- a/a.txt', '+++ b/a.txt', '@@ -1,3 +1,3 @@', ' one', '-two', '+TWO', ' three'].join('\n')
const draw = (comments?: ExtensionDiffComment[], key = 'k') => {
  const view: ExtensionView = { type: 'diff', key, text: DIFF, comment: 'comment', remove: 'uncomment', ...(comments && { comments }) }
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer view={view} act={(a) => acted.push(a)} extension="git" />
      </Tooltip.Provider>,
    ),
  )
}
const reopen = () => {
  act(() => root.unmount())
  root = createRoot(host)
}

const line = (i: number) => host.querySelector<HTMLElement>(`[data-line="${i}"]`)!
const box = () => host.querySelector('textarea')
const waiting = () => [...host.querySelectorAll<HTMLElement>('[data-comment-kept]')]
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name)!
const press = (el: Element, key: string, init: KeyboardEventInit = {}) =>
  act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })))
const type = (text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), text)
    box()!.dispatchEvent(new Event('input', { bubbles: true }))
  })

test('Esc keeps a comment on its line, and opening the line again brings the words back; nothing is sent until Save', () => {
  draw()
  press(line(6), 'c')
  type('Keep lower case')
  press(box()!, 'Escape')
  expect(box()).toBeNull()
  expect(document.activeElement).toBe(line(6))
  expect(waiting().map((w) => w.textContent)).toEqual(['Not savedKeep lower case'])

  // Another line starts empty: the words stay where they were written.
  press(line(8), 'c')
  expect(box()!.value).toBe('')
  press(box()!, 'Escape')
  expect(waiting()).toHaveLength(1)

  press(line(6), 'c')
  expect(box()!.value).toBe('Keep lower case')
  expect(waiting()).toEqual([])
  expect(acted).toEqual([])
  press(box()!, 'Enter', { metaKey: true })
  expect(acted).toEqual([{ name: 'comment', value: { start: 6, end: 6, text: 'Keep lower case' } }])
  expect(waiting()).toEqual([])
  press(line(6), 'c')
  expect(box()!.value).toBe('')
})

test('two kept comments each come back on their own lines, a range whole, and one being written waits for the other', () => {
  draw()
  press(line(5), 'ArrowDown', { shiftKey: true })
  press(line(6), 'c')
  type('Both lines')
  press(box()!, 'Escape')
  press(line(8), 'c')
  type('And this one')
  // Straight to the first, with the second still open.
  act(() => waiting()[0]!.click())
  expect(box()!.value).toBe('Both lines')
  expect(box()!.getAttribute('aria-label')).toBe('Comment on these lines')
  expect(waiting().map((w) => w.textContent)).toEqual(['Not savedAnd this one'])
  act(() => button('Save').click())
  expect(acted).toEqual([{ name: 'comment', value: { start: 5, end: 6, text: 'Both lines' } }])
  press(line(8), 'Enter')
  expect(box()!.value).toBe('And this one')
})

test('a kept comment is still there after the popup closes and opens, and only in its own diff', () => {
  draw()
  press(line(7), 'c')
  type('Later')
  press(box()!, 'Escape')
  reopen()
  draw(undefined, 'other')
  expect(waiting()).toEqual([])
  draw()
  expect(waiting()).toHaveLength(1)
  expect(box()).toBeNull()
  expect(acted).toEqual([])
})

test('Cancel drops the words with an Undo that opens them again; an empty box just closes', () => {
  draw()
  press(line(6), 'c')
  act(() => button('Cancel').click())
  expect(toasts).toEqual([])
  press(line(6), 'c')
  type('A slip')
  act(() => button('Cancel').click())
  expect(box()).toBeNull()
  expect(waiting()).toEqual([])
  expect(toasts.map((t) => t.message)).toEqual(['Comment discarded'])
  act(() => toasts[0]!.action!.run())
  expect(box()!.value).toBe('A slip')
  expect(waiting()).toEqual([])
  expect(acted).toEqual([])
})

test('Undo with another comment open on the same line shows the one it brings back, and keeps the other', () => {
  draw()
  press(line(6), 'c')
  type('First')
  act(() => button('Cancel').click())
  press(line(6), 'c')
  type('Second')
  act(() => toasts[0]!.action!.run())
  expect(box()!.value).toBe('First')
  expect(waiting().map((w) => w.textContent)).toEqual(['Not savedSecond'])
})

test('Undo after the popup closed leaves the comment on its line', () => {
  draw()
  press(line(6), 'c')
  type('A slip')
  act(() => button('Cancel').click())
  reopen()
  act(() => toasts[0]!.action!.run())
  draw()
  expect(waiting().map((w) => w.textContent)).toEqual(['Not savedA slip'])
})

test('Esc while editing a comment keeps the edit unsaved beside it, and Cancel drops it with an Undo', () => {
  draw([{ id: 'c1', start: 6, end: 6, text: 'Old words' }])
  act(() => button('Edit').click())
  // Nothing changed, nothing kept. Esc works from the box's buttons too.
  press(button('Save'), 'Escape')
  expect(host.textContent).not.toContain('Edit not saved')
  act(() => button('Edit').click())
  type('New words')
  press(box()!, 'Escape')
  expect(host.querySelector('[data-comment]')!.textContent).toContain('Old words')
  expect(host.textContent).toContain('Edit not saved')
  act(() => button('Continue editing').click())
  expect(box()!.value).toBe('New words')
  act(() => button('Cancel').click())
  expect(host.textContent).not.toContain('Edit not saved')
  expect(toasts.map((t) => t.message)).toEqual(['Edit discarded'])
  act(() => toasts[0]!.action!.run())
  expect(acted).toEqual([])
  act(() => button('Continue editing').click())
  expect(box()!.value).toBe('New words')
  act(() => button('Save').click())
  expect(acted).toEqual([{ name: 'comment', value: { id: 'c1', text: 'New words' } }])
  expect(host.textContent).not.toContain('Edit not saved')
})
