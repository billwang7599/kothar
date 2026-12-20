// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AnimatePresence, domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ClientMessage, PanelTab } from '@kothar/core/shared'
import { ExtensionDock, useOpenDock } from './extension-dock.tsx'
import { ExtensionPopup, openFromLauncher, usePanelShortcuts } from './extension-popups.tsx'
import { openDock, openPopup, resetDocks } from './panel-tab.ts'
import { reloadShortcuts } from './shortcuts.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const research: PanelTab = { extension: 'deep-research', id: 'history', title: 'Research', placement: 'popup', shortcut: 'Mod+Shift+D', launcher: true }
const viewer: PanelTab = { extension: 'viewer', id: 'beside', title: 'Viewer', placement: 'dock', shortcut: 'Mod+Shift+V', launcher: true }

let root: Root
let host: HTMLDivElement
let sent: ClientMessage[]
beforeEach(() => {
  localStorage.clear()
  reloadShortcuts()
  resetDocks()
  sent = []
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => openPopup(null))
  act(() => openDock(null, 'space'))
  act(() => root.unmount())
  host.remove()
})

function Panels({ panels }: { panels: PanelTab[] }) {
  const docked = useOpenDock(panels)
  const keys = usePanelShortcuts(panels, () => {})
  return (
    <>
      {Object.entries(keys).map(([id, run]) => (
        <button key={id} data-run={id} onClick={run} />
      ))}
      <ExtensionPopup chatId="space" panels={panels} panelViews={{}} connected send={(m) => sent.push(m)} />
      <AnimatePresence>{docked && <ExtensionDock key={docked.id} chatId="space" panel={docked} panelViews={{}} connected send={(m) => sent.push(m)} />}</AnimatePresence>
    </>
  )
}
const show = () =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <Panels panels={[research, viewer]} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
const asked = (panel: string) => sent.filter((m): m is Extract<ClientMessage, { type: 'extension.panel.get' }> => m.type === 'extension.panel.get' && m.panel === panel)
const press = (id: string) => act(() => (host.querySelector(`[data-run="${id}"]`) as HTMLButtonElement).click())

test('a popup opened from its launcher or its keys says so as it asks for its view', () => {
  show()
  act(() => openFromLauncher(research))
  expect(asked('history')).toEqual([{ type: 'extension.panel.get', chatId: 'space', extension: 'deep-research', panel: 'history', place: 'popup', opened: true }])
  act(() => openPopup(null))
  press('extension:deep-research/history')
  expect(asked('history').at(-1)).toMatchObject({ opened: true })
})

test('a popup opened any other way (host.showPanel, a row’s or button’s popup, a note) asks without it', () => {
  show()
  act(() => openPopup('extension:deep-research/history'))
  expect(asked('history')).toEqual([{ type: 'extension.panel.get', chatId: 'space', extension: 'deep-research', panel: 'history', place: 'popup' }])
})

test('closing with the keys leaves no mark for the next open', () => {
  show()
  press('extension:deep-research/history')
  press('extension:deep-research/history')
  act(() => openPopup('extension:deep-research/history'))
  expect(asked('history').map((m) => m.opened)).toEqual([true, undefined])
})

test('a dock opened from its launcher says so; one the extension opens doesn’t', () => {
  show()
  act(() => openFromLauncher(viewer))
  expect(asked('beside')).toEqual([{ type: 'extension.panel.get', chatId: 'space', extension: 'viewer', panel: 'beside', place: 'dock', opened: true }])
  act(() => openDock(null))
  act(() => openDock('extension:viewer/beside'))
  expect(asked('beside').at(-1)).toEqual({ type: 'extension.panel.get', chatId: 'space', extension: 'viewer', panel: 'beside', place: 'dock' })
})
