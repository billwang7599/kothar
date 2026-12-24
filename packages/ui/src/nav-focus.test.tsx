// @vitest-environment jsdom
// Where the cursor lands after getting around: a popup that closes when what opened it is gone (the command palette
// that opened Settings, search swapped for the palette) or was the page itself puts it in the open chat's message box,
// never on the page, where typing goes nowhere and Tab starts from the top. And the window opening into the workspace
// (the intro handing off, or a reload) puts it in the box too.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { PopupFrame } from './extension-popups.tsx'
import { PaletteShell } from './search.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
let composer: HTMLElement
let box: HTMLTextAreaElement
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  // The open chat's message box, as chat/composer.tsx draws it.
  composer = document.body.appendChild(document.createElement('div'))
  composer.dataset.composer = ''
  box = composer.appendChild(document.createElement('textarea'))
  box.setAttribute('aria-label', 'Message')
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  composer.remove()
  document.querySelectorAll('[data-stand-in]').forEach((n) => n.remove())
  vi.unstubAllGlobals()
})

const wrap = (node: React.ReactNode) => (
  <LazyMotion features={domAnimation} strict>
    <MotionConfig transition={{ duration: 0 }}>
      <Tooltip.Provider delayDuration={0}>{node}</Tooltip.Provider>
    </MotionConfig>
  </LazyMotion>
)

const palette = (open: boolean) =>
  wrap(
    <PaletteShell open={open} close={() => {}} title="Commands" placeholder="Type a command" query="" setQuery={() => {}} onKeyDown={() => {}}>
      {null}
    </PaletteShell>,
  )

/** A button that opens a popup, focused, the way a palette's field or a row has focus as it opens one. */
function opener(): HTMLButtonElement {
  const button = document.body.appendChild(document.createElement('button'))
  button.dataset.standIn = ''
  button.textContent = 'Opener'
  button.focus()
  return button
}

const closed = () => !document.querySelector('[role="dialog"]')

test('a palette whose opener is gone hands the cursor to the message box, not the page', async () => {
  const from = opener()
  act(() => root.render(palette(true)))
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Commands')
  // What opened it went away while it was open (search, swapped for the palette).
  from.remove()
  act(() => root.render(palette(false)))
  await vi.waitFor(() => expect(closed()).toBe(true))
  await vi.waitFor(() => expect(document.activeElement).toBe(box))
})

test('a palette opened from the page itself (nothing focused) also hands it to the message box', async () => {
  ;(document.activeElement as HTMLElement | null)?.blur()
  expect(document.activeElement).toBe(document.body)
  act(() => root.render(palette(true)))
  act(() => root.render(palette(false)))
  await vi.waitFor(() => expect(closed()).toBe(true))
  await vi.waitFor(() => expect(document.activeElement).toBe(box))
})

test('an opener still on the page gets focus back, as before', async () => {
  const from = opener()
  act(() => root.render(palette(true)))
  act(() => root.render(palette(false)))
  await vi.waitFor(() => expect(closed()).toBe(true))
  await vi.waitFor(() => expect(document.activeElement).toBe(from))
})

test('not while another dialog is open: the one this palette opened keeps focus', async () => {
  const from = opener()
  act(() => root.render(palette(true)))
  from.remove()
  // Settings, opened by the palette's command, is up as the palette goes.
  const settings = document.body.appendChild(document.createElement('div'))
  settings.dataset.standIn = ''
  settings.setAttribute('role', 'dialog')
  settings.dataset.state = 'open'
  const inside = settings.appendChild(document.createElement('button'))
  inside.focus()
  act(() => root.render(palette(false)))
  await vi.waitFor(() => expect(document.querySelectorAll('[role="dialog"]').length).toBe(1))
  expect(document.activeElement).not.toBe(box)
})

test('Settings (a PopupFrame of no chat) closing after the palette that opened it has gone: the message box', async () => {
  const frame = (id: string | undefined) =>
    wrap(
      <PopupFrame id={id} title="Settings" onClose={() => {}}>
        <p>Pages</p>
      </PopupFrame>,
    )
  const from = opener()
  act(() => root.render(frame('settings')))
  from.remove()
  act(() => root.render(frame(undefined)))
  await vi.waitFor(() => expect(closed()).toBe(true))
  await vi.waitFor(() => expect(document.activeElement).toBe(box))
})

// At 700 px the right sidebar sits over the chat as a sheet, the message box under it inert: Settings from ⌘P, then
// Esc, left focus on the page. It goes back into the sidebar, where the user was, as the box takes it at wider widths.
test('with a sidebar open over the chat, Settings closing puts focus back in that sidebar, never the page', async () => {
  const sheet = document.body.appendChild(document.createElement('div'))
  sheet.dataset.standIn = ''
  Object.assign(sheet.dataset, { sheet: '', state: 'open' })
  sheet.setAttribute('role', 'dialog')
  sheet.setAttribute('aria-modal', 'true')
  const other = sheet.appendChild(document.createElement('button'))
  other.setAttribute('role', 'tab')
  other.setAttribute('aria-selected', 'false')
  const tab = sheet.appendChild(document.createElement('button'))
  tab.setAttribute('role', 'tab')
  tab.setAttribute('aria-selected', 'true')
  composer.setAttribute('inert', '')
  const frame = (id: string | undefined) =>
    wrap(
      <PopupFrame id={id} title="Settings" onClose={() => {}}>
        <p>Pages</p>
      </PopupFrame>,
    )
  const from = opener()
  act(() => root.render(frame('settings')))
  // The palette that opened it is gone.
  from.remove()
  act(() => root.render(frame(undefined)))
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]:not([data-sheet])')).toBeNull())
  await vi.waitFor(() => expect(document.activeElement).toBe(tab))
  composer.removeAttribute('inert')
})

test('the window opening into the workspace asks for the open chat’s message box (main.tsx)', () => {
  const main = readFileSync(join(import.meta.dirname, 'main.tsx'), 'utf8')
  // The intro handing off, or setup done or skipped.
  const close = main.slice(main.indexOf('const closeSetupScreen'), main.indexOf('}, [send, setSetupScreen, latest])'))
  expect(close).toContain('const { selectedId } = latest()')
  expect(close).toContain('if (selectedId) wantComposerFocus(selectedId)')
  // A window opening straight into the workspace (a reload): the first list of chats.
  const first = main.slice(main.indexOf('const knownChats'), main.indexOf('const newSpace = useCallback'))
  expect(first).toContain('if (!known && state.selectedId) wantComposerFocus(state.selectedId)')
})
