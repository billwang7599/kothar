// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ExtensionView } from '@kothar/extension-api'
import { Tooltip } from 'radix-ui'
import { ExtensionViewer } from './extension-view.tsx'
import { ROW_PRESSABLE, ROW_SELECTED } from './row-states.ts'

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

const classes = (s: string) => s.split(/\s+/).filter(Boolean)

test('the open row and a hovered row look different: hover is a wash, open is raised with the accent edge', () => {
  const hover = classes(ROW_PRESSABLE).filter((c) => c.startsWith('hover:'))
  const open = classes(ROW_PRESSABLE).filter((c) => c.startsWith('aria-pressed:'))
  // Hover only ever washes a row that isn't open, so hovering the open row leaves it reading as open.
  expect(hover).toEqual(['hover:not-aria-pressed:bg-raised/50'])
  // The open row takes exactly the sidebar's open-chat look.
  expect(open.map((c) => c.slice('aria-pressed:'.length))).toEqual(classes(ROW_SELECTED))
  expect(open.some((c) => c.includes('var(--accent)'))).toBe(true)
  expect(hover.some((c) => c.includes('accent'))).toBe(false)
})

test('extension list rows mark the open one with aria-pressed and use the shared row states', () => {
  const view: ExtensionView = {
    type: 'list',
    items: [
      { key: 'a', label: 'invite-flow', action: { name: 'open', value: 'a' } },
      { key: 'b', label: 'style-guide', selected: true, action: { name: 'open', value: 'b' } },
    ],
  }
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer view={view} act={() => {}} />
      </Tooltip.Provider>,
    ),
  )
  const rows = [...host.querySelectorAll<HTMLButtonElement>('button[data-row]')]
  expect(rows.map((r) => r.getAttribute('aria-pressed'))).toEqual([null, 'true'])
  for (const row of rows) {
    for (const c of classes(ROW_PRESSABLE)) expect(row.classList).toContain(c)
    // The old look gave hover and open the same fill.
    expect(row.classList).not.toContain('aria-pressed:bg-hover')
    expect(row.classList).not.toContain('hover:bg-hover')
  }
})
