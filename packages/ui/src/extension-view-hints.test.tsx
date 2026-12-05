// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ExtensionView } from '@kothar/extension-api'
import { Tooltip } from 'radix-ui'
import { ExtensionViewer, fresh } from './extension-view.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// An extension's hovers say only what isn't on screen (packages/ui/DESIGN.md, When to use a tooltip).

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

const show = (view: ExtensionView) =>
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer view={view} act={() => {}} />
      </Tooltip.Provider>,
    ),
  )
const hinted = () => host.querySelectorAll('[data-hint]').length

test('a hint that only repeats what is shown is no hint', () => {
  expect(fresh('Refresh', 'Refresh')).toBeUndefined()
  expect(fresh(' mark as read ', 'Mark as read')).toBeUndefined()
  expect(fresh('Keeps what they found so far', 'Stop checks')).toBe('Keeps what they found so far')
  expect(fresh(undefined, 'Stop checks')).toBeUndefined()
})

test('a labelled button, menu item, badge or copy whose hint repeats its label shows no tooltip', () => {
  show({
    type: 'stack',
    children: [
      { type: 'button', label: 'Run checks', action: { name: 'checks' }, hint: 'Run checks' },
      { type: 'badge', text: 'Pinned', hint: 'Pinned' },
      { type: 'copy', text: 'x', label: 'Copy', hint: 'copy' },
    ],
  })
  expect(hinted()).toBe(0)
  // One with something of its own to say keeps it.
  show({ type: 'button', label: 'Stop checks', action: { name: 'stop' }, hint: 'Keeps what they found so far' })
  expect(hinted()).toBe(1)
})

test("an icon-only button keeps its name as its tooltip, since it shows no label", () => {
  show({ type: 'button', label: 'Refresh', icon: 'refresh', variant: 'ghost', action: { name: 'refresh' } })
  expect(hinted()).toBe(1)
})

test("a switch beside its row's or section's name shows no tooltip of its name, only a hint of its own", () => {
  const section = (hint?: string): ExtensionView => ({
    type: 'section',
    title: 'Learned',
    buttons: [{ type: 'button', label: 'Learned', switch: true, pressed: true, action: { name: 'switch' }, ...(hint && { hint }) }],
    children: [],
  })
  show(section())
  expect(host.querySelector('button[role="switch"]')!.getAttribute('aria-label')).toBe('Learned')
  expect(hinted()).toBe(0)
  show(section('Learned'))
  expect(hinted()).toBe(0)
  show(section('Turn off to stop sending them'))
  expect(hinted()).toBe(1)
})

test("a form field's hint is a line under the field, not a tooltip", () => {
  show({
    type: 'form',
    key: 'f',
    fields: [{ name: 'dir', label: 'Folder to link', hint: 'A folder of skills, each a folder with a SKILL.md' }],
    submit: { label: 'Link', action: 'link' },
  })
  expect(host.querySelector('[data-field-hint]')!.textContent).toBe('A folder of skills, each a folder with a SKILL.md')
  expect(hinted()).toBe(0)
})
