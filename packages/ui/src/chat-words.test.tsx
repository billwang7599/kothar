// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, ContextItem } from '@kothar/core/shared'
import { Chat } from './chat.tsx'
import { EMPTY_WORDS, EmptyChat } from './chat/empty-chat.tsx'
import { AGENTS_EMPTY, blockedText } from './context-panel.tsx'
import { FoldersBody } from './chat/folders-body.tsx'
import { ALLOW_ALL_HINT, EDITS_ANYWHERE_ALL_HINT, EDITS_ANYWHERE_HINT, NOT_SANDBOXED_HINT } from './chat/header.tsx'
import { REMOVE_HOST } from './chat/permission.tsx'
import { showPaths } from './paths.ts'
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
  copy.querySelector('[data-key-hint]')?.remove()
  return copy.textContent
}

test('an empty space asks what to work on, over a line on where agents work with its folder wrapped, and the palette’s key', () => {
  const folder = '/Users/someone/code/a-very-long-folder-name-that-would-otherwise-be-cut-off'
  showPaths('header', true)
  showChat(view(), folder)
  // No glyph, no starters and no Drop files line: the message box under it is the rest.
  const invite = empty().querySelector('strong')!.textContent
  expect(invite).toBe(EMPTY_WORDS.space(view().name))
  expect(said()).toBe(`${invite}Agents work in ${folder}.`)
  expect(empty().querySelector('[data-starter]')).toBeNull()
  // Then one key: the palette, which reaches everything else (key-hints.test.tsx).
  expect([...empty().querySelectorAll('[data-key-hint]')].map((h) => h.getAttribute('data-key-hint'))).toEqual(['commandPalette'])
  const path = [...empty().querySelectorAll('span')].find((s) => s.textContent === folder)!
  expect(path.className).toContain('font-mono')
  expect(path.className).toContain('wrap-anywhere')
  expect(empty().textContent).not.toMatch(/\bmods?\b/i)
  act(() => showPaths('header', false))
  expect(empty().textContent).toContain('Agents work in a-very-long-folder-name-that-would-otherwise-be-cut-off.')
  expect(empty().textContent).not.toContain('/Users/someone')
})

test('an empty space with no folder asks what to work on, says agents work in a scratch folder and points at the folder button, with no second Add a folder', () => {
  showChat(view())
  expect(said()).toBe(EMPTY_WORDS.space(view().name) + EMPTY_WORDS.scratch)
  expect(empty().textContent).not.toContain('Add a folder')
  expect([...empty().querySelectorAll('button')].filter((b) => !b.closest('[data-key-hint]'))).toEqual([])
  // The header's folder button is the one way in.
  const named = [...host.querySelectorAll('[data-space-folders-button]')].map((b) => b.textContent)
  expect(named).toEqual(['Add a folder'])
})

test('an empty Home is one greeting line and a few quiet questions: no New space…, no explainer line', () => {
  show(<EmptyChat chatId="c1" name="Home" home connected />)
  expect(said()).toBe('Ask Home anything.How do I use Kothar?What are spaces?Plan my week')
  const buttons = [...empty().querySelectorAll('button')]
  expect(buttons.every((b) => b.hasAttribute('data-starter'))).toBe(true)
  expect(empty().textContent).not.toContain('New space')
  expect(empty().textContent).not.toMatch(/\bmods?\b/i)
})

test('an empty chat has no glyph tile, and Home’s questions are quiet hairline pills, not lifted ones', () => {
  show(<EmptyChat chatId="c1" name="Home" home connected />)
  expect(empty().querySelector('[data-empty-state] > span[aria-hidden]')).toBeNull()
  const chip = empty().querySelector<HTMLElement>('[data-starter]')!
  expect(chip.className).toContain('rounded-full')
  expect(chip.className).toContain('text-muted')
  expect(chip.className).not.toContain('shadow-raised')
  expect(chip.className).not.toContain('bg-elevated')
  show(<EmptyChat chatId="c2" name="Alpha" home={false} folder="/code/alpha" connected />)
  expect(empty().querySelector('[data-empty-state] > span[aria-hidden]')).toBeNull()
})

test("Home's empty chat is the one a Home chat shows", () => {
  showChat(view({ id: 'main', name: 'Home', extension: 'home' }))
  expect(empty().textContent).toContain('Ask Home anything.')
})

test("Home's questions wait while Kothar isn't connected", () => {
  show(<EmptyChat chatId="c1" name="Home" home connected={false} />)
  expect([...empty().querySelectorAll('button')].every((b) => b.disabled)).toBe(true)
})

const space: ChatView = view({ folders: ['/docs'] })
const docs: ContextItem = { section: 'folders', path: '/docs', from: 'space', text: '', mode: 'edit' }

function showPanel(items: ContextItem[]) {
  show(
    <FoldersBody chat={space} items={items} chats={[space]} readOnly={false} connected send={(_: ClientMessage) => {}} />,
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

test('any fold keeps its chevron; Context has no permissions or Advanced folds any more', () => {
  showPanel([docs])
  const folds = [...host.querySelectorAll('details')].filter((d) => d.querySelector(':scope > summary'))
  const titles = folds.map((d) => d.querySelector(':scope > summary')!.textContent)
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

test('an empty About you says who gets what is written there', () => {
  expect(AGENTS_EMPTY.global).toBe('Empty. Instructions here go to every agent, in every space.')
})

test('hints that send you to permissions name the message box’s shield or Settings → Permissions, never the General tab', () => {
  const hints = [REMOVE_HOST, EDITS_ANYWHERE_HINT, EDITS_ANYWHERE_ALL_HINT, ALLOW_ALL_HINT, NOT_SANDBOXED_HINT]
  for (const hint of hints) {
    expect(hint).not.toMatch(/Permissions tab|General tab/)
    expect(hint).toMatch(/shield in (the chat’s|its) message box|Settings → Permissions/)
  }
  showPanel([docs])
  expect(host.querySelector('section[aria-label="Permissions"]')).toBeNull()
})

