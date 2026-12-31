// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { ChatNav, SidebarFooter, type NameRequest } from './sidebar.tsx'
import { NameDialog } from './name-dialog.tsx'
import { LeftSidebar } from './left-sidebar.tsx'
import { reloadSides } from './panel-sides.ts'
import { currentPopup, openPopup } from './panel-tab.ts'
import type { ClientMessage, PanelTab } from '@kothar/core/shared'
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

// An extension's own chat.
const OWN = chat({ id: 'own', name: 'Desk', extension: 'desk', createdAt: '2025-01-01T00:00:00.000Z' })
const SPACE = chat({ id: 's1', name: 'Kothar' })
const WORKER = chat({ id: 'w1', name: 'Worker', parentId: 's1', worker: true, cutOff: false })

function render(chats: ChatView[], selected: string[] = [], send: (m: ClientMessage) => void = () => {}) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <ChatNav
              chats={chats}
              selectedId=""
              connected
              send={send}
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
  [...container.querySelectorAll('button[aria-description]')].find((b) => b.textContent === name && !b.closest('[data-launcher-rows]')) as HTMLButtonElement

test('a subagent a restart left over has a ⋯ with Remove subagent on its row; no other subagent’s row has one', () => {
  const sent: ClientMessage[] = []
  const more = (id: string) => container.querySelector(`[data-chat-id="${id}"]`)!.closest('[data-list-row]')!.querySelector<HTMLElement>('[data-row-action] button')
  const left = { ...WORKER, name: 'Water the beds', cutOff: true }
  render([OWN, SPACE, left, { ...WORKER, id: 'w2', name: 'Finishing', cutOff: false }, { ...WORKER, id: 'w3', name: 'Running', status: 'running', cutOff: false }], [], (m) => sent.push(m))
  expect(more('w2')).toBeNull()
  expect(more('w3')).toBeNull()
  const button = more('w1')!
  expect(button.getAttribute('aria-label')).toBe('More for Water the beds')
  // Its place is kept at rest and it's always there by touch, so the name never moves for it.
  const slot = button.closest('[data-row-action]')!
  expect(slot.className).toContain('[@media(hover:none)]:opacity-100')
  expect(slot.className).not.toMatch(/\bhidden\b/)
  act(() => button.click())
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
  expect(options.map((o) => o.textContent)).toEqual(['Remove subagent'])
  act(() => options[0]!.click())
  expect(sent).toEqual([{ type: 'chat.interrupt', chatId: 'w1' }])
})

test('an extension’s own chat sits above the spaces, outside their section, and still selects; it and workers get no row menu', () => {
  const selected: string[] = []
  render([SPACE, WORKER, OWN], selected)
  expect(container.querySelector('#spaces-label')?.textContent).toBe('spaces')
  expect(names(spaces())).toEqual(['Kothar', 'Worker'])
  const own = rowOf('Desk')
  expect(spaces().contains(own)).toBe(false)
  expect(own.compareDocumentPosition(spaces()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(container.querySelector('[aria-label="More for Desk"]')).toBeNull()
  expect(container.querySelector('[aria-label="More for Kothar"]')).not.toBeNull()
  expect(container.querySelector('[aria-label="More for Worker"]')).toBeNull()
  act(() => own.click())
  expect(selected).toEqual(['own'])
})

test('General is a space like the rest: among them, with a dot and the same Actions', () => {
  render([{ ...SPACE, order: 1 }, WORKER, chat({ id: 'main', name: 'General', order: 0 })])
  expect(names(spaces())).toEqual(['General', 'Kothar', 'Worker'])
  expect(names(container)).toEqual(names(spaces()))
  expect(rowOf('General').querySelector('svg')).toBeNull()
  expect(container.querySelector('[aria-label="More for General"]')).not.toBeNull()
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

const PANELS: PanelTab[] = [
  { extension: 'notes', id: 'notes', title: 'Notes', icon: 'note', placement: 'popup', launcher: true },
  { extension: 'artifacts', id: 'library', title: 'Artifacts', icon: 'layers', placement: 'popup', launcher: true },
]

// The sidebar as main.tsx puts it together: the icon row, with the launchers, then the chats, then the footer.
function WithLaunchers({ chats = [SPACE, OWN], panels = PANELS }: { chats?: ChatView[]; panels?: PanelTab[] }) {
  return (
    <LeftSidebar
      panels={panels}
      nav={(l) => <ChatNav chats={chats} selectedId="" connected send={() => {}} select={() => {}} askName={() => {}} launchers={l} />}
      footer={<SidebarFooter openSettings={() => {}} />}
    />
  )
}

function renderLaunchers(props: Parameters<typeof WithLaunchers>[0] = {}) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <WithLaunchers {...props} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const launcherIcon = (label: string) => container.querySelector<HTMLButtonElement>(`header button[aria-label="${label}"]`)
const follows = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

test('launchers are labelled rows at the top, a hairline, then an extension’s own chat, then the spaces; they open their popup', () => {
  localStorage.clear()
  reloadSides()
  openPopup(null)
  renderLaunchers()
  const rowNamed = (name: string) => container.querySelector<HTMLButtonElement>(`[data-launcher-rows] button[aria-label="${name}"]`)!
  const inbox = rowNamed('Home')
  const notes = rowNamed('Notes')
  const artifacts = rowNamed('Artifacts')
  // No tab bar (Spaces is the only tab); the launchers are rows with their names, first in the list (the Inbox first of
  // them), then one hairline, then the extension's own chat, then the Spaces heading.
  expect(container.querySelector('header [role="toolbar"]')).toBeNull()
  expect([...container.querySelectorAll('[data-launcher-rows] [data-launcher-name]')].map((n) => n.textContent)).toEqual(['Home', 'Notes', 'Artifacts'])
  const rules = container.querySelectorAll('[data-home-rule]')
  expect(rules).toHaveLength(1)
  expect(rules[0]!.getAttribute('role')).toBe('separator')
  expect(follows(artifacts, rules[0]!)).toBe(true)
  expect(follows(rules[0]!, rowOf('Desk'))).toBe(true)
  expect(follows(rowOf('Desk'), container.querySelector('#spaces-label')!)).toBe(true)
  // Nothing sits above the launchers.
  const nav = container.querySelector('nav')!
  expect([...nav.querySelectorAll('button, [role="separator"], h2')][0]).toBe(inbox)
  expect(launcherIcon('Notes')).toBeNull()
  // They open popups, so they're never a selected tab.
  expect(notes.getAttribute('aria-haspopup')).toBe('dialog')
  expect(notes.getAttribute('role')).toBeNull()
  act(() => notes.click())
  expect(currentPopup()).toBe('extension:notes/notes')
  act(() => artifacts.click())
  expect(currentPopup()).toBe('extension:artifacts/library')
  openPopup(null)
})

test('with no extension’s own chat, the launchers lead straight into the spaces: no hairline left dangling', () => {
  localStorage.clear()
  reloadSides()
  renderLaunchers({ chats: [SPACE] })
  expect(container.querySelector('[data-launcher-rows]')).not.toBeNull()
  expect(container.querySelector('[data-home-rule]')).toBeNull()
  expect(container.querySelector('[role="separator"]')).toBeNull()
})

test('with every other launcher hidden, Home stays first, then the hairline, then an extension’s own chat', () => {
  localStorage.clear()
  reloadSides()
  renderLaunchers({ panels: [] })
  expect([...container.querySelectorAll('[data-launcher-rows] [data-launcher-name]')].map((n) => n.textContent)).toEqual(['Home'])
  const nav = container.querySelector('nav')!
  const [first, rule, home] = [...nav.querySelectorAll('button, [role="separator"], h2')]
  expect(first!.getAttribute('aria-label')).toBe('Home')
  expect(rule!.hasAttribute('data-home-rule')).toBe(true)
  expect(home).toBe(rowOf('Desk'))
})
