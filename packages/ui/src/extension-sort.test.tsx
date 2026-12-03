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

const sort = (direction: 'asc' | 'desc', value = 'activity'): ExtensionView => ({
  type: 'sort',
  value,
  direction,
  action: 'sort-folders',
  options: [
    { value: 'activity', label: 'Last activity', asc: 'Oldest first', desc: 'Newest first', first: 'desc' },
    { value: 'name', label: 'Name', asc: 'A to Z', desc: 'Z to A', first: 'asc' },
  ],
})

const show = (view: ExtensionView, sent: ExtensionAction[] = []) =>
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer view={view} act={(a) => sent.push(a)} />
      </Tooltip.Provider>,
    ),
  )

test('a sort shows Sort by, the option picked, and an arrow named for its direction that flips it', () => {
  const sent: ExtensionAction[] = []
  show(sort('desc'), sent)
  const group = host.querySelector('[data-sort]')!
  expect(group.textContent).toContain('Sort by')
  expect(group.querySelector('button[aria-label="Sort by"]')!.textContent).toContain('Last activity')
  const arrow = group.querySelector<HTMLButtonElement>('button[data-direction]')!
  expect(arrow.getAttribute('aria-label')).toBe('Newest first')
  act(() => arrow.click())
  expect(sent).toEqual([{ name: 'sort-folders', value: { by: 'activity', direction: 'asc' } }])
  show(sort('asc', 'name'), sent)
  expect(host.querySelector('button[data-direction]')!.getAttribute('aria-label')).toBe('A to Z')
})

test('in a row, the search box beside a sort takes the room', () => {
  show({ type: 'row', children: [{ type: 'search', action: 'search', placeholder: 'Search all research' }, sort('desc')] })
  const row = host.querySelector('input[type="search"]')!.parentElement!
  expect(row.className).toContain('[&>input[type=search]]:flex-1')
  expect(row.querySelector('[data-sort]')).not.toBeNull()
})
