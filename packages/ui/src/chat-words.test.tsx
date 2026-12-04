// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, ContextItem } from '@kothar/core/shared'
import { Chat } from './chat.tsx'
import { EmptyChat } from './chat/empty-chat.tsx'
import { AGENTS_EMPTY, blockedText, ContextPanel } from './context-panel.tsx'
import { ALLOW_ALL_HINT, EDITS_ANYWHERE_ALL_HINT, EDITS_ANYWHERE_HINT, NOT_SANDBOXED_HINT } from './chat/header.tsx'
import { REMOVE_HOST } from './chat/permission.tsx'
import { showPaths } from './paths.ts'
import { useShortcuts } from './shortcuts.ts'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const view = (change: Partial<ChatView> = {}): ChatView => ({
  id: 'space',
  name: 'Billing service',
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

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  localStorage.clear()
  HTMLElement.prototype.scrollTo = vi.fn()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const show = (node: ReactNode) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>{node}</Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )

function showChat(chat: ChatView, folder?: string) {
  show(
    <Chat
      chat={chat}
      folder={folder}
      chats={[chat]}
      engines={[{ id: 'fake', name: 'Fake', enabled: true, installed: true, signedIn: true }]}
      connected
      send={() => {}}
      openSettings={() => {}}
      sidebarOpen
      toggleSidebar={() => {}}
      contextOpen={false}
      contextOverlay={false}
      toggleContext={() => {}}
      contextDefaults={{ agents: true, folders: true, files: true }}
      columnPx={720}
      notify={() => {}}
      workFolder={{ defaultPath: '/work', canSandbox: true }}
    />,
  )
}

const empty = () => host.querySelector<HTMLElement>('[data-empty-chat]')!

/** What an empty chat says, without its row of key hints. */
const said = () => {
  const copy = empty().cloneNode(true) as HTMLElement
  copy.querySelector('[data-key-hints]')?.remove()
  return copy.textContent
}

test("an empty space names it in the body font, wraps its folder, and says one sentence and one thing to do", () => {
  const folder = '/Users/someone/code/a-very-long-folder-name-that-would-otherwise-be-cut-off'
  showPaths('header', true)
  showChat(view(), folder)
  expect(said()).toBe(`Start working in Billing serviceAgents work in ${folder}.Drop files here to attach them.Tour this folderSuggest fixesWrite tests`)
  // Then a quiet row of key hints, the palette first (key-hints.test.tsx).
  expect(empty().querySelector('[data-key-hints]')!.textContent).toContain('Commands')
  expect(empty().querySelector('strong')!.querySelector('.font-mono')).toBeNull()
  const path = [...empty().querySelectorAll('span')].find((s) => s.textContent === folder)!
  expect(path.className).toContain('font-mono')
  expect(path.className).toContain('wrap-anywhere')
  expect(empty().textContent).not.toMatch(/\bmods?\b/i)
  act(() => showPaths('header', false))
  expect(empty().textContent).toContain('Agents work in a-very-long-folder-name-that-would-otherwise-be-cut-off.')
  expect(empty().textContent).not.toContain('/Users/someone')
})

test('an empty space with no folder says its messages start in a scratch folder', () => {
  showChat(view())
  expect(empty().textContent).toContain('Agents work in a scratch folder.')
})

test('an empty Home says what Home is for, with New space… as its one action', () => {
  const newSpace = vi.fn()
  function Shortcuts() {
    useShortcuts({ newSpace })
    return null
  }
  show(
    <>
      <Shortcuts />
      <EmptyChat chatId="c1" name="Home" home canAttach connected />
    </>,
  )
  expect(said()).toBe('Ask Home anything.For work in a project, make a space.New space…Plan my weekExplain somethingDraft a message')
  const buttons = [...empty().querySelectorAll('button')].filter((b) => !b.closest('[data-key-hints]') && !b.hasAttribute('data-starter'))
  expect(buttons).toHaveLength(1)
  act(() => buttons[0]!.click())
  expect(newSpace).toHaveBeenCalledOnce()
  expect(empty().textContent).not.toMatch(/\bmods?\b/i)
})

test("Home's empty chat is the one a Home chat shows", () => {
  showChat(view({ id: 'main', name: 'Home', extension: 'home' }))
  expect(empty().textContent).toContain('Ask Home anything.')
})

test("New space… waits while Kothar isn't connected", () => {
  show(<EmptyChat chatId="c1" name="Home" home canAttach connected={false} />)
  expect(empty().querySelector('button')!.disabled).toBe(true)
})

const space: ChatView = view({ folders: ['/docs'] })
const docs: ContextItem = { section: 'folders', path: '/docs', from: 'space', enabled: true, text: '', mode: 'edit' }

function showPanel(items: ContextItem[], tab: 'context' | 'general' = 'context') {
  localStorage.setItem('kothar.panelTab', tab)
  show(
    <ContextPanel
      chatId="space"
      items={items}
      chats={[space]}
      workFolder={{ defaultPath: '/w', canSandbox: true }}
      readOnly={false}
      connected
      send={(_: ClientMessage) => {}}
    />,
  )
}

test("a folder in Kothar's main folder says it's read only, why, and how to let agents write", () => {
  const why = "inside Kothar's main folder (~/Library/Application Support/Kothar)"
  expect(blockedText(why)).toBe(
    "Read only: inside Kothar's main folder (~/Library/Application Support/Kothar). Move the project out to let agents write.",
  )
  showPanel([{ ...docs, blocked: why }])
  expect(host.textContent).toContain(blockedText(why))
  expect(host.querySelector('button[aria-label="Mode of /docs"]')).toBeNull()
})

test("a folder holding Kothar's main folder points to a folder inside it instead", () => {
  expect(blockedText("holds Kothar's main folder (~/Library/Application Support/Kothar)")).toBe(
    "Read only: holds Kothar's main folder (~/Library/Application Support/Kothar). Attach a project folder inside it instead to let agents write.",
  )
})

test('any fold keeps its chevron; Context has no permissions, setup or Advanced folds any more', () => {
  showPanel([docs], 'general')
  const folds = [...host.querySelectorAll('details')].filter((d) => d.querySelector(':scope > summary'))
  const titles = folds.map((d) => d.querySelector(':scope > summary')!.textContent)
  expect(titles).not.toContain('How setups work')
  expect(titles).not.toContain('About permissions')
  expect(titles).not.toContain('Advanced')
  for (const fold of folds) {
    const summary = fold.querySelector(':scope > summary')!
    expect(summary.className).toContain('list-none')
    if (!summary.textContent!.startsWith('More')) expect(summary.className).toContain('min-h-24')
    expect(fold.className).toContain('group')
    expect(summary.querySelector('span')!.className).toContain("before:content-['›']")
  }
})

test('an empty AGENTS.md says who gets what is written there', () => {
  expect(AGENTS_EMPTY.own).toBe('Empty. Instructions here go to every agent in this space.')
  expect(AGENTS_EMPTY.global).toBe('Empty. Instructions here go to every agent, in every space.')
  showPanel([
    { section: 'agents', path: '/garage/AGENTS.md', from: 'global', enabled: true, text: '' },
    { section: 'agents', path: '/garage/chats/space/AGENTS.md', from: 'space', enabled: true, text: '' },
  ])
  // A closed card says it in its preview; the global AGENTS.md (About you) has no card here: Settings edits it.
  const previews = [...host.querySelectorAll('[data-preview]')].map((p) => p.textContent)
  expect(previews).toEqual([AGENTS_EMPTY.own])
  expect(previews.join(' ')).not.toContain('engine')
})

test('hints that send you to permissions name the message box’s shield or Settings → Permissions, never the General tab', () => {
  const hints = [REMOVE_HOST, EDITS_ANYWHERE_HINT, EDITS_ANYWHERE_ALL_HINT, ALLOW_ALL_HINT, NOT_SANDBOXED_HINT]
  for (const hint of hints) {
    expect(hint).not.toMatch(/Permissions tab|General tab/)
    expect(hint).toMatch(/shield in (the chat’s|its) message box|Settings → Permissions/)
  }
  showPanel([docs], 'general')
  expect(host.querySelector('section[aria-label="Permissions"]')).toBeNull()
})

