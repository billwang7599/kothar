// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { LAUNCHER_PLACES, placedLaunchers, placeLaunchers, reloadLaunchers, useLauncherPlace, type LauncherPlace } from './launchers.ts'
import { ChatNav, NameDialog, SidebarFooter, type Launcher, type NameRequest } from './sidebar.tsx'
import { LeftSidebar } from './left-sidebar.tsx'
import { reloadSides } from './panel-sides.ts'
import { currentPopup, openPopup } from './panel-tab.ts'
import type { PanelTab } from '@kothar/core/shared'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement

beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const chat = (change: Partial<ChatView>): ChatView => ({
  id: 'c1',
  name: 'demo',
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
  ...change,
})

const HOME = chat({ id: 'main', name: 'Home', extension: 'home', createdAt: '2025-01-01T00:00:00.000Z' })
const SPACE = chat({ id: 's1', name: 'Kothar' })
const WORKER = chat({ id: 'w1', name: 'Worker', parentId: 's1', worker: true })

function render(chats: ChatView[], selected: string[] = []) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <ChatNav
              chats={chats}
              selectedId=""
              connected
              send={() => {}}
              select={(id) => selected.push(id)}
              askName={() => {}}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const spaces = () => container.querySelector('[role="group"][aria-labelledby="spaces-label"]')!
const names = (el: Element) => [...el.querySelectorAll('button[aria-description]')].map((b) => b.textContent)
const rowOf = (name: string) =>
  [...container.querySelectorAll('button[aria-description]')].find((b) => b.textContent === name) as HTMLButtonElement

test('Home sits above the spaces, outside their section, and still selects; Home and workers get no row menu', () => {
  const selected: string[] = []
  render([SPACE, WORKER, HOME], selected)
  expect(container.querySelector('#spaces-label')?.textContent).toBe('spaces')
  expect(names(spaces())).toEqual(['Kothar', 'Worker'])
  const home = rowOf('Home')
  expect(spaces().contains(home)).toBe(false)
  expect(home.compareDocumentPosition(spaces()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(home.querySelector('svg')).not.toBeNull()
  expect(container.querySelector('[aria-label="More for Home"]')).toBeNull()
  expect(container.querySelector('[aria-label="More for Kothar"]')).not.toBeNull()
  expect(container.querySelector('[aria-label="More for Worker"]')).toBeNull()
  act(() => home.click())
  expect(selected).toEqual(['main'])
})

test('with Home off, only the spaces show', () => {
  render([SPACE, WORKER])
  expect(rowOf('Home')).toBeUndefined()
  expect(names(spaces())).toEqual(['Kothar', 'Worker'])
  expect(names(container)).toEqual(names(spaces()))
})

function Sidebar({ connected }: { connected: boolean }) {
  const [request, setRequest] = useState<NameRequest | null>(null)
  return (
    <>
      <ChatNav
        chats={[SPACE]}
        selectedId=""
        connected={connected}
        send={() => {}}
        select={() => {}}
        askName={setRequest}
        newSpaceKeys="Mod+N"
      />
      <SidebarFooter settingsKeys="Mod+," openSettings={() => {}} />
      <NameDialog request={request} connected={connected} send={() => {}} close={() => setRequest(null)} />
    </>
  )
}

function renderSidebar(connected = true) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <Sidebar connected={connected} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const buttonsEnding = (label: string) =>
  [...container.querySelectorAll('button')].filter((b) => b.textContent?.endsWith(label)) as HTMLButtonElement[]

test('the sidebar has one New space button, under the spaces; it opens the name dialog and is off while disconnected', () => {
  renderSidebar()
  const [newSpace, ...more] = buttonsEnding('New space')
  expect(more).toEqual([])
  expect(newSpace!.closest('nav')).not.toBeNull()
  expect(newSpace!.hasAttribute('data-hint')).toBe(true)
  // Full width like the space rows, label on the left: the tooltip adds no wrapper around it.
  expect(newSpace!.parentElement!.tagName).toBe('NAV')
  expect(newSpace!.className).toContain('w-full')
  expect(newSpace!.className).not.toContain('self-end')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  act(() => newSpace!.click())
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  renderSidebar(false)
  expect(buttonsEnding('New space')[0]!.disabled).toBe(true)
  expect(buttonsEnding('Settings')[0]!.disabled).toBe(false)
})

const opened: string[] = []
const NOTES: Launcher = { key: 'extension:notes/notes', label: 'Notes', keys: 'Mod+Shift+N', open: () => opened.push('notes') }
const ARTIFACTS: Launcher = { key: 'extension:artifacts/library', label: 'Artifacts', open: () => opened.push('artifacts') }
const PANELS: PanelTab[] = [
  { extension: 'notes', id: 'notes', title: 'Notes', icon: 'note', placement: 'popup', launcher: true },
  { extension: 'artifacts', id: 'library', title: 'Artifacts', icon: 'layers', placement: 'popup', launcher: true },
]

// The sidebar as main.tsx puts it together: the icon row, the chats, then the footer, with launchers where the user
// put them: icons in the row at the top, rows above Settings at the bottom.
function WithLaunchers() {
  const { bottom } = placedLaunchers(useLauncherPlace(), [NOTES, ARTIFACTS])
  return (
    <LeftSidebar
      panels={PANELS}
      nav={<ChatNav chats={[SPACE, HOME]} selectedId="" connected send={() => {}} select={() => {}} askName={() => {}} />}
      footer={<SidebarFooter openSettings={() => {}} launchers={bottom} />}
    />
  )
}

function renderLaunchers() {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <WithLaunchers />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const launcherButton = (label: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent === label) as HTMLButtonElement | undefined
const launcherIcon = (label: string) => container.querySelector<HTMLButtonElement>(`header button[aria-label="${label}"]`)
const follows = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

test('launchers sit at the top by default: icons in the row after Spaces, apart from Settings; they open their popup', () => {
  localStorage.clear()
  reloadLaunchers()
  reloadSides()
  openPopup(null)
  renderLaunchers()
  const notes = launcherIcon('Notes')!
  const artifacts = launcherIcon('Artifacts')!
  const row = [...container.querySelectorAll('header [role="toolbar"] button')].map((b) => b.getAttribute('aria-label'))
  expect(row).toEqual(['Spaces', 'Inbox', 'Notes', 'Artifacts'])
  expect(follows(notes, rowOf('Home'))).toBe(true)
  // No text rows for them in the list, and Settings is alone at the bottom.
  expect(launcherButton('Notes')).toBeUndefined()
  const footer = buttonsEnding('Settings')[0]!.parentElement!.closest('div.flex-col')!
  expect([...footer.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['⚙Settings'])
  // Each has its name (and keys, where it has them) on hover; they open popups, so they're never a selected tab.
  expect(notes.hasAttribute('data-hint')).toBe(true)
  expect(notes.getAttribute('aria-haspopup')).toBe('dialog')
  expect(notes.getAttribute('role')).toBeNull()
  act(() => notes.click())
  expect(currentPopup()).toBe('extension:notes/notes')
  act(() => artifacts.click())
  expect(currentPopup()).toBe('extension:artifacts/library')
  openPopup(null)
})

test('Bottom moves the launchers above Settings, Hidden drops them, and the choice is saved', () => {
  localStorage.clear()
  reloadLaunchers()
  renderLaunchers()
  act(() => placeLaunchers('bottom'))
  expect(localStorage.getItem('kothar.launchers')).toBe('bottom')
  const notes = launcherButton('Notes')!
  expect(notes.closest('nav')).toBeNull()
  expect(follows(notes, buttonsEnding('Settings')[0]!)).toBe(true)
  expect(follows(launcherButton('Artifacts')!, buttonsEnding('Settings')[0]!)).toBe(true)
  expect(launcherIcon('Notes')).toBeNull()
  act(() => placeLaunchers('hidden'))
  expect(launcherButton('Notes')).toBeUndefined()
  expect(launcherButton('Artifacts')).toBeUndefined()
  expect(launcherIcon('Notes')).toBeNull()
  reloadLaunchers()
  expect(LAUNCHER_PLACES.map((p) => p.value)).toEqual<LauncherPlace[]>(['top', 'bottom', 'hidden'])
  localStorage.setItem('kothar.launchers', 'sideways')
  act(() => reloadLaunchers())
  expect(launcherIcon('Notes')).not.toBeNull()
})
