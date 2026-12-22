// @vitest-environment jsdom
// Settings → Appearance → Chat width: one slider, 480–960 px in steps of 20, with the open chat behind Settings
// following it at once while it's dragged, Reset and a double-click going back to 560, and the old Narrow, Default and
// Wide choices carried over.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Chat } from './chat.tsx'
import { COLUMN_PX, reloadColumnPx, storedColumn, useColumnPx } from './layout.ts'
import { AppearancePage } from './settings/appearance.tsx'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const styles = readFileSync(join(import.meta.dirname, 'styles.css'), 'utf8')
const KEY = 'kothar.columnWidth'

let root: Root
let container: HTMLElement

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  HTMLElement.prototype.scrollTo = vi.fn()
  HTMLElement.prototype.scrollIntoView = vi.fn()
  HTMLElement.prototype.setPointerCapture = vi.fn()
  localStorage.clear()
  reloadColumnPx()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  localStorage.clear()
  reloadColumnPx()
  vi.unstubAllGlobals()
})

const VIEW: ChatView = {
  id: 'c1',
  name: 'sales',
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [
    { kind: 'user', text: 'Chart the sales', entry: 0 },
    { kind: 'text', text: 'Done.', entry: 1 },
  ],
  draft: '',
  queue: [],
}

// The open chat with Settings over it, its width read as the app's window reads it (main.tsx).
function Behind() {
  const columnPx = useColumnPx()
  return (
    <Chat
      chat={VIEW}
      chats={[VIEW]}
      engines={[{ id: 'fake', enabled: true, installed: true, signedIn: true }]}
      connected
      send={() => {}}
      openSettings={() => {}}
      sidebarOpen
      toggleSidebar={() => {}}
      contextOpen={false}
      contextOverlay={false}
      toggleContext={() => {}}
      columnPx={columnPx}
      notify={() => {}}
      workFolder={{ defaultPath: '/work', canSandbox: true }}
      extensions={[]}
      extensionUi={{ chatId: 'c1', panels: [], commands: [] }}
    />
  )
}

const render = () =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation}>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <Behind />
            <AppearancePage />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )

const row = () => container.querySelector<HTMLElement>('#' + CSS.escape('setting-chat-width'))!
const thumb = () => container.querySelector<HTMLElement>('[role="slider"][aria-label="Chat width"]')!
const track = () => thumb().parentElement!
const column = () => container.querySelector<HTMLElement>('[data-column]')!
const columnPx = () => column().style.getPropertyValue('--column')
const reset = () => container.querySelector<HTMLButtonElement>('[data-column-reset]')!
const key = (k: string, shiftKey = false) =>
  act(() => thumb().dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey, bubbles: true })))
// The track spans 14…374 px of the window: 360 px of thumb travel (14 px thumb, 7 px in at each end) over 24 steps.
const TRACK = { left: 0, width: 374 }
const xFor = (px: number) => TRACK.left + 7 + ((px - COLUMN_PX.min) / (COLUMN_PX.max - COLUMN_PX.min)) * (TRACK.width - 14)
const pointer = (type: string, px: number) =>
  act(() => track().dispatchEvent(new MouseEvent(type, { clientX: xFor(px), button: 0, bubbles: true })))

test('one Chat width slider: 480–960, starting at 560 with a tick there, its value in px at the right', () => {
  render()
  expect(row()).not.toBeNull()
  expect(row().querySelector('[role="combobox"], select')).toBeNull()
  expect(thumb().getAttribute('aria-valuemin')).toBe('480')
  expect(thumb().getAttribute('aria-valuemax')).toBe('960')
  expect(thumb().getAttribute('aria-valuenow')).toBe('560')
  expect(thumb().getAttribute('aria-valuetext')).toBe('560 px')
  expect(row().querySelector('[data-slider-value]')!.textContent).toBe('560 px')
  expect(row().querySelector('[data-slider-value]')!.className).toContain('tabular-nums')
  expect(row().querySelector('[data-slider-mark]')).not.toBeNull()
  expect(columnPx()).toBe('560px')
})

test('keys: ←/→ move 20 px, Shift+←/→ 80 px, Home and End the ends; each saves and the chat follows', () => {
  render()
  key('ArrowRight')
  expect(thumb().getAttribute('aria-valuenow')).toBe('580')
  expect(localStorage.getItem(KEY)).toBe('580')
  expect(columnPx()).toBe('580px')
  key('ArrowRight', true)
  expect(thumb().getAttribute('aria-valuetext')).toBe('660 px')
  key('ArrowLeft', true)
  key('ArrowLeft')
  expect(thumb().getAttribute('aria-valuenow')).toBe('560')
  key('End')
  expect(columnPx()).toBe('960px')
  expect(localStorage.getItem(KEY)).toBe('960')
  key('ArrowRight')
  expect(thumb().getAttribute('aria-valuenow')).toBe('960')
  key('Home')
  expect(columnPx()).toBe('480px')
  // A key isn't a drag, so the column eases there.
  expect(column().hasAttribute('data-column-live')).toBe(false)
})

test('dragging resizes the open chat at once, unsaved and unanimated until it is let go', () => {
  render()
  track().getBoundingClientRect = () => ({ ...TRACK, right: TRACK.width, top: 0, bottom: 20, height: 20, x: 0, y: 0, toJSON() {} })
  pointer('pointerdown', 700)
  expect(columnPx()).toBe('700px')
  expect(column().hasAttribute('data-column-live')).toBe(true)
  expect(localStorage.getItem(KEY)).toBeNull()
  pointer('pointermove', 840)
  expect(columnPx()).toBe('840px')
  expect(thumb().getAttribute('aria-valuetext')).toBe('840 px')
  expect(localStorage.getItem(KEY)).toBeNull()
  pointer('pointerup', 840)
  expect(localStorage.getItem(KEY)).toBe('840')
  expect(columnPx()).toBe('840px')
  expect(column().hasAttribute('data-column-live')).toBe(false)
})

test('Reset shows only off the default and puts 560 back; so does a double-click on the slider', () => {
  render()
  expect(reset().className).toContain('invisible')
  key('End')
  expect(reset().className).not.toContain('invisible')
  act(() => reset().click())
  expect(thumb().getAttribute('aria-valuenow')).toBe('560')
  expect(localStorage.getItem(KEY)).toBe('560')
  expect(columnPx()).toBe('560px')
  expect(reset().className).toContain('invisible')
  key('Home')
  act(() => track().dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
  expect(thumb().getAttribute('aria-valuenow')).toBe('560')
  expect(columnPx()).toBe('560px')
})

test('old saved choices carry over: narrow 480, default 560, wide 760; any number is clamped into range', () => {
  expect(storedColumn('narrow')).toBe(480)
  expect(storedColumn('default')).toBe(560)
  expect(storedColumn('wide')).toBe(760)
  expect(storedColumn('2400')).toBe(960)
  expect(storedColumn('320')).toBe(480)
  expect(storedColumn('575')).toBe(580)
  expect(storedColumn(null)).toBe(560)
  expect(storedColumn('')).toBe(560)
  expect(storedColumn('Infinity')).toBe(560)
  localStorage.setItem(KEY, 'wide')
  reloadColumnPx()
  render()
  expect(thumb().getAttribute('aria-valuenow')).toBe('760')
  expect(columnPx()).toBe('760px')
  localStorage.setItem(KEY, '2400')
  act(() => reloadColumnPx())
  expect(thumb().getAttribute('aria-valuenow')).toBe('960')
})

test('the width is a most, not a fixed width, and eases only when it is not dragged', () => {
  render()
  for (const el of container.querySelectorAll('[data-composer]')) expect(el.className).toContain('max-w-column')
  expect(styles).toMatch(/@property --column \{[^}]*syntax: '<length>'/)
  expect(styles).toMatch(/\[data-column\] \{\s*transition: --column var\(--base\) var\(--ease\)/)
  expect(styles).toMatch(/\[data-column\]\[data-column-live\] \{\s*transition: none/)
})
