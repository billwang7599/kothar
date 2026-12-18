// @vitest-environment jsdom
// Popups and dialogs: Cancel never outweighs the answer, a confirm asks in sentence case on an even 16 px, and a
// tooltip never outlives the click or key pressed under it.
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Button, confirm, ConfirmDialog, Hint } from './controls.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

const draw = (node: ReactNode) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>{node}</Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
const button = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === name) as HTMLButtonElement
const classes = (el: Element) => el.className.split(/\s+/)

test('Cancel is a ghost button wherever it is drawn, unless a variant is asked for', () => {
  draw(
    <>
      <Button type="button">Cancel</Button>
      <Button type="button">Choose…</Button>
      <Button type="button" variant="primary">
        Create
      </Button>
    </>,
  )
  expect(classes(button('Cancel'))).toContain('border-transparent')
  expect(button('Cancel').className).not.toContain('enabled:bg-raised')
  // Not lifted like a key: it's the quiet way out.
  expect(classes(button('Cancel'))).not.toContain('press')
  expect(button('Choose…').className).toContain('enabled:bg-raised')
})

test('a disabled primary stays the accent, dimmed, rather than dropping to a plain outline lighter than Cancel', () => {
  draw(
    <Button variant="primary" disabled>
      Create
    </Button>,
  )
  const create = button('Create')
  expect(classes(create)).toContain('disabled:bg-accent/35')
  expect(classes(create)).not.toContain('disabled:text-faint')
})

test('a confirm: question in sentence case on an even 16 px, ghost Cancel, and a filled red answer when it is dangerous', async () => {
  draw(<ConfirmDialog />)
  let answer: Promise<boolean> | undefined
  act(() => void (answer = confirm({ text: 'Allow everything in Website redesign?', body: 'No sandbox.', ok: 'Allow all', danger: true })))
  const dialog = document.querySelector('[data-confirm]')!
  expect(classes(dialog)).toEqual(expect.arrayContaining(['py-16', 'pl-16']))
  expect(classes(dialog)).not.toContain('pt-14')
  const title = dialog.querySelector('h2')!
  expect(title.className).not.toMatch(/\bdisplay\b|uppercase/)
  expect(classes(button('Cancel'))).toContain('border-transparent')
  expect(button('Allow all').className).toContain('enabled:bg-red')
  act(() => button('Cancel').click())
  await act(async () => {})
  expect(await answer).toBe(false)
})

test('a tooltip opened by hover closes on any click or key, so it never stays over what that opened', () => {
  draw(
    <>
      <Hint text="Hide right sidebar">
        <Button variant="ghost" size="icon" aria-label="Right sidebar">
          ▮
        </Button>
      </Hint>
      <button type="button">Elsewhere</button>
    </>,
  )
  const trigger = document.querySelector('[aria-label="Right sidebar"]')!
  const open = () => document.querySelector('[role="tooltip"]')
  const hover = () =>
    act(() => {
      trigger.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }))
    })
  hover()
  expect(open()?.textContent).toBe('Hide right sidebar')
  // A shortcut pressed while the pointer rests on the toggle (⌘] toggling the panel, or opening a dialog).
  act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key: ']', ctrlKey: true, bubbles: true })))
  expect(open()).toBeNull()
  // Moving on the same trigger doesn't bring it back: it waits until the pointer leaves and comes again.
  hover()
  expect(open()).toBeNull()
  act(() => void trigger.dispatchEvent(new PointerEvent('pointerleave', { bubbles: false, pointerType: 'mouse' })))
  hover()
  expect(open()?.textContent).toBe('Hide right sidebar')
  // A click anywhere closes it too.
  act(() => void button('Elsewhere').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' })))
  expect(open()).toBeNull()
})
