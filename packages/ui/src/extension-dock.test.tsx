// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AnimatePresence, domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import { ExtensionViewer as LateExtensionViewer } from './extension-viewer.tsx'
import type { ExtensionView } from '@kothar/extension-api'
import type { ClientMessage, PanelTab } from '@kothar/core/shared'
import { ExtensionDock, useOpenDock } from './extension-dock.tsx'
import { openFromLauncher, resetPopupsForTests, usePanelShortcuts } from './extension-popups.tsx'
import { currentDock, openDock, panelOverDock, resetDocks, rightColumn, selectDockChat, showsFor, widenDock } from './panel-tab.ts'
import { reloadShortcuts } from './shortcuts.ts'
import { panelKey, type State } from './state.ts'

// Extension panels load late (extension-viewer.tsx); these tests draw them with their code already in.
beforeAll(async () => void (await LateExtensionViewer.late.start()))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const artifacts: PanelTab = { extension: 'artifacts', id: 'artifacts', title: 'Artifacts', placement: 'dock', shortcut: 'Mod+Shift+A', launcher: true }
const changes: PanelTab = { extension: 'git', id: 'changes', title: 'Changes' }

let root: Root
let host: HTMLDivElement
let sent: ClientMessage[]

beforeEach(() => {
  localStorage.clear()
  reloadShortcuts()
  selectDockChat('space')
  sent = []
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => resetDocks())
  act(() => resetPopupsForTests())
  act(() => root.unmount())
  host.remove()
})

function Docked({ panels, panelViews }: { panels: PanelTab[]; panelViews: State['panelViews'] }) {
  const panel = useOpenDock(panels)
  return (
    <AnimatePresence>
      {panel && <ExtensionDock key={panel.id} chatId="space" panel={panel} panelViews={panelViews} connected send={(m) => sent.push(m)} />}
    </AnimatePresence>
  )
}

function render(panelViews: State['panelViews'] = {}, panels: PanelTab[] = [artifacts, changes]) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <textarea aria-label="Message" />
            <Docked panels={panels} panelViews={panelViews} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const dock = () => document.querySelector('[data-dock]') as HTMLElement | null
const button = (label: string) => document.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement

test('a dock panel opens beside the chat without taking focus, asks for its view and sends its actions', () => {
  render()
  const composer = document.querySelector('textarea')!
  composer.focus()
  expect(dock()).toBeNull()
  act(() => openDock('extension:artifacts/artifacts'))
  expect(dock()!.getAttribute('aria-label')).toBe('Artifacts')
  expect(document.activeElement).toBe(composer)
  expect(sent).toEqual([{ type: 'extension.panel.get', chatId: 'space', extension: 'artifacts', panel: 'artifacts', place: 'dock' }])
  const view: ExtensionView = { type: 'button', label: 'Restore', action: { name: 'restore', value: 2 } }
  render({ [panelKey('space', 'artifacts', 'artifacts')]: { view } })
  act(() => [...dock()!.querySelectorAll('button')].find((b) => b.textContent === 'Restore')!.click())
  expect(sent.at(-1)).toEqual({
    type: 'extension.panel.action',
    chatId: 'space',
    extension: 'artifacts',
    panel: 'artifacts',
    action: { name: 'restore', value: 2 },
  })
})

test('it widens to fill the chat pane and back, Esc narrows it, and × closes it', async () => {
  render()
  act(() => openDock('extension:artifacts/artifacts'))
  expect(dock()!.dataset.wide).toBeUndefined()
  expect(dock()!.querySelector('[role="separator"]')!.getAttribute('aria-label')).toBe('Resize Artifacts')
  act(() => button('Widen Artifacts').click())
  expect(dock()!.dataset.wide).toBe('true')
  expect(currentDock().wide).toBe(true)
  act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  expect(currentDock().wide).toBe(false)
  sent = []
  act(() => button('Close Artifacts').click())
  expect(currentDock().open).toBeNull()
  // It slides out first.
  await act(() => new Promise((done) => setTimeout(done, 400)))
  expect(dock()).toBeNull()
  // Gone, Kothar hears it isn't shown any more.
  expect(sent).toEqual([{ type: 'extension.panel.close', chatId: 'space', extension: 'artifacts', panel: 'artifacts', place: 'dock' }])
})

test('filling the pane, it sits under the chat header on a solid surface', () => {
  render()
  act(() => openDock('extension:artifacts/artifacts'))
  expect(dock()!.classList.contains('surface-over')).toBe(false)
  act(() => button('Widen Artifacts').click())
  const classes = dock()!.classList
  // Below the header (h-44), so the chat's title and the dock's never share a row, and its toggles stay in reach.
  expect(classes.contains('top-44')).toBe(true)
  expect(classes.contains('inset-y-0')).toBe(false)
  expect(classes.contains('surface-over')).toBe(true)
  expect(classes.contains('bg-panel')).toBe(true)
  // One title in the dock, cut short with an ellipsis when long.
  const titles = dock()!.querySelectorAll('h2')
  expect(titles).toHaveLength(1)
  expect(titles[0]!.classList.contains('truncate')).toBe(true)
})

test('opened in a wide window, then shown again after the window narrowed (another chat in between), it fills under the header on a solid surface', () => {
  // jsdom has no layout: the pane's width comes from clientWidth, read when the dock mounts and on each resize.
  let paneWidth = 900
  const observers: (() => void)[] = []
  const restore = { RO: globalThis.ResizeObserver, width: Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth')! }
  globalThis.ResizeObserver = class {
    fire: () => void
    constructor(fire: () => void) {
      this.fire = fire
    }
    observe() {
      observers.push(this.fire)
    }
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver
  Object.defineProperty(Element.prototype, 'clientWidth', { configurable: true, get: () => paneWidth })
  try {
    // Chat A, wide: the dock sits beside the transcript.
    act(() => openDock('extension:artifacts/artifacts', 'space'))
    render()
    expect(dock()!.dataset.wide).toBeUndefined()
    expect(dock()!.classList.contains('relative')).toBe(true)
    // Chat B shows (A's dock unmounts), the window narrows, then A shows again: its dock mounts into a narrow pane.
    act(() => root.render(<></>))
    paneWidth = 420
    render()
    expect(dock()!.dataset.wide).toBe('true')
    expect(dock()!.classList.contains('surface-over')).toBe(true)
    expect(dock()!.classList.contains('top-44')).toBe(true)
    expect(dock()!.querySelectorAll('h2')).toHaveLength(1)
    // And back: widening puts it beside the chat again, with no solid fill or header offset left over.
    paneWidth = 1200
    act(() => observers.forEach((fire) => fire()))
    expect(dock()!.dataset.wide).toBeUndefined()
    expect(dock()!.classList.contains('surface-over')).toBe(false)
  } finally {
    globalThis.ResizeObserver = restore.RO
    Object.defineProperty(Element.prototype, 'clientWidth', restore.width)
  }
})

test('closing or opening another narrows it again; only a dock panel of the chat shows', () => {
  render(undefined, [changes])
  act(() => openDock('extension:artifacts/artifacts'))
  expect(dock()).toBeNull()
  act(() => widenDock(true))
  act(() => openDock(null))
  expect(currentDock()).toEqual({ open: null, wide: false, panel: false })
  act(() => widenDock(true))
  expect(currentDock().wide).toBe(false)
})

test('its shortcut opens and closes it, and its sidebar entry opens it', () => {
  const got: { handlers: ReturnType<typeof usePanelShortcuts> } = { handlers: {} }
  const take = (handlers: typeof got.handlers) => {
    got.handlers = handlers
  }
  function Keys() {
    take(usePanelShortcuts([artifacts], () => {}))
    return null
  }
  act(() => root.render(<Keys />))
  act(() => got.handlers['extension:artifacts/artifacts']!())
  expect(currentDock().open).toBe('extension:artifacts/artifacts')
  act(() => got.handlers['extension:artifacts/artifacts']!())
  expect(currentDock().open).toBeNull()
  act(() => openFromLauncher(artifacts))
  act(() => openFromLauncher(artifacts))
  expect(currentDock().open).toBe('extension:artifacts/artifacts')
})

test('an extension’s panel opens for the chat the user looks at, or one above it', () => {
  const chats = [{ id: 'space' }, { id: 'worker', parentId: 'space' }, { id: 'other' }]
  expect(showsFor(chats, 'space', 'space')).toBe(true)
  expect(showsFor(chats, 'worker', 'space')).toBe(true)
  expect(showsFor(chats, 'space', 'worker')).toBe(false)
  expect(showsFor(chats, 'other', 'space')).toBe(false)
  expect(showsFor(chats, '', 'space')).toBe(false)
})

test('docks are kept per chat, open in front of the right sidebar, and swap with it', () => {
  act(() => openDock('extension:artifacts/artifacts', 'a'))
  expect(currentDock('a').open).toBe('extension:artifacts/artifacts')
  expect(currentDock('b').open).toBeNull()
  act(() => panelOverDock(true, 'b'))
  expect(currentDock('b')).toEqual({ open: null, wide: false, panel: false })
  act(() => panelOverDock(true, 'a'))
  expect(currentDock('a').panel).toBe(true)
  // Opening one again brings it back to the front.
  act(() => openDock('extension:artifacts/artifacts', 'a'))
  expect(currentDock('a').panel).toBe(false)
  // A launcher or shortcut for a dock behind the sidebar brings it to the front instead of closing it.
  selectDockChat('a')
  act(() => panelOverDock(true))
  act(() => openFromLauncher(artifacts))
  expect(currentDock('a')).toMatchObject({ open: 'extension:artifacts/artifacts', panel: false })
})

test('only one right-hand column shows, and the sidebar comes back as the user left it', () => {
  expect(rightColumn(true, { open: false, panel: false })).toEqual({ sidebar: true, dock: false })
  expect(rightColumn(false, { open: false, panel: false })).toEqual({ sidebar: false, dock: false })
  expect(rightColumn(true, { open: true, panel: false })).toEqual({ sidebar: false, dock: true })
  expect(rightColumn(false, { open: true, panel: true })).toEqual({ sidebar: true, dock: false })
})
