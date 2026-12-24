// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import { Tooltip } from 'radix-ui'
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

const draw = (view: ExtensionView, acted: ExtensionAction[] = []) =>
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer view={view} act={(a) => acted.push(a)} extension="git" />
      </Tooltip.Provider>,
    ),
  )

// Lines 0-3 are headers, 4 the hunk; 5-8 take comments, and 5 is the cursor until another line takes focus.
const DIFF = ['diff --git a/a.txt b/a.txt', 'index 1..2 100644', '--- a/a.txt', '+++ b/a.txt', '@@ -1,3 +1,3 @@', ' one', '-two', '+TWO', ' three'].join('\n')
const node: ExtensionView = { type: 'diff', key: 'k', text: DIFF, comment: 'comment', remove: 'uncomment', open: 'open' }

const line = (i: number) => host.querySelector(`[data-line="${i}"]`) as HTMLElement
const plusOf = (i: number) => line(i).querySelector<HTMLButtonElement>('[data-comment-plus]')!
const numberOf = (i: number) => line(i).querySelector<HTMLButtonElement>('[data-open-line]')!

// The pointer arriving on el, as a browser says it: pointerover from outside the page (React makes enter from it).
const hover = (el: Element) =>
  act(() => {
    el.dispatchEvent(new MouseEvent('pointerover', { bubbles: true, relatedTarget: null }))
  })

// One press and release, as a browser runs it: the pointer arrives, the press lands on what is under it then,
// mousedown focuses that button (and through it the line, which becomes the cursor), mouseup, then click, which fires
// only if the pressed element is still in the page.
const pressAndRelease = (under: () => HTMLElement) => {
  hover(under())
  const pressed = under()
  act(() => {
    pressed.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    pressed.focus()
  })
  act(() => {
    pressed.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }))
  })
  act(() => {
    if (pressed.isConnected) pressed.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}

test("a line's + and number stay the same elements when the line becomes the cursor, hovered first or not", () => {
  draw(node)
  const plus = plusOf(7)
  const number = numberOf(7)
  act(() => line(7).focus())
  expect(line(7).tabIndex).toBe(0)
  expect(plusOf(7)).toBe(plus)
  expect(numberOf(7)).toBe(number)

  // Once the pointer has reached a line's gutter, its buttons keep their hints as the cursor comes and goes.
  hover(plusOf(6))
  const hovered = plusOf(6)
  const hoveredNumber = numberOf(6)
  act(() => line(6).focus())
  act(() => line(8).focus())
  expect(plusOf(6)).toBe(hovered)
  expect(numberOf(6)).toBe(hoveredNumber)
  expect(hovered.isConnected).toBe(true)
})

test("one press and release on the + of a line that isn't the cursor opens its comment box", () => {
  draw(node)
  expect(line(7).tabIndex).toBe(-1)
  pressAndRelease(() => plusOf(7))
  const box = host.querySelector('textarea')
  expect(box?.getAttribute('aria-label')).toBe('Comment on this line')
  expect(box!.closest('[role=listitem]')!.querySelector('[data-line]')!.getAttribute('data-line')).toBe('7')
})

test("one press and release on the number of a line that isn't the cursor opens it in the editor", () => {
  const acted: ExtensionAction[] = []
  draw(node, acted)
  pressAndRelease(() => numberOf(8))
  expect(acted).toEqual([{ name: 'open', value: { line: 3 } }])
})

test("every line's + and number get their hint once the pointer reaches them, with the same names for screen readers", () => {
  draw(node)
  const plus = plusOf(7)
  expect(plus.hasAttribute('data-hint')).toBe(false)
  hover(plus)
  expect(plusOf(7).hasAttribute('data-hint')).toBe(true)
  expect(numberOf(7).hasAttribute('data-hint')).toBe(true)
  expect(plusOf(7).getAttribute('aria-label')).toBe('Comment on added line 2')
  expect(numberOf(7).getAttribute('aria-label')).toBe('Open line 2 in your editor (O)')
  // Lines the pointer never reached carry no tooltip at all, so a long diff opens as fast as before.
  expect(plusOf(8).hasAttribute('data-hint')).toBe(false)
  expect(host.querySelectorAll('[data-line] [data-hint]')).toHaveLength(2)
})
