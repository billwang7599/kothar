// @vitest-environment jsdom
// A badge's pill shows on every surface (UI-08): on a lifted card's --elevated in the dark, --raised was the card's own
// tone and the Plan card's amber "Waiting for you" lost its fill. Amber and red take their tinted fills, the rest the
// see-through ink wash, which shows on any surface in light, dark and Glass.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ExtensionView } from '@kothar/extension-api'
import { ExtensionViewer } from './extension-view.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

test('a badge never fills with --raised; amber takes the warning tint, red the error tint, the rest the ink wash', () => {
  const view: ExtensionView = {
    type: 'list',
    label: 'Plans',
    items: [
      {
        key: 'plan',
        label: 'Add a watering schedule',
        badges: [
          { text: 'Waiting for you', tone: 'warning' },
          { text: 'Failed', tone: 'error' },
          { text: 'Approved', tone: 'accent' },
          { text: 'main' },
        ],
      },
    ],
  }
  act(() => root.render(<Tooltip.Provider><ExtensionViewer view={view} act={() => {}} /></Tooltip.Provider>))
  const pill = (text: string) => [...host.querySelectorAll('[data-badges] span')].find((b) => b.textContent === text)!.className.split(/\s+/)
  expect(pill('Waiting for you')).toEqual(expect.arrayContaining(['bg-warning-bg', 'text-amber', 'rounded-full']))
  expect(pill('Failed')).toEqual(expect.arrayContaining(['bg-error-bg', 'text-red']))
  expect(pill('Approved')).toEqual(expect.arrayContaining(['bg-wash', 'text-accent']))
  expect(pill('main')).toEqual(expect.arrayContaining(['bg-wash', 'text-muted']))
  for (const text of ['Waiting for you', 'Failed', 'Approved', 'main']) expect(pill(text)).not.toContain('bg-raised')
})
