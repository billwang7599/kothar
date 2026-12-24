// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { EngineInfo, SpaceGroup } from '@kothar/core/shared'
import { Banner, EngineBanner, LostConnection, lostConnection } from './banners.tsx'
import { collapseGroup, reloadCollapsed } from './collapsed-groups.ts'
import { reloadFolded } from './folded.ts'
import { SettingsDialog, type SettingsPage } from './settings.tsx'
import { ROW_SELECTED } from './row-states.ts'
import { ChatNav } from './sidebar.tsx'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const chat = (change: Partial<ChatView> & { id: string }): ChatView => ({
  name: change.id,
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
const WORK: SpaceGroup = { id: 'g1', name: 'Work' }

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  localStorage.clear()
  reloadFolded()
  reloadCollapsed()
  Element.prototype.scrollIntoView = vi.fn()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
})

const wrap = (node: React.ReactNode) => (
  <LazyMotion features={domAnimation} strict>
    <MotionConfig transition={{ duration: 0 }}>
      <Tooltip.Provider delayDuration={0}>{node}</Tooltip.Provider>
    </MotionConfig>
  </LazyMotion>
)

function nav(chats: ChatView[], selectedId = '', groups: SpaceGroup[] = []) {
  act(() =>
    root.render(
      wrap(<ChatNav chats={chats} groups={groups} selectedId={selectedId} connected send={() => {}} select={() => {}} askName={() => {}} />),
    ),
  )
}

const row = (id: string) => host.querySelector<HTMLButtonElement>(`button[data-chat-id="${id}"]`)!
const dot = (id: string) => row(id).querySelector('[data-status]')!
// What a screen reader says for a row: its text without the hidden engine mark.
const spoken = (el: Element) =>
  [...el.childNodes]
    .filter((n) => !(n instanceof Element && n.getAttribute('aria-hidden')))
    .map((n) => n.textContent)
    .join('')

const SPACES = [
  chat({ id: 'run', name: 'Kothar', status: 'running' }),
  chat({ id: 'ask', name: 'Website', status: 'waiting' }),
  chat({ id: 'stop', name: 'Docs', status: 'stopping' }),
  chat({ id: 'new', name: 'Notes', doneAt: '2026-02-01T00:00:00.000Z' }),
  chat({ id: 'calm', name: 'Quiet' }),
]

test("each row's name and description carry its status in words; an idle, read row says nothing extra", () => {
  nav(SPACES)
  expect(spoken(row('run'))).toBe('Kothar, running')
  expect(spoken(row('ask'))).toBe('Website, waiting on you')
  expect(spoken(row('stop'))).toBe('Docs, stopping')
  expect(spoken(row('new'))).toBe('Notes, unread')
  expect(spoken(row('calm'))).toBe('Quiet')
  expect(row('ask').getAttribute('aria-description')).toMatch(/ · waiting on you( · Actions: .+)?$/)
  expect(row('calm').getAttribute('aria-description')).not.toContain('·  ·')
  expect(row('run').querySelector('[data-status-words]')!.className).toContain('sr-only')
})

test('waiting is a ring, not a filled dot, so it reads without colour', () => {
  nav(SPACES)
  expect(dot('ask').className).toContain('border-2')
  expect(dot('ask').className).toContain('border-amber')
  expect(dot('ask').className).not.toMatch(/\bbg-/)
  expect(dot('run').className).toContain('bg-green')
  expect(dot('ask').getAttribute('aria-hidden')).toBe('true')
})

test('the running and stopping blinks only play when motion is welcome', () => {
  nav(SPACES)
  for (const id of ['run', 'stop']) {
    const classes = dot(id).className.split(' ')
    expect(classes).toContain('motion-safe:animate-blink')
    expect(classes).not.toContain('animate-blink')
  }
})

test("a folded group's dot follows the same rules and keeps its count", () => {
  const A = chat({ id: 'a', name: 'Alpha', group: 'g1', status: 'waiting', order: 0 })
  const B = chat({ id: 'b', name: 'Beta', group: 'g1', order: 1 })
  act(() => collapseGroup('g1', true))
  nav([A, B], '', [WORK])
  const groupDot = host.querySelector('[data-group-dot]')!
  expect(groupDot.className).toContain('border-amber')
  expect(groupDot.getAttribute('aria-label')).toBe('waiting on you')

  // Two waiting: still one dot, with no second number beside the count; the number is in the dot's name.
  nav([A, { ...B, status: 'waiting' }], '', [WORK])
  expect(host.querySelector('[data-group-needing]')).toBeNull()
  expect(host.querySelector('[data-group-dot]')!.getAttribute('aria-label')).toBe('2 waiting')

  nav([{ ...A, status: 'running' }, B], '', [WORK])
  expect(host.querySelector('[data-group-dot]')!.className).toContain('motion-safe:animate-blink')
})

test('opening an archived space opens the Archived fold, so its row shows selected', () => {
  const chats = [chat({ id: 'live', name: 'Live' }), chat({ id: 'old', name: 'Old', archived: true })]
  nav(chats, 'live')
  const fold = host.querySelector('details')!
  expect(fold.open).toBe(false)
  nav(chats, 'old')
  expect(fold.open).toBe(true)
  for (const c of ROW_SELECTED.split(' ')) expect(row('old').parentElement!.classList).toContain(c)
})

test('the user can close the Archived fold again while the archived space stays open', () => {
  const chats = [chat({ id: 'live', name: 'Live' }), chat({ id: 'old', name: 'Old', archived: true })]
  nav(chats, 'old')
  const fold = host.querySelector('details')!
  fold.open = false
  nav([...chats], 'old')
  expect(fold.open).toBe(false)
})

test('Stopping…, the image placeholder and the streaming caret rest under reduced motion, and loop in steps', () => {
  const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')
  for (const file of ['./chat/composer.tsx', './chat/above-composer.tsx']) {
    // Stepped at 20 frames a second (28 over 1.4 s), never a smooth curve repainted every frame.
    expect(read(file)).toContain("'enabled:motion-safe:animate-[blink_1.4s_steps(28)_infinite]'")
    expect(read(file)).not.toMatch(/['\s]enabled:animate-\[blink/)
  }
  // The stepped blink: Tailwind's animate-pulse is cleared in styles.css, so it did nothing.
  expect(read('./chat-image.tsx')).toContain('motion-safe:animate-blink')
  expect(read('./chat-image.tsx')).not.toMatch(/\sanimate-blink|animate-pulse/)
  const caret = read('./styles.css').match(/content: '▍';[\s\S]*?\n {2}\}/)![0]
  expect(caret).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{\s*animation: blink/)
})

test('a lost connection is an alert; a banner that leaves work going is a status', () => {
  act(() =>
    root.render(
      <>
        <LostConnection show />
        <Banner tone="warning">Restart Kothar to apply community extension changes.</Banner>
      </>,
    ),
  )
  const [lost, restart] = host.querySelectorAll('[role]')
  expect(lost!.getAttribute('role')).toBe('alert')
  expect(restart!.getAttribute('role')).toBe('status')
})

test("losing Kothar floats a notice over the chat in the composer's words, and never pushes the chat down", () => {
  const column = (show: boolean) => (
    <div>
      <LostConnection show={show} />
      <header>Chat header</header>
    </div>
  )
  act(() => root.render(column(true)))
  const lost = host.querySelector('[role="alert"]')!
  expect(lost.textContent).toBe('Lost connection to Kothar. Reconnecting…')
  // In the flow it's an empty, zero-height anchor; the notice is laid out over the content from inside it.
  const anchor = host.querySelector('[data-overlay="lost-connection"]')!
  expect(anchor.nextElementSibling!.tagName).toBe('HEADER')
  expect(anchor.className.split(' ')).toContain('h-0')
  expect(anchor.firstElementChild!.className.split(' ')).toContain('absolute')
  expect(anchor.contains(lost)).toBe(true)
  // A pill with a floating shadow, not a line with a bottom edge across the pane.
  expect(lost.className).toMatch(/\brounded-full\b/)
  expect(lost.className).toMatch(/\bshadow-floating\b/)
  expect(lost.className).not.toMatch(/\bborder-b\b/)
  // Connected again: the anchor stays, so nothing under it moves either way.
  act(() => root.render(column(false)))
  expect(host.querySelector('[data-overlay="lost-connection"]')).toBe(anchor)

  // The app uses it, under the other banners and right before the chat's header, and nothing says the old words.
  const main = readFileSync(join(import.meta.dirname, 'main.tsx'), 'utf8')
  expect(main).toContain('<LostConnection show={lostConnection(state, quitting)} />')
  expect(main).not.toContain('Disconnected from the core')
  expect(main.indexOf('<LostConnection')).toBeGreaterThan(main.indexOf('<EngineBanner'))
})

// UI-13: the pill sat over the first message's words. While it shows, the transcript fades out under it.
test('while the lost-connection pill shows, the transcript fades out under it, and only then', () => {
  const css = readFileSync(join(import.meta.dirname, 'styles.css'), 'utf8')
  const rule = css.match(/\n(\[data-overlay='lost-connection'\]\[data-shown\][^{,]*\[data-transcript-scroller\]) \{([^}]*)\}/)
  expect(rule).not.toBeNull()
  const [, selector, body] = rule!
  // The fade covers the pill: 8 px under the header, plus its height, then a soft edge.
  expect(body).toMatch(/--lost-fade: 44px/)
  expect(body).toMatch(/--lost-mask: linear-gradient\(to bottom, transparent var\(--lost-fade\)/)
  expect(body).toMatch(/mask-image: var\(--lost-mask\)/)
  expect(body).toMatch(/scroll-padding-top/)
  const column = (show: boolean) => (
    <div>
      <LostConnection show={show} />
      <section>
        <header>Chat header</header>
        <div data-transcript-scroller>words</div>
      </section>
    </div>
  )
  act(() => root.render(column(true)))
  const scroller = host.querySelector('[data-transcript-scroller]')!
  expect(scroller.matches(selector!)).toBe(true)
  act(() => root.render(column(false)))
  expect(scroller.matches(selector!)).toBe(false)
  // The ↓ button's lane keeps its own fade at the bottom while both show.
  expect(css).toMatch(/\[data-transcript-scroller\]\[data-jump-lane\] \{\s*mask-image: var\(--lost-mask\), var\(--jump-mask\);/)
})

test('a window still connecting at launch never says it lost Kothar; one that had it and lost it does', () => {
  // Launch or reload: no snapshot yet, the socket not open. The workspace says "Connecting to the core…"; no alert.
  expect(lostConnection({ connected: false, loaded: false })).toBe(false)
  // It had Kothar (the first snapshot came), then the socket closed: that's a lost connection.
  expect(lostConnection({ connected: false, loaded: true })).toBe(true)
  expect(lostConnection({ connected: true, loaded: true })).toBe(false)
  // Rejected has its own banner, and quitting says Stopping engines… instead.
  expect(lostConnection({ connected: false, loaded: true, rejected: true })).toBe(false)
  expect(lostConnection({ connected: false, loaded: true }, true)).toBe(false)
})

const ENGINE: EngineInfo = { id: 'claude-code', name: 'Claude Code', enabled: true, installed: false, signedIn: false }

test("the engine banner names the engine in Settings' words, never by its id", () => {
  act(() => root.render(wrap(<EngineBanner engine={ENGINE} openEngines={() => {}} />)))
  const banner = host.querySelector('[role="status"]')!
  expect(banner.textContent).toContain('Claude Code · Not installed.')
  expect(banner.textContent).not.toContain('claude-code')

  const account = { id: 'work', kind: 'login' as const, label: 'me@work.test', signedIn: false }
  act(() => root.render(wrap(<EngineBanner engine={{ ...ENGINE, installed: true }} account={account} openEngines={() => {}} />)))
  expect(host.querySelector('[role="status"]')!.textContent).toContain('Claude Code · Not signed in as me@work.test.')
})

test('Open Engines lands on Settings → Engines', () => {
  let page: SettingsPage | undefined
  act(() => root.render(wrap(<EngineBanner engine={ENGINE} openEngines={() => (page = 'engines')} />)))
  const open = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Open Engines')!
  act(() => open.click())
  expect(page).toBe('engines')
  act(() =>
    root.render(
      wrap(
        <SettingsDialog
          open
          page={page!}
          openPage={() => {}}
          close={() => {}}
          send={() => {}}
          engines={[ENGINE]}
          accounts={[]}
          extensions={[]}
          modelLists={{ chat: [], workers: [] }}
          corePrompts={[]}
          workFolder={{ defaultPath: '/garage/work', path: '/garage/work', canSandbox: true, terminals: [] }}
          chooseWorkFolder={() => {}}
          openSetup={() => {}}
          connected
        />,
      ),
    ),
  )
  expect([...document.querySelectorAll('h2')].map((h) => h.textContent)).toContain('Engines')
})
