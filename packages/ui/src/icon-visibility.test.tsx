// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ExtensionInfo, PanelTab } from '@kothar/core/shared'
import { appCommands, type AppCommandsContext } from './app-commands.ts'
import { RightSidebar, type SidebarProps } from './right-sidebar.tsx'
import { forgetPanelIcons, ICON_DEFAULTS, iconShown, reloadIconChoices, rememberPanelIcons } from './icon-visibility.ts'
import { LeftSidebar } from './left-sidebar.tsx'
import { reloadSides } from './panel-sides.ts'
import { chooseSideTab, openPopup, setSideOpener } from './panel-tab.ts'
import { AppearancePage } from './settings/appearance.tsx'
import type { ChatView, State } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const space: ChatView = {
  id: 'space',
  name: 'Space',
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
}
const PANELS: PanelTab[] = [
  { extension: 'memory', id: 'memory', title: 'Memory', icon: 'book' },
  { extension: 'git', id: 'changes', title: 'Changes', icon: 'diff' },
  { extension: 'inspector', id: 'activity', title: 'Activity', icon: 'pulse' },
  { extension: 'notes', id: 'notes', title: 'Notes', icon: 'note', placement: 'popup', launcher: true },
]
const extension = (id: string, name: string, enabled = true) => ({ id, name, enabled }) as ExtensionInfo
const EXTENSIONS = [extension('memory', 'Memory'), extension('git', 'Git'), extension('inspector', 'Inspector'), extension('notes', 'Notes')]
const props: SidebarProps = {
  chatId: 'space',
  items: [],
  chats: [space],
  workFolder: { defaultPath: '/w', canSandbox: true },
  readOnly: false,
  connected: true,
  send: () => {},
  extensionUi: { chatId: 'space', panels: PANELS, commands: [] } satisfies State['extensionUi'],
}

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  localStorage.clear()
  reloadSides()
  reloadIconChoices()
  forgetPanelIcons()
  openPopup(null)
  chooseSideTab('right', 'extension:memory/memory')
  chooseSideTab('left', 'spaces')
  rememberPanelIcons(PANELS)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function render({ extensions = EXTENSIONS }: { extensions?: ExtensionInfo[] } = {}) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <div data-testid="left">
              <LeftSidebar panels={PANELS} nav={(l) => <><nav>the spaces list</nav>{l}</>} footer={null} body={props} />
            </div>
            <div data-testid="right">
              <RightSidebar {...props} />
            </div>
            <div data-testid="settings">
              <AppearancePage extensions={extensions} />
            </div>
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const part = (s: string) => host.querySelector<HTMLElement>(`[data-testid="${s}"]`)!
// The launchers on the left are labelled rows right below Home.
const launchers = () => [...part('left').querySelectorAll('[data-launcher-rows] [data-launcher-name]')].map((n) => n.textContent)
const row = (s: 'left' | 'right') =>
  [...part(s).querySelectorAll<HTMLButtonElement>('header [role="toolbar"] button')].map((b) => b.getAttribute('aria-label'))
const icons = () => part('settings').querySelector<HTMLElement>('#section-icons')!
const toggle = (name: string) => icons().querySelector<HTMLButtonElement>(`[role="switch"][aria-label="Show the ${name} icon"]`)!
const listed = () => [...icons().querySelectorAll('[role="switch"]')].map((s) => s.getAttribute('aria-label')!.replace(/^Show the (.*) icon$/, '$1'))
const showAll = () => [...icons().querySelectorAll('button')].find((b) => b.textContent === 'Show all')!
const click = (el: HTMLElement) => act(() => el.click())
const saved = () => JSON.parse(localStorage.getItem('kothar.iconsShown') ?? '{}')

test('Settings lists every icon with where it comes from; Spaces can’t be hidden', () => {
  render()
  // The Inbox isn't listed: it's a button in the top bar, not a sidebar icon.
  expect(listed()).toEqual(['Spaces', 'Memory', 'Changes', 'Activity', 'Notes'])
  expect(toggle('Spaces').disabled).toBe(true)
  expect(toggle('Memory').disabled).toBe(false)
  expect(toggle('Changes').disabled).toBe(false)
  expect(icons().querySelector('#setting-icon-extension-inspector-activity')!.textContent).toContain('Inspector · right sidebar')
  expect(icons().querySelector('#setting-icon-extension-notes-notes')!.textContent).toContain('Notes · left sidebar')
})

test('Activity starts hidden: listed in Settings with its switch off, not in the row', () => {
  expect(ICON_DEFAULTS['extension:inspector/activity']).toBe(false)
  render()
  expect(row('right')).toEqual(['Memory', 'Changes'])
  expect(toggle('Activity').getAttribute('aria-checked')).toBe('false')
  expect(saved()).toEqual({})
})

test('hiding an icon drops it from its row, keyed by its id; showing it again brings it back', () => {
  render()
  click(toggle('Activity'))
  expect(row('right')).toEqual(['Memory', 'Changes', 'Activity'])
  expect(saved()).toEqual({ 'extension:inspector/activity': true })
  click(toggle('Changes'))
  expect(row('right')).toEqual(['Memory', 'Activity'])
  expect(saved()).toEqual({ 'extension:inspector/activity': true, 'extension:git/changes': false })
  click(toggle('Notes'))
  // The Inbox stays: it can't be hidden.
  expect(launchers()).toEqual(['Inbox'])
  click(toggle('Changes'))
  expect(row('right')).toEqual(['Memory', 'Changes', 'Activity'])
  expect(toggle('Changes').getAttribute('aria-checked')).toBe('true')
})

test('Show all brings every hidden icon back, including one hidden by default, and is off when nothing is hidden', () => {
  render()
  expect(row('right')).toEqual(['Memory', 'Changes'])
  click(toggle('Changes'))
  click(toggle('Notes'))
  // Context alone: the right tab bar hides.
  expect(row('right')).toEqual([])
  expect(showAll().disabled).toBe(false)
  click(showAll())
  expect(row('right')).toEqual(['Memory', 'Changes', 'Activity'])
  expect(launchers()).toEqual(['Inbox', 'Notes'])
  expect(showAll().disabled).toBe(true)
})

test('a hidden panel still opens from ⌘P, and its icon stays in the row until another tab is chosen', () => {
  localStorage.setItem('kothar.iconsShown', JSON.stringify({ 'extension:git/changes': false }))
  reloadIconChoices()
  render()
  expect(row('right')).not.toContain('Changes')
  const noop = () => {}
  const context: AppCommandsContext = {
    chatId: 'space', panels: PANELS, commands: [], extensions: EXTENSIONS, connected: true, send: noop, scheme: 'dark',
    setScheme: noop, settingsPages: [], openSettings: noop, toggleSidebar: noop, toggleContext: noop, search: noop,
    inbox: noop, openMarketplace: noop, getStarted: noop, reportBug: noop, requestFeature: noop,
  }
  const opened: string[] = []
  setSideOpener((side) => opened.push(side))
  const show = appCommands(context).find((c) => c.label === 'Show Changes')!
  act(() => show.run())
  expect(opened).toEqual(['right'])
  expect(row('right')).toContain('Changes')
  expect(part('right').querySelector('[aria-label="Changes"]')!.getAttribute('aria-selected')).toBe('true')
  act(() => chooseSideTab('right', 'extension:memory/memory'))
  // Back to Context alone, so no tab bar.
  expect(row('right')).toEqual([])
  // Activity, hidden out of the box, opens from ⌘P the same way and keeps its place while open.
  act(() => appCommands(context).find((c) => c.label === 'Show Activity')!.run())
  expect(row('right')).toEqual(['Memory', 'Activity'])
  act(() => chooseSideTab('right', 'extension:memory/memory'))
  expect(row('right')).toEqual([])
})

test('saved ids no icon has are ignored; a turned-off extension’s icons aren’t listed', () => {
  localStorage.setItem('kothar.iconsShown', JSON.stringify({ 'extension:gone/panel': false, spaces: false, context: 'no' }))
  reloadIconChoices()
  render({ extensions: [extension('git', 'Git'), extension('inspector', 'Inspector', false), extension('notes', 'Notes')] })
  expect(part('left').textContent).toContain('the spaces list')
  expect(row('right')).toContain('Memory')
  expect(listed()).not.toContain('Activity')
  expect(iconShown('extension:gone/panel')).toBe(false)
  expect(showAll().disabled).toBe(true)
})

test('right-clicking an icon offers Hide icon; fixed icons offer nothing', () => {
  render()
  const spaces = part('left').querySelector<HTMLButtonElement>('header [aria-label="Spaces"]')
  if (spaces) {
    act(() => void spaces.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
    expect([...document.querySelectorAll('[role="menuitem"]')].some((i) => i.textContent === 'Hide icon')).toBe(false)
  }
  const changes = part('right').querySelector<HTMLButtonElement>('header [aria-label="Changes"]')!
  act(() => void changes.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })))
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((i) => i.textContent === 'Hide icon')!
  expect(item).toBeTruthy()
  act(() => {
    item.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    item.click()
  })
  expect(saved()).toEqual({ 'extension:git/changes': false })
  expect(row('right')).toEqual([])
})
