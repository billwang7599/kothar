// @vitest-environment jsdom
// A heading with rename (ExtensionView 'heading', INTERACTIONS.md [30]): the name of what a popup shows, such as an
// open note or artifact, renamed in place with the shared NameField. F2 or a double-click on the heading, or a ⋯ or
// Actions entry with its rename, opens the field with the name selected; Enter or clicking away sends the heading's
// rename action with the new name, Esc sends nothing.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import { ActionsScope } from './actions-list.tsx'
import { ExtensionViewer } from './extension-view.tsx'
import { NAME_MAX } from './name-field.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
const sent: ExtensionAction[] = []
beforeEach(() => {
  sent.length = 0
  localStorage.clear()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

const view = (name = 'Launch plan', menu: 'menu' | 'actions' = 'menu'): ExtensionView => ({
  type: 'stack',
  children: [
    {
      type: 'row',
      justify: 'between',
      children: [
        { type: 'heading', text: name, rename: 'rename-open', hint: 'Edited 3h ago' },
        { type: menu, label: `More for ${name}`, items: [{ label: 'Rename', rename: 'rename-open' }, { label: 'Pin', action: { name: 'pin' } }] },
      ],
    },
    { type: 'button', label: 'Open beside chat', action: { name: 'beside' } },
  ],
})

const show = (node: ExtensionView) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <ActionsScope>
              <ExtensionViewer view={node} act={(action) => sent.push(action)} />
            </ActionsScope>
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )

const heading = () => host.querySelector<HTMLElement>('h3[data-heading-renamable]')
const field = () => host.querySelector<HTMLInputElement>('input[data-name-field]')
const key = (el: Element, k: string, init: KeyboardEventInit = {}) =>
  act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })))
const type = (input: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const pick = (label: string) => act(() => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent?.startsWith(label))!.click())

test('a renamable heading is focusable, says F2, and F2 turns it into the field with the name selected', () => {
  show(view())
  const h = heading()!
  expect(h.tabIndex).toBe(0)
  expect(h.getAttribute('aria-keyshortcuts')).toBe('F2')
  act(() => h.focus())
  key(h, 'F2')
  const input = field()!
  expect(heading()).toBeNull()
  expect(input.closest('h3')).not.toBeNull()
  expect(input.getAttribute('aria-label')).toBe('Rename Launch plan')
  expect(document.activeElement).toBe(input)
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'Launch plan'.length])
  expect(input.maxLength).toBe(NAME_MAX)
  type(input, '  Launch plan v2 ')
  key(input, 'Enter')
  expect(sent).toEqual([{ name: 'rename-open', value: 'Launch plan v2' }])
  // Focus goes back to the heading, so the keyboard carries on from where it was.
  expect(field()).toBeNull()
  expect(document.activeElement).toBe(heading())
})

test('a double-click opens the field; Esc, an unchanged name or an empty one send nothing', () => {
  show(view())
  act(() => void heading()!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true })))
  type(field()!, 'Something else')
  key(field()!, 'Escape')
  expect(field()).toBeNull()
  expect(document.activeElement).toBe(heading())

  key(heading()!, 'F2')
  key(field()!, 'Enter')
  key(heading()!, 'F2')
  type(field()!, '   ')
  key(field()!, 'Enter')
  expect(sent).toEqual([])
  expect(heading()!.textContent).toBe('Launch plan')
})

test('clicking away saves, and leaves focus where the click put it', () => {
  show(view())
  key(heading()!, 'F2')
  type(field()!, 'Renamed')
  const other = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Open beside chat')!
  act(() => other.focus())
  expect(sent).toEqual([{ name: 'rename-open', value: 'Renamed' }])
  expect(field()).toBeNull()
  expect(document.activeElement).toBe(other)
})

test('Rename in the ⋯ opens the heading’s field in place, not a form, and the closing menu leaves focus in it', () => {
  show(view())
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="More for Launch plan"]')!.click())
  pick('Rename')
  const input = field()!
  expect(document.activeElement).toBe(input)
  expect(host.querySelector('form')).toBeNull()
  // The entry sends nothing itself; only saving does.
  expect(sent).toEqual([])
  type(input, 'Launch')
  key(input, 'Enter')
  expect(sent).toEqual([{ name: 'rename-open', value: 'Launch' }])
})

test('Rename in a view’s Actions list opens the same field', () => {
  show(view('Mock', 'actions'))
  act(() => host.querySelector<HTMLButtonElement>('[data-actions-button]')!.click())
  pick('Rename')
  const input = field()!
  expect(input.getAttribute('aria-label')).toBe('Rename Mock')
  expect(document.activeElement).toBe(input)
  key(input, 'Escape')
  expect(sent).toEqual([])
})

test('a heading without rename stays a plain heading: no focus, no F2, no double-click', () => {
  show({ type: 'heading', text: 'Counter' })
  const h = host.querySelector('h3')!
  expect(h.hasAttribute('tabindex')).toBe(false)
  act(() => void h.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true })))
  key(h, 'F2')
  expect(field()).toBeNull()
})
