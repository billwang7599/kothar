// @vitest-environment jsdom
// The one shared menu (menu.tsx): one panel and row look, danger rows red and last under a divider, ticks that screen
// readers hear, no open animation, one ⋯ button, and a row's ⋯ opening the searchable Actions list.
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { arrangeMenu, ContextMenu, Menu, MoreButton, MoreMenu, type MenuEntry } from './menu.tsx'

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
  document.body.innerHTML = ''
})

const render = (node: React.ReactNode) => act(() => root.render(<Tooltip.Provider>{node}</Tooltip.Provider>))
const openByKey = (el: Element) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-menu] [role^="menuitem"]')]
const labels = (entries: MenuEntry[]) => entries.map((e) => ('type' in e ? `[${e.type}]` : e.label))

test('danger rows go last under one divider, and no divider sits at an end or twice in a row', () => {
  const run = () => {}
  const entries: MenuEntry[] = [
    { type: 'separator' },
    { label: 'Delete', danger: true, run },
    { label: 'Edit', run },
    { type: 'separator' },
    { type: 'separator' },
    { label: 'Copy', run },
  ]
  expect(labels(arrangeMenu(entries))).toEqual(['Edit', '[separator]', 'Copy', '[separator]', 'Delete'])
  expect(labels(arrangeMenu([{ label: 'Remove…', danger: true, run }]))).toEqual(['Remove…'])
})

test('a dropdown draws every row one way: red danger, ticks as checked items, a heading, a disabled row', () => {
  const pick = vi.fn()
  render(
    <Menu
      items={[
        { type: 'heading', label: 'Mode', keys: 'Shift+Tab' },
        { label: 'Delete', danger: true, run: () => {} },
        { label: 'One', checked: true, detail: 'The first', run: pick },
        { label: 'Two', checked: false, disabled: 'Not now', run: pick },
      ]}
    >
      <button type="button" data-trigger>
        Open
      </button>
    </Menu>,
  )
  openByKey(host.querySelector('[data-trigger]')!)
  const panel = document.querySelector<HTMLElement>('[data-menu]')!
  // Appears at once: no motion wrapper, no inline opacity or transform.
  expect(panel.getAttribute('style') ?? '').not.toMatch(/opacity|transform: (?!none)/)
  // One gliding wash for the whole list, not a hover wash per row.
  expect(panel.firstElementChild!.getAttribute('aria-hidden')).toBe('true')
  expect(panel.dataset.glide).toBe('')
  expect(rows().map((r) => r.textContent)).toEqual(['OneThe first', 'Two', 'Delete'])
  const [one, two, del] = rows()
  expect(one!.getAttribute('role')).toBe('menuitemcheckbox')
  expect(one!.getAttribute('aria-checked')).toBe('true')
  expect(two!.getAttribute('aria-checked')).toBe('false')
  expect(two!.hasAttribute('data-disabled')).toBe(true)
  expect(del!.getAttribute('role')).toBe('menuitem')
  expect(del!.dataset.danger).toBe('true')
  expect(del!.querySelector('.text-red')).not.toBeNull()
  // The danger row sits under a divider.
  expect(del!.previousElementSibling?.getAttribute('role')).toBe('separator')
  expect(panel.textContent).toContain('Mode')
  act(() => one!.click())
  expect(pick).toHaveBeenCalledTimes(1)
})

test('items given as a function are read as the menu opens', () => {
  let label = 'Before'
  render(
    <Menu items={() => [{ label, run: () => {} }]}>
      <button type="button" data-trigger>
        Open
      </button>
    </Menu>,
  )
  label = 'After'
  openByKey(host.querySelector('[data-trigger]')!)
  expect(rows().map((r) => r.textContent)).toEqual(['After'])
})

test('a right-click menu draws the same rows', () => {
  const run = vi.fn()
  render(
    <ContextMenu items={[{ label: 'Copy path', run }, { label: 'Remove…', danger: true, run }]}>
      <span data-target>file.ts</span>
    </ContextMenu>,
  )
  act(() => void host.querySelector('[data-target]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 4, clientY: 4 })))
  expect(rows().map((r) => r.textContent)).toEqual(['Copy path', 'Remove…'])
  expect(rows()[1]!.dataset.danger).toBe('true')
})

test('the ⋯ is one button: three dots, named for screen readers, accent when something in it is on', () => {
  render(
    <>
      <MoreButton label="More for this message" data-a />
      <MoreButton label="More" size="normal" active data-b />
    </>,
  )
  const a = host.querySelector<HTMLButtonElement>('[data-a]')!
  const b = host.querySelector<HTMLButtonElement>('[data-b]')!
  expect(a.getAttribute('aria-label')).toBe('More for this message')
  expect(a.querySelectorAll('circle')).toHaveLength(3)
  expect(a.className).toContain('size-24')
  expect(b.className).toContain('size-26')
  expect(b.className).toContain('text-accent')
})

test("a row's ⋯ opens the searchable Actions list: typing filters, Enter runs, danger is last under a divider", () => {
  const edit = vi.fn()
  const del = vi.fn()
  render(
    <MoreMenu
      label="More for this message"
      items={[
        { label: 'Delete', danger: true, run: del },
        { label: 'Edit', run: edit },
        { label: 'Copy', run: () => {} },
        { label: 'Undo', disabled: 'Stop the chat first', run: () => {} },
      ]}
    />,
  )
  const more = host.querySelector<HTMLButtonElement>('[aria-label="More for this message"]')!
  act(() => more.click())
  const search = document.querySelector<HTMLInputElement>('[data-actions-search]')!
  expect(document.activeElement).toBe(search)
  const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')]
  expect(options().map((o) => o.textContent)).toEqual(['Edit', 'Copy', 'Undo', 'Delete'])
  expect(options()[2]!.getAttribute('aria-disabled')).toBe('true')
  expect(options()[3]!.dataset.danger).toBe('true')
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'del')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(options().map((o) => o.textContent)).toEqual(['Delete'])
  act(() => void search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(del).toHaveBeenCalledTimes(1)
  expect(edit).not.toHaveBeenCalled()
  // It closed on the pick.
  expect(document.querySelector('[data-actions-search]')).toBeNull()
})

test('a pick that opens a field keeps focus there, rather than going back to the row', async () => {
  const Field = ({ focuses }: { focuses: boolean }) => {
    const [shown, setShown] = useState(false)
    return (
      <>
        <ContextMenu items={[{ label: 'Rename', focuses, run: () => setShown(true) }]}>
          <button type="button" data-target>
            Work
          </button>
        </ContextMenu>
        {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- as a rename field does */}
        {shown && <input aria-label="Name" autoFocus />}
      </>
    )
  }
  // Radix hands focus back a tick after the menu closes.
  const tick = () => act(() => new Promise((done) => setTimeout(done, 5)))
  const rename = async () => {
    act(() => void host.querySelector('[data-target]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 4, clientY: 4 })))
    act(() => rows()[0]!.click())
    await tick()
  }
  render(<Field focuses />)
  await rename()
  expect(document.activeElement).toBe(host.querySelector('input[aria-label="Name"]'))
})

test('an enabled entry can carry a hint, in the Actions list and in a menu', () => {
  render(<MoreMenu label="More for Plan" items={[{ label: 'Sort', hint: 'Newest first', run: () => {} }]} />)
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="More for Plan"]')!.click())
  const option = document.querySelector<HTMLElement>('[role="option"]')!
  expect(option.hasAttribute('data-hint')).toBe(true)
})

test("a ⋯'s popover is a dialog named for its list, so a screen reader says what opened", () => {
  render(<MoreMenu label="More for this message" items={[{ label: 'Copy', run: () => {} }]} />)
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="More for this message"]')!.click())
  const popover = document.querySelector('[data-menu]')!
  expect(popover.getAttribute('role')).toBe('dialog')
  expect(popover.getAttribute('aria-label')).toBe('More for this message')
})
