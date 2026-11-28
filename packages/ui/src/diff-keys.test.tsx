// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import { Tooltip } from 'radix-ui'
import { ExtensionViewer } from './extension-view.tsx'
import { headerText } from './diff-view.tsx'

// R15: reviewing a diff from the keyboard. The diff is one tab stop; ↑ and ↓ move between lines, Shift takes a range,
// C or Enter starts a comment, Esc backs out one step. git's headers fold to one plain line, and a long diff pages in.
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

// Lines 0-3 are headers, 4 the hunk; 5-8 take comments.
const DIFF = ['diff --git a/a.txt b/a.txt', 'index 1..2 100644', '--- a/a.txt', '+++ b/a.txt', '@@ -1,3 +1,3 @@', ' one', '-two', '+TWO', ' three'].join('\n')
const node = (key = 'k'): ExtensionView => ({ type: 'diff', key, text: DIFF, comment: 'comment', remove: 'uncomment' })

const line = (i: number) => host.querySelector(`[data-line="${i}"]`) as HTMLElement
const press = (el: Element, key: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  act(() => {
    el.dispatchEvent(event)
  })
  return event
}
const type = (box: HTMLTextAreaElement, text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, text)
    box.dispatchEvent(new Event('input', { bubbles: true }))
  })

test('the diff is one tab stop, and ↑ and ↓ move between the lines that take comments', () => {
  draw(node())
  const stops = [...host.querySelectorAll('[data-line][tabindex="0"]')]
  expect(stops.map((s) => s.getAttribute('data-line'))).toEqual(['5'])
  expect(line(5).getAttribute('aria-label')).toBe('line 1: one')
  expect(line(6).getAttribute('aria-label')).toBe('removed line 2: two')
  line(5).focus()
  press(line(5), 'ArrowDown')
  expect(document.activeElement).toBe(line(6))
  expect(line(6).tabIndex).toBe(0)
  expect(line(5).tabIndex).toBe(-1)
  press(line(6), 'End')
  expect(document.activeElement).toBe(line(8))
  press(line(8), 'ArrowDown')
  expect(document.activeElement).toBe(line(8))
  press(line(8), 'Home')
  expect(document.activeElement).toBe(line(5))
  // Up from the first line stays there: the hunk header takes no comment.
  press(line(5), 'ArrowUp')
  expect(document.activeElement).toBe(line(5))
})

test('C starts a comment on the line, and Esc cancels it without closing the popup, back on the line', () => {
  const acted: ExtensionAction[] = []
  draw(node(), acted)
  line(6).focus()
  press(line(6), 'c')
  const box = host.querySelector('textarea')!
  expect(document.activeElement).toBe(box)
  expect(box.getAttribute('aria-label')).toBe('Comment on this line')
  const esc = press(box, 'Escape')
  // Marked, so the popup around it doesn't close too.
  expect(esc.defaultPrevented).toBe(true)
  expect(host.querySelector('textarea')).toBeNull()
  expect(document.activeElement).toBe(line(6))
  // Enter starts one too, and ⌘Enter saves it.
  press(line(6), 'Enter')
  type(host.querySelector('textarea')!, 'Keep lower case')
  press(host.querySelector('textarea')!, 'Enter', { metaKey: true })
  expect(acted).toEqual([{ name: 'comment', value: { start: 6, end: 6, text: 'Keep lower case' } }])
  expect(document.activeElement).toBe(line(6))
})

test('Shift+↓ takes a range, C comments on all of it, and Esc drops a range first', () => {
  const acted: ExtensionAction[] = []
  draw(node(), acted)
  line(5).focus()
  press(line(5), 'ArrowDown', { shiftKey: true })
  press(line(6), 'ArrowDown', { shiftKey: true })
  expect(document.activeElement).toBe(line(7))
  expect([5, 6, 7, 8].map((i) => line(i).className.includes('outline-accent/50'))).toEqual([true, true, true, false])
  // Esc drops the range and is marked, so a popup stays open.
  expect(press(line(7), 'Escape').defaultPrevented).toBe(true)
  expect(line(5).className).not.toContain('outline-accent/50')
  // With no range, Esc is left for the popup.
  expect(press(line(7), 'Escape').defaultPrevented).toBe(false)

  press(line(7), 'ArrowUp', { shiftKey: true })
  press(line(6), 'ArrowUp', { shiftKey: true })
  press(line(5), 'C')
  const box = host.querySelector('textarea')!
  expect(box.getAttribute('aria-label')).toBe('Comment on these lines')
  type(box, 'Both')
  act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Save')!.click())
  expect(acted).toEqual([{ name: 'comment', value: { start: 5, end: 7, text: 'Both' } }])
})

test("a line's gutter + names what it comments on, shows on hover and focus, and starts a comment", () => {
  draw(node())
  const plus = line(7).querySelector('[data-comment-plus]') as HTMLButtonElement
  expect(plus.getAttribute('aria-label')).toBe('Comment on added line 2')
  expect(plus.className).toContain('group-hover/line:opacity-100')
  expect(plus.className).toContain('group-focus/line:opacity-100')
  // At least 24 px, and out of the tab order: the line is the stop.
  expect(plus.className).toContain('size-24')
  expect(plus.tabIndex).toBe(-1)
  expect(line(4).querySelector('[data-comment-plus]')).toBeNull()
  act(() => plus.click())
  expect(host.querySelector('textarea')!.closest('[role=listitem]')!.querySelector('[data-line]')!.getAttribute('data-line')).toBe('7')
})

test('a diff without a comment action has no tab stops and no +', () => {
  draw({ type: 'diff', key: 'ro', text: DIFF })
  expect(host.querySelector('[data-line][tabindex]')).toBeNull()
  expect(host.querySelector('[data-comment-plus]')).toBeNull()
})

test("git's header lines fold into one plain line per file, saying only what matters", () => {
  draw(node())
  expect(host.textContent).not.toContain('diff --git')
  expect(host.textContent).not.toContain('index 1..2')
  expect(host.querySelector('[data-header]')).toBeNull()
  expect(headerText(['diff --git a/old.txt b/new.txt', 'similarity index 90%', 'rename from old.txt', 'rename to new.txt'])).toBe('Renamed from old.txt')
  expect(headerText(['diff --git a/x b/x', 'new file mode 100644', '--- /dev/null', '+++ b/x'])).toBe('New file')
  expect(headerText(['diff --git a/x b/x', 'old mode 100644', 'new mode 100755'])).toBe('Mode changed from 100644 to 100755')
  expect(headerText(['diff --git a/x.png b/x.png', 'Binary files a/x.png and b/x.png differ'])).toBe('Binary file: no text diff')
  // Two files in one diff each get a line with their name.
  const two = `${DIFF}\ndiff --git a/b.txt b/b.txt\nnew file mode 100644\n--- /dev/null\n+++ b/b.txt\n@@ -0,0 +1 @@\n+bee`
  draw({ type: 'diff', key: 'two', text: two, comment: 'comment' })
  expect([...host.querySelectorAll('[data-header]')].map((h) => h.textContent)).toEqual(['a.txt', 'b.txt · New file'])
})

test('a long diff shows a page, says how much, and Show more pages in the rest', () => {
  const body = Array.from({ length: 1200 }, (_, i) => `+line ${i + 1}`)
  const text = ['diff --git a/a.txt b/a.txt', '--- /dev/null', '+++ b/a.txt', '@@ -0,0 +1,1200 @@', ...body].join('\n')
  draw({ type: 'diff', key: 'long', text, comment: 'comment', maxLines: 800 })
  expect(host.querySelector('[data-diff-more]')!.textContent).toContain('Showing 800 of 1,200 lines')
  // Headers aren't counted: 4 of them, then 800 lines.
  expect(line(803)).not.toBeNull()
  expect(line(804)).toBeNull()
  act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show more')!.click())
  expect(line(1203)).not.toBeNull()
  expect(host.querySelector('[data-diff-more]')).toBeNull()
  // A comment further down than a page shows its lines rather than hiding them.
  draw({ type: 'diff', key: 'long2', text, comment: 'comment', maxLines: 800, comments: [{ id: 'c', text: 'Far', start: 1000, end: 1000 }] })
  expect(host.querySelector('[data-comment="c"]')).not.toBeNull()
  expect(host.querySelector('[data-diff-more]')!.textContent).toContain('Showing 997 of 1,200 lines')
})
