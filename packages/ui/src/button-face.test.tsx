// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { Button } from './controls.tsx'
import extensionPopups from './extension-popups.tsx?raw'
import marketplace from './marketplace.tsx?raw'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

test('every button reads in sentence case: a full-size one has no capitals or mono face, the same as a small one', () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  act(() =>
    root.render(
      <>
        <Button>Close</Button>
        <Button variant="primary">Use this folder</Button>
        <Button size="small">New note</Button>
      </>,
    ),
  )
  for (const b of host.querySelectorAll('button')) {
    expect(b.className).not.toContain('uppercase')
    expect(b.className).not.toContain('font-mono')
  }
  act(() => root.unmount())
  host.remove()
})

test('popup header actions are icons, not text glyphs', () => {
  expect(marketplace).not.toMatch(/^\s*↻\s*$/m)
  expect(extensionPopups).not.toMatch(/^\s*×\s*$/m)
  expect(extensionPopups).toContain('<PanelIcon icon="close"')
  expect(marketplace).toContain('<PanelIcon icon="refresh"')
})
