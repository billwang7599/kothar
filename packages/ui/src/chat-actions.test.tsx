// @vitest-environment jsdom
// ⌘K in a chat (chat/chat-actions.tsx): the open chat's Actions in the shared list, the same entries its sidebar row's
// ⋯ has, renamed in place in the header, Move to… as a second list, and never over a popup or dialog.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { LAST_SPACE, type ClientMessage, type SpaceGroup } from '@kothar/core/shared'
import { ChatActions, chatActions } from './chat/chat-actions.tsx'
import { ChatHeader } from './chat/header.tsx'
import { reloadShortcuts, shortcutActions } from './shortcuts.ts'
import { spaceMenu } from './space-menu.ts'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const chat = (id: string, over: Partial<ChatView> = {}): ChatView => ({
  id,
  name: id,
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
  ...over,
})
const GROUPS: SpaceGroup[] = [{ id: 'g1', name: 'Work' }, { id: 'g2', name: 'Play' }] as SpaceGroup[]

let root: Root
let host: HTMLDivElement
let sent: ClientMessage[]

beforeEach(() => {
  localStorage.clear()
  reloadShortcuts()
  sent = []
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const WORK = { workFolder: { canSandbox: true } as never, engineOff: false, sidebarOpen: true, toggleSidebar: () => {}, contextOpen: false, toggleContext: () => {}, openSettings: () => {} }

function render(open: ChatView, chats: ChatView[] = [open], extra?: React.ReactNode) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }} reducedMotion="always">
          <Tooltip.Provider delayDuration={0}>
            <ChatHeader chat={open} line={[open]} {...WORK} send={(m) => sent.push(m)} connected />
            <textarea aria-label="Message" />
            {extra}
            <ChatActions chat={open} chats={chats} groups={GROUPS} connected send={(m) => sent.push(m)} commands={[{ extension: 'bookmarks', id: 'add', label: 'Bookmark this' }]} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

// jsdom isn't a Mac: Mod is Ctrl.
const pressK = (from: Element = document.activeElement ?? document.body) =>
  act(() => void from.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true })))
const list = () => document.querySelector<HTMLElement>('[data-chat-actions]')
const labels = () => [...(list()?.querySelectorAll('[role="option"]') ?? [])].map((o) => o.textContent)
const pick = (label: string) => act(() => [...list()!.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent === label)!.click())
const flush = () => act(async () => void (await new Promise((r) => requestAnimationFrame(r))))

test('⌘K is the Actions key everywhere: the popup’s or dock’s, else the open chat’s', () => {
  const action = shortcutActions().find((a) => a.id === 'actions')!
  expect(action.defaultKeys).toBe('Mod+K')
  expect(action.label).toBe('Actions for the chat, popup or dock')
  // No other action has ⌘K, so a chat can take it.
  expect(shortcutActions().filter((a) => a.defaultKeys === 'Mod+K')).toHaveLength(1)
})

test('in a space, ⌘K lists its row’s actions plus the chat’s own, Delete… last; again it closes', () => {
  render(chat('a', { name: 'Website' }))
  document.querySelector<HTMLElement>('textarea')!.focus()
  pressK()
  expect(list()).not.toBeNull()
  expect(labels()).toEqual(['Rename', 'Find in this chat', 'Show folders and files', 'Pin', 'Move to…', 'Archive', 'Bookmark this', 'Delete…'])
  // Its search field takes the keys at once, as every Actions list's does.
  expect(document.activeElement?.hasAttribute('data-actions-search')).toBe(true)
  pressK()
  expect(list()).toBeNull()
})

test('the space entries are the sidebar row’s own, in its order', () => {
  const space = chat('a', { name: 'Website' })
  const ctx = { chats: [space], send: () => {}, pinAt: 0, rename: () => {}, moveTo: () => {} }
  const row = spaceMenu(space, ctx).map((i) => i.label)
  const k = chatActions(space, { chat: space, chats: [space], groups: GROUPS, connected: true, send: () => {}, commands: [], rename: () => {}, moveTo: () => {} }).map((i) => i.label)
  expect(k.filter((label) => row.includes(label))).toEqual(row)
})

test('the last active space can’t be archived or deleted, and says why; an archived one can still come back', () => {
  const [only, sub, old, home] = [chat('a'), chat('s', { worker: true, parentId: 'a' }), chat('o', { archived: true }), chat('x', { extension: 'other' })]
  const disabled = (space: ChatView, chats: ChatView[]) =>
    Object.fromEntries(spaceMenu(space, { chats, send: () => {}, pinAt: 0, rename: () => {}, moveTo: () => {} }).map((i) => [i.label, i.disabled]))
  const last = disabled(only, [only, sub, old, home])
  expect([last.Archive, last['Delete…'], last.Rename]).toEqual([LAST_SPACE, LAST_SPACE, undefined])
  expect(disabled(old, [only, old])).toMatchObject({ Unarchive: undefined, 'Delete…': undefined })
  expect(disabled(old, [old])).toMatchObject({ Unarchive: undefined, 'Delete…': LAST_SPACE })
  expect(disabled(only, [only, chat('b')])).toMatchObject({ Archive: undefined, 'Delete…': undefined })
})

test('a working chat offers Stop; Home and subagents get no space entries', () => {
  const running = chat('a', { status: 'running' })
  const base = { chats: [running], groups: GROUPS, connected: true, send: (m: ClientMessage) => sent.push(m), commands: [], rename: () => {}, moveTo: () => {} }
  const items = chatActions(running, { ...base, chat: running })
  expect(items.map((i) => i.label)).toContain('Stop')
  // Busy: Archive and Delete wait, saying why.
  expect(items.find((i) => i.label === 'Delete…')!.disabled).toMatch(/Stop this/)
  items.find((i) => i.label === 'Stop')!.run()
  expect(sent).toEqual([{ type: 'chat.interrupt', chatId: 'a' }])
  const home = chat('main', { extension: 'home' })
  expect(chatActions(home, { ...base, chat: home }).map((i) => i.label)).toEqual(['Find in this chat'])
  const sub = chat('s', { worker: true, parentId: 'a' })
  expect(chatActions({ ...sub, status: 'running' }, { ...base, chat: sub }).map((i) => i.label)).toEqual(['Find in this chat', 'Show folders and files', 'Stop'])
})

test('a subagent left idle by a restart can be removed; one with a message waiting, or its own subagents, can’t', () => {
  const sub = chat('s', { worker: true, parentId: 'a' })
  const base = { groups: GROUPS, connected: true, send: (m: ClientMessage) => sent.push(m), commands: [], rename: () => {}, moveTo: () => {} }
  const items = (c: ChatView, chats: ChatView[] = [c]) => chatActions(c, { ...base, chat: c, chats })
  items(sub).find((i) => i.label === 'Remove subagent')!.run()
  expect(sent).toEqual([{ type: 'chat.interrupt', chatId: 's' }])
  const has = (c: ChatView, chats?: ChatView[]) => items(c, chats).some((i) => i.label === 'Remove subagent')
  expect(has({ ...sub, queue: [{ id: 'q', text: 'Go on' }] })).toBe(false)
  expect(has(sub, [sub, chat('t', { worker: true, parentId: 's' })])).toBe(false)
  expect(has(chat('a'))).toBe(false)
  // One the core says no restart cut off is only finishing: it goes by itself.
  expect(has({ ...sub, cutOff: true })).toBe(true)
  expect(has({ ...sub, cutOff: false })).toBe(false)
})

test('Rename turns the header’s name into a field where it stands; Enter saves and focus goes back', async () => {
  render(chat('a', { name: 'Website' }))
  pressK(document.body)
  pick('Rename')
  const field = document.querySelector<HTMLInputElement>('[data-chat-header] [data-name-field]')!
  expect(field).not.toBeNull()
  expect(document.querySelector('[data-chat-header] [data-chat-name]')).toBeNull()
  await vi.waitFor(() => expect(document.activeElement).toBe(field))
  field.value = 'Marketing site'
  act(() => void field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  expect(sent).toEqual([{ type: 'chat.rename', chatId: 'a', name: 'Marketing site' }])
  expect(document.querySelector('[data-chat-header] [data-name-field]')).toBeNull()
})

test('Move to… swaps in the groups, searchable; picking one moves the space there', async () => {
  render(chat('a', { name: 'Website', group: 'g1' }))
  pressK(document.body)
  pick('Move to…')
  await flush()
  expect(list()).not.toBeNull()
  expect(labels()).toEqual(['Play', 'No group'])
  pick('Play')
  expect(sent).toEqual([{ type: 'chat.move', chatId: 'a', pinned: false, index: Number.MAX_SAFE_INTEGER, group: 'g2' }])
  expect(list()).toBeNull()
})

test('the header’s name says ⌘K in its tooltip, never as text in the bar', () => {
  render(chat('a', { name: 'Website' }))
  const bar = document.querySelector('[data-chat-header]')!
  expect(bar.textContent).not.toContain('Ctrl+K')
})

test('⌘K does nothing while focus is in a popup or dialog: those have their own', () => {
  render(chat('a'), undefined, <div role="dialog"><button type="button">Inside</button></div>)
  const inside = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Inside')!
  inside.focus()
  pressK(inside)
  expect(list()).toBeNull()
})
