// @vitest-environment jsdom
import { act, useCallback, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AnimatePresence, domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { confirm, ConfirmDialog, Select, SidePanel } from './controls.tsx'
import { LeftSidebar } from './left-sidebar.tsx'
import { reloadSides } from './panel-sides.ts'
import { useSheetEscape } from './sheet.ts'
import { reloadShortcuts, useShortcuts } from './shortcuts.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLDivElement
let picked: string[]
let confirmed: boolean[]

beforeEach(() => {
  localStorage.clear()
  reloadSides()
  reloadShortcuts()
  picked = []
  confirmed = []
  Element.prototype.scrollIntoView = vi.fn()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
})

type Side = 'left' | 'right'

/** The app's frame in small: two sidebars that dock, or open one at a time over the chat. */
function Frame({ docked }: { docked: boolean }) {
  const [overlay, setOverlay] = useState<Side | null>(null)
  const [choice, setChoice] = useState('Folded')
  const close = useCallback(() => setOverlay(null), [])
  const flip = (side: Side) => setOverlay((open) => (open === side ? null : side))
  useSheetEscape(!docked && !!overlay, close)
  useShortcuts({ toggleSidebar: () => flip('left'), toggleContextPanel: () => flip('right') })
  return (
    <div>
      <AnimatePresence>{!docked && overlay && <div data-sheet-keep data-testid="backdrop" onClick={close} />}</AnimatePresence>
      <AnimatePresence initial={false}>
        {(docked || overlay === 'left') && (
          <SidePanel key="left" side="left" overlay={!docked}>
            <aside>
              <LeftSidebar panels={[]} nav={(l) => <><button>storefront</button>{l}</>} footer={null} hide={docked ? undefined : close} />
            </aside>
          </SidePanel>
        )}
      </AnimatePresence>
      <main>
        <button onClick={() => flip('left')}>Show left</button>
        <button onClick={() => flip('right')}>Show right</button>
        <textarea aria-label="Message" />
      </main>
      <AnimatePresence initial={false}>
        {(docked || overlay === 'right') && (
          <SidePanel key="right" side="right" overlay={!docked}>
            <aside>
              <button role="tab" aria-selected="false">General</button>
              <button role="tab" aria-selected="true">Context</button>
              <Select label="Steps" value={choice} options={[{ value: 'Folded', label: 'Folded' }, { value: 'Open', label: 'Open' }]} onChange={(v) => (picked.push(v), setChoice(v))} />
              <button onClick={() => void confirm({ text: 'Forget this?', ok: 'Forget' }).then((ok) => confirmed.push(ok))}>Forget</button>
            </aside>
          </SidePanel>
        )}
      </AnimatePresence>
      <ConfirmDialog />
    </div>
  )
}

const render = (docked = false) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <Frame docked={docked} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)))
const sheet = (side: Side) => document.querySelector<HTMLElement>(`[data-sheet][aria-label="${side === 'left' ? 'Left' : 'Right'} sidebar"]`)
const button = (name: string) => [...document.querySelectorAll<HTMLElement>('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name)!
const focused = () => document.activeElement as HTMLElement
const mac = /Mac/.test(navigator.platform)
const key = (k: string, init: KeyboardEventInit = {}) =>
  act(() => void (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })))
const shortcut = (code: 'BracketLeft' | 'BracketRight') => key(code === 'BracketLeft' ? '[' : ']', { code, metaKey: mac, ctrlKey: !mac })
const inert = () => [...document.querySelectorAll('[inert]')]

async function openBy(how: 'toggle' | 'shortcut', side: Side) {
  const box = document.querySelector<HTMLTextAreaElement>('textarea')!
  const opener = how === 'toggle' ? button(side === 'left' ? 'Show left' : 'Show right') : box
  act(() => opener.focus())
  if (how === 'toggle') act(() => opener.click())
  else shortcut(side === 'left' ? 'BracketLeft' : 'BracketRight')
  await settle()
  return opener
}

// The left sheet's only tab is Spaces, so it has no tab bar: focus goes to its first control, the close button.
test.each([
  ['toggle', 'left', 'Left sidebar'],
  ['shortcut', 'left', 'Left sidebar'],
  ['toggle', 'right', 'Context'],
  ['shortcut', 'right', 'Context'],
] as const)('opened by its %s, the %s sheet takes focus on its open tab, or its first control', async (how, side, tab) => {
  render()
  await openBy(how, side)
  expect(sheet(side)?.getAttribute('role')).toBe('dialog')
  expect(sheet(side)?.getAttribute('aria-modal')).toBe('true')
  expect(focused().getAttribute('role')).toBe(side === 'left' ? null : 'tab')
  expect(focused().getAttribute('aria-label') ?? focused().textContent).toContain(tab)
  expect(sheet(side)!.contains(focused())).toBe(true)
})

test('while a sheet is open the rest of the app is inert, but not the backdrop; closing it lifts that', async () => {
  render()
  await openBy('shortcut', 'right')
  const main = document.querySelector('main')!
  expect(main.closest('[inert]')).not.toBeNull()
  expect(sheet('right')!.closest('[inert]')).toBeNull()
  expect(document.querySelector('[data-testid="backdrop"]')!.closest('[inert]')).toBeNull()
  key('Escape')
  await settle()
  expect(inert()).toEqual([])
})

test('docked sidebars are plain regions, and nothing goes inert', async () => {
  render(true)
  await settle()
  expect(document.querySelector('[data-sheet]')).toBeNull()
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(inert()).toEqual([])
  expect(button('Left sidebar')).toBeUndefined()
})

test.each(['toggle', 'shortcut'] as const)('Esc closes a sheet opened by its %s and gives focus back to the opener', async (how) => {
  render()
  const opener = await openBy(how, 'left')
  key('Escape')
  await settle()
  expect(sheet('left')).toBeNull()
  expect(focused()).toBe(opener)
})

test('the left sheet has a named close toggle, which closes it and gives focus back', async () => {
  render()
  const opener = await openBy('toggle', 'left')
  const close = sheet('left')!.querySelector<HTMLButtonElement>('header button[aria-label="Left sidebar"]')!
  expect(close.getAttribute('aria-expanded')).toBe('true')
  act(() => close.focus())
  act(() => close.click())
  await settle()
  expect(sheet('left')).toBeNull()
  expect(focused()).toBe(opener)
})

test('a click on the backdrop closes the sheet and gives focus back', async () => {
  render()
  const opener = await openBy('shortcut', 'right')
  act(() => document.querySelector<HTMLElement>('[data-testid="backdrop"]')!.click())
  await settle()
  expect(sheet('right')).toBeNull()
  expect(focused()).toBe(opener)
})

test('a Select inside a sheet opens, picks, and its Esc closes only the Select', async () => {
  render()
  await openBy('shortcut', 'right')
  const trigger = sheet('right')!.querySelector<HTMLButtonElement>('[aria-label="Steps"]')!
  act(() => trigger.focus())
  act(() => void trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  act(() => trigger.click())
  expect(document.querySelector('[role="listbox"]')!.closest('[inert]')).toBeNull()
  key('Escape')
  await settle()
  expect(document.querySelector('[role="listbox"]')).toBeNull()
  expect(sheet('right')).not.toBeNull()
  act(() => void trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  act(() => trigger.click())
  const open = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent?.includes('Open'))!
  act(() => {
    open.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
    open.click()
  })
  await settle()
  expect(picked).toEqual(['Open'])
  expect(sheet('right')).not.toBeNull()
})

test('a confirm asked from inside a sheet can be answered, and Esc there leaves the sheet open', async () => {
  render()
  await openBy('shortcut', 'right')
  act(() => button('Forget').click())
  await settle()
  const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]')!
  expect(dialog.closest('[inert]')).toBeNull()
  key('Escape')
  await settle()
  expect(confirmed).toEqual([false])
  expect(sheet('right')).not.toBeNull()
  act(() => button('Forget').click())
  await settle()
  const ok = [...document.querySelectorAll<HTMLElement>('[role="alertdialog"] button')].find((b) => b.textContent === 'Forget')!
  act(() => ok.click())
  await settle()
  expect(confirmed).toEqual([false, true])
})

test('switching from one sheet to the other keeps the first opener', async () => {
  render()
  const opener = await openBy('shortcut', 'left')
  shortcut('BracketRight')
  await settle()
  expect(sheet('left')).toBeNull()
  expect(sheet('right')!.contains(focused())).toBe(true)
  key('Escape')
  await settle()
  expect(focused()).toBe(opener)
})
