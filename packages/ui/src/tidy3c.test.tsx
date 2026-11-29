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

const TEXT = ['diff --git a/a.ts b/a.ts', '--- a/a.ts', '+++ b/a.ts', '@@ -1,2 +1,2 @@', ' one', '-two', '+TWO'].join('\n')
const draw = (view: ExtensionView, acted: ExtensionAction[]) =>
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer view={view} act={(a) => acted.push(a)} extension="git" />
      </Tooltip.Provider>,
    ),
  )
const press = (el: Element, key: string, init: KeyboardEventInit = {}) =>
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
  })

test('V in a diff sends its viewed action, but not while typing or with a modifier, nor without one', () => {
  const acted: ExtensionAction[] = []
  draw({ type: 'diff', key: 'a', text: TEXT, viewed: 'viewed', comment: 'comment' }, acted)
  const box = host.querySelector('[data-diff]')!
  press(box, 'v')
  press(box, 'V', { shiftKey: true })
  press(box, 'v', { metaKey: true })
  expect(acted).toEqual([{ name: 'viewed' }])
  const field = box.appendChild(document.createElement('textarea'))
  press(field, 'v')
  expect(acted).toHaveLength(1)

  draw({ type: 'diff', key: 'b', text: TEXT }, acted)
  press(host.querySelector('[data-diff]')!, 'v')
  expect(acted).toHaveLength(1)
})
