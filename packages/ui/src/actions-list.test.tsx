// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ExtensionAction, ExtensionMenuItem, ExtensionView } from '@kothar/extension-api'
import { ActionsScope, arrange, SEARCH_FROM, usableKeys } from './actions-list.tsx'
import { ExtensionViewer } from './extension-view.tsx'
import { formatBinding, normalize, reloadShortcuts, setBinding, shortcutActions } from './shortcuts.ts'
import { currentPopup, openPopup } from './panel-tab.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
const sent: ExtensionAction[] = []
beforeEach(() => {
  sent.length = 0
  localStorage.clear()
  reloadShortcuts()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  delete window.kothar
})

const ITEMS: ExtensionMenuItem[] = [
  { label: 'Delete…', action: { name: 'delete' }, danger: true, keys: 'Mod+Shift+Backspace' },
  { label: 'Open in browser', action: { name: 'browser' }, keys: 'Mod+Shift+B' },
  { type: 'divider' },
  { label: 'Rename…', action: { name: 'rename' }, keys: 'Mod+P' },
  { label: 'Show folder', action: { name: 'folder' }, keys: 'Mod+C' },
]

const view = (items = ITEMS): ExtensionView => ({
  type: 'stack',
  children: [
    { type: 'search', action: 'search', label: 'Search notes' },
    { type: 'actions', label: 'Actions for Plan.md', items },
  ],
})

const show = (node: ExtensionView, scoped = true) => {
  const viewer = <ExtensionViewer view={node} act={(action) => sent.push(action)} />
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>{scoped ? <ActionsScope>{viewer}</ActionsScope> : viewer}</Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const button = () => host.querySelector<HTMLButtonElement>('[data-actions-button]')
const list = () => document.querySelector<HTMLElement>('[role="listbox"]')
const rows = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')]
const names = () => rows().map((row) => row.textContent)
const search = () => document.querySelector<HTMLInputElement>('[data-actions-search]')!

function press(target: Element, key: string, init: KeyboardEventInit = {}) {
  const code = key.length === 1 ? `Key${key.toUpperCase()}` : key
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ...init }))
  })
}

function type(text: string) {
  const input = search()
  act(() => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    set.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function open() {
  act(() => {
    button()!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
    button()!.click()
  })
}

test('the button reads Actions with its keys, and names the list for screen readers', () => {
  show(view())
  expect(button()?.textContent).toBe('ActionsCtrl+K')
  expect(button()?.getAttribute('aria-label')).toBe('Actions for Plan.md')
})

test('the Actions keys are a shortcut of their own, remappable, and the button shows the new keys', () => {
  expect(shortcutActions().find((a) => a.id === 'actions')?.defaultKeys).toBe('Mod+K')
  setBinding('actions', 'Mod+J')
  show(view())
  expect(button()?.textContent).toBe('ActionsCtrl+J')
})

test('a click opens the list with the search focused, danger entries last under a divider', () => {
  show(view())
  open()
  expect(list()?.getAttribute('aria-label')).toBe('Actions for Plan.md')
  expect(document.activeElement).toBe(search())
  // Delete… moves to the end; the extension's own dividers go, and one goes above the danger entries.
  expect(rows().map((row) => row.firstElementChild?.textContent)).toEqual(['Open in browser', 'Rename…', 'Show folder', 'Delete…'])
  expect(rows()[3]!.dataset.danger).toBe('true')
  expect(rows()[3]!.className).toContain('before:border-t')
  expect(rows()[3]!.className).toContain('text-red')
})

test('each row shows its keys, unless an app shortcut or text editing has them', () => {
  show(view())
  open()
  // Mod+P is the command palette's; Mod+C is copy. Neither shows.
  expect(names()).toEqual(['Open in browserCtrl+Shift+B', 'Rename…', 'Show folder', 'Delete…Ctrl+Shift+Backspace'])
})

test('typing filters by name, ↓ moves the highlight and ↵ runs it', () => {
  show(view())
  open()
  type('er')
  expect(rows().map((row) => row.firstElementChild?.textContent)).toEqual(['Open in browser', 'Show folder'])
  expect(rows()[0]!.getAttribute('aria-selected')).toBe('true')
  press(search(), 'ArrowDown')
  expect(rows()[1]!.getAttribute('aria-selected')).toBe('true')
  expect(search().getAttribute('aria-activedescendant')).toBe(rows()[1]!.id)
  press(search(), 'Enter')
  expect(sent).toEqual([{ name: 'folder' }])
  expect(list()).toBeNull()
})

test('while searching there is no divider, and nothing matching says so', () => {
  show(view())
  open()
  type('e')
  expect(rows().some((row) => row.className.includes('before:border-t'))).toBe(false)
  type('zzzz')
  expect(rows()).toEqual([])
  expect(document.body.textContent).toContain('No actions match')
})

test('Esc closes the list without running anything', () => {
  show(view())
  open()
  press(search(), 'Escape')
  expect(list()).toBeNull()
  expect(sent).toEqual([])
})

test('a click on a row runs it', () => {
  show(view())
  open()
  act(() => rows()[0]!.click())
  expect(sent).toEqual([{ name: 'browser' }])
})

test('⌘K opens the list from anywhere in the scope, and closes it again', () => {
  show(view())
  const field = host.querySelector('input')!
  press(field, 'k', { ctrlKey: true })
  expect(list()).not.toBeNull()
  press(search(), 'k', { ctrlKey: true })
  expect(list()).toBeNull()
})

test('outside a scope ⌘K does nothing, and the button still works', () => {
  show(view(), false)
  press(host.querySelector('input')!, 'k', { ctrlKey: true })
  expect(list()).toBeNull()
  open()
  expect(list()).not.toBeNull()
})

test("an entry's own keys run it from anywhere in the scope; taken keys run nothing", () => {
  show(view())
  const field = host.querySelector('input')!
  press(field, 'b', { ctrlKey: true, shiftKey: true })
  expect(sent).toEqual([{ name: 'browser' }])
  press(field, 'p', { ctrlKey: true })
  press(field, 'c', { ctrlKey: true })
  expect(sent).toEqual([{ name: 'browser' }])
})

test('an entry that picks a path is disabled in a browser tab, with why on hover and for screen readers, and runs nothing', () => {
  show(view([{ label: 'Import…', action: { name: 'import' }, pick: { kind: 'folder' } }, { label: 'Show folder', action: { name: 'folder' } }]))
  open()
  expect(rows()[0]!.getAttribute('aria-disabled')).toBe('true')
  expect(rows().map((row) => row.getAttribute('aria-description'))).toEqual(['Needs the desktop app', null])
  expect(rows()[0]!.textContent).toBe('Import…')
  act(() => rows()[0]!.click())
  expect(sent).toEqual([])
})

test('in the desktop app a pick entry sends the picked path', async () => {
  window.kothar = { pickFolder: async () => '/tmp/notes' } as unknown as typeof window.kothar
  show(view([{ label: 'Import…', action: { name: 'import' }, pick: { kind: 'folder' } }]))
  open()
  await act(async () => rows()[0]!.click())
  expect(sent).toEqual([{ name: 'import', value: '/tmp/notes' }])
})

test('with no entries it draws nothing', () => {
  show(view([{ type: 'divider' }]))
  expect(button()).toBeNull()
})

test('usableKeys takes free combinations with Mod, Ctrl or Alt only', () => {
  const none = {}
  expect(usableKeys('Mod+Shift+C', none)).toBe('Mod+Shift+C')
  expect(usableKeys('Alt+E', none)).toBe('Alt+E')
  expect(usableKeys('E', none)).toBeUndefined()
  expect(usableKeys('Shift+E', none)).toBeUndefined()
  expect(usableKeys('Mod+V', none)).toBeUndefined()
  expect(usableKeys('Mod+B', none)).toBeUndefined()
  expect(usableKeys('Mod+Backspace', none)).toBeUndefined()
  expect(usableKeys('Alt+ArrowLeft', none)).toBeUndefined()
  expect(usableKeys('Mod+E', { search: 'Mod+E' })).toBeUndefined()
  expect(usableKeys('not keys', none)).toBeUndefined()
  expect(usableKeys(undefined, none)).toBeUndefined()
})

test('arrange keeps the order but puts danger entries last', () => {
  const { entries, firstDanger } = arrange(ITEMS)
  expect(entries.map((e) => e.label)).toEqual(['Open in browser', 'Rename…', 'Show folder', 'Delete…'])
  expect(firstDanger).toBe(3)
  expect(arrange([{ label: 'Delete', action: { name: 'd' }, danger: true }]).firstDanger).toBe(-1)
})

// ─── An entry that opens a popup (ExtensionMenuItem.popup), such as an artifact's Expand on ⌘⇧F ──────────────────

const EXPAND: ExtensionMenuItem = { label: 'Expand', action: { name: 'expand', value: 1 }, popup: 'page', keys: 'Mod+Shift+F' }

const showFor = (extension: string, node: ExtensionView) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <ActionsScope>
              <ExtensionViewer extension={extension} view={node} act={(action) => sent.push(action)} />
            </ActionsScope>
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )

test('⌘⇧F (Ctrl+Shift+F off macOS) is free: no app shortcut has it, so an entry may', () => {
  expect(shortcutActions().some((a) => a.defaultKeys && normalize(a.defaultKeys) === 'Mod+Shift+F')).toBe(false)
  expect(usableKeys('Mod+Shift+F')).toBe('Mod+Shift+F')
})

test("an entry's popup opens after its action is sent, from a click and from its keys", () => {
  showFor('artifacts', view([EXPAND, { label: 'Show folder', action: { name: 'folder' } }]))
  open()
  expect(rows()[0]!.textContent).toContain('Expand')
  expect(rows()[0]!.textContent).toContain(formatBinding('Mod+Shift+F'))
  act(() => rows()[0]!.click())
  expect(sent).toEqual([{ name: 'expand', value: 1 }])
  expect(currentPopup()).toBe('extension:artifacts/page')
  act(() => openPopup(null))

  press(host.querySelector('input')!, 'F', { ctrlKey: true, shiftKey: true })
  expect(sent).toEqual([
    { name: 'expand', value: 1 },
    { name: 'expand', value: 1 },
  ])
  expect(currentPopup()).toBe('extension:artifacts/page')
  act(() => openPopup(null))
})

test("a ⋯ menu's entry opens its popup too", async () => {
  showFor('artifacts', { type: 'menu', label: 'More', items: [EXPAND] })
  act(() => host.querySelector<HTMLButtonElement>('button')!.click())
  const row = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((r) => r.textContent?.includes('Expand'))!
  await act(async () => row.click())
  expect(sent).toEqual([{ name: 'expand', value: 1 }])
  expect(currentPopup()).toBe('extension:artifacts/page')
  act(() => openPopup(null))
})

test("an icon button's tooltip names the keys its Actions entry has, and none it couldn't have", () => {
  showFor('artifacts', {
    type: 'row',
    children: [
      { type: 'button', label: 'Expand', icon: 'maximize', action: { name: 'expand' }, popup: 'page', keys: 'Mod+Shift+F' },
      { type: 'button', label: 'Copy it', icon: 'copy', action: { name: 'copy' }, keys: 'Mod+C' },
    ],
  })
  const hint = (icon: string) => host.querySelector(`[data-icon-button="${icon}"]`)!
  // Tabbed to: a tooltip opens on focus the user moved there.
  act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' })))
  act(() => (hint('maximize') as HTMLElement).focus())
  expect(tooltipText()).toBe(`Expand (${formatBinding('Mod+Shift+F')})`)
  act(() => (hint('maximize') as HTMLElement).blur())
  act(() => (hint('copy') as HTMLElement).focus())
  expect(tooltipText()).toBe('Copy it')
})

function tooltipText() {
  return document.querySelector('[role="tooltip"]')?.textContent ?? null
}

test('a short list opens without a search field: the list takes focus and the same keys', () => {
  const one: ExtensionMenuItem[] = [{ label: 'Delete', action: { name: 'delete' }, danger: true }]
  show(view(one))
  open()
  // A reply's ⋯ with only Delete showed a search box for its one entry.
  expect(document.querySelector('[data-actions-search]')).toBeNull()
  expect(document.activeElement).toBe(list())
  expect(list()!.getAttribute('aria-activedescendant')).toBe(rows()[0]!.id)
  act(() => void list()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(sent).toEqual([{ name: 'delete' }])
})

test(`lists of ${SEARCH_FROM} or more keep the search field`, () => {
  show(view())
  open()
  expect(rows()).toHaveLength(SEARCH_FROM)
  expect(document.activeElement).toBe(search())
  expect(list()!.hasAttribute('tabindex')).toBe(false)
})

test('arrows move through a short list without a field, wrapping at the ends', () => {
  const three: ExtensionMenuItem[] = [
    { label: 'Copy', action: { name: 'copy' } },
    { label: 'Edit', action: { name: 'edit' } },
    { label: 'Delete', action: { name: 'delete' }, danger: true },
  ]
  show(view(three))
  open()
  const key = (k: string) => act(() => void list()!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })))
  key('ArrowUp')
  expect(list()!.getAttribute('aria-activedescendant')).toBe(rows()[2]!.id)
  key('ArrowDown')
  key('Enter')
  expect(sent).toEqual([{ name: 'copy' }])
})

test('typing in a short list moves the highlight to the entry that starts with it, as in a Mac menu', () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(10_000)
  show(view([
    { label: 'Rename', action: { name: 'rename' } },
    { label: 'Pin', action: { name: 'pin' } },
    { label: 'Réglages du projet', action: { name: 'settings' } },
  ]))
  open()
  const key = (k: string, more = {}) => {
    const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more })
    act(() => void list()!.dispatchEvent(e))
    return e.defaultPrevented
  }
  const at = () => rows().find((r) => r.getAttribute('aria-selected') === 'true')!.textContent
  const type = (text: string) => [...text].forEach((k) => key(k))
  type('Pi')
  expect(at()).toBe('Pin')
  expect(list()!.getAttribute('aria-activedescendant')).toBe(rows()[1]!.id)
  // Nothing starts with it: it stays, and what follows quickly still counts with it.
  type('r')
  expect(at()).toBe('Pin')
  // After a pause it starts over; accents and capitals don't matter, and a space goes on with a name.
  now.mockReturnValue(20_000)
  type('REGLAGES DU')
  expect(at()).toBe('Réglages du projet')
  now.mockReturnValue(30_000)
  // Not a letter typed: a space first, or a key with ⌘, Ctrl or Alt.
  expect([key(' '), key('p', { metaKey: true }), key('p', { ctrlKey: true }), key('p', { altKey: true })]).toEqual([false, false, false, false])
  expect(at()).toBe('Réglages du projet')
  type('p')
  key('ArrowUp')
  expect(at()).toBe('Rename')
  now.mockReturnValue(40_000)
  type('pin')
  key('Enter')
  expect(sent).toEqual([{ name: 'pin' }])
  now.mockRestore()
})

test('typing in a short list passes over an entry that’s off', () => {
  show(view([
    { label: 'Copy', action: { name: 'copy' } },
    { label: 'Open chat', action: { name: 'open' }, disabled: true, hint: 'It’s gone' },
    { label: 'Open file', action: { name: 'file' } },
  ]))
  open()
  act(() => void list()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', bubbles: true })))
  expect(rows().find((r) => r.getAttribute('aria-selected') === 'true')!.textContent).toContain('Open file')
})

test('the Actions popover is a dialog named for its list', () => {
  show(view())
  open()
  const popover = list()!.closest('[role="dialog"]')!
  expect(popover.getAttribute('aria-label')).toBe('Actions for Plan.md')
})
